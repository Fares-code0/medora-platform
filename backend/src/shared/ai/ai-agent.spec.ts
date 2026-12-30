import { inspect } from 'node:util';

import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AiGatewayMetrics } from '../metrics';

import type {
  AiAgentEvent,
  AiAgentRequest,
  AiStructuredRequest,
  AiStructuredResult,
  AiToolSpec,
  AiUsage,
  AiUsageSink,
} from './ai-agent.types';
import { assertToolSpecs, providerSchemaOf } from './ai-agent-checks';
import { AiGatewayError } from './ai-gateway.errors';
import type { AiGatewayAdapter } from './ai-gateway.types';
import { type AiResilienceOptions, ResilientAiGateway } from './resilient-ai-gateway';

/**
 * Agent steps and structured answers through the gateway (IC-01, #497),
 * driven by a scripted adapter under fake timers. The tools are invented and
 * nothing here can run one. **Not provider evidence.**
 */

const OPTIONS: AiResilienceOptions = {
  deadlineMs: 10_000,
  firstTokenTimeoutMs: 1_000,
  maxRetries: 2,
  retryBaseDelayMs: 100,
  retryMaxDelayMs: 1_000,
  breakerFailureThreshold: 2,
  breakerCooldownMs: 5_000,
  // Only a test turns this on (`ai-containment.spec.ts`).
  toolCalls: true,
};

const SECRET = 'typed-by-a-person-4417';

const LOOKUP: AiToolSpec = {
  name: 'lookup',
  description: 'Invented.',
  audience: 'patient',
  effect: 'read',
  input: z.strictObject({ topic: z.string().max(40) }),
};
const PROPOSE: AiToolSpec = { ...LOOKUP, name: 'propose', effect: 'prepare' };

const REQUEST: AiAgentRequest = {
  system: 'system',
  audience: 'patient',
  turns: [{ role: 'user', content: SECRET }],
  tools: [LOOKUP, PROPOSE],
  temperature: 0.3,
  maxOutputTokens: 100,
  language: 'en',
};

const STRUCTURED: AiStructuredRequest<{ topic: string }> = {
  system: 'system',
  turns: [{ role: 'user', content: SECRET }],
  temperature: 0.3,
  maxOutputTokens: 100,
  language: 'en',
  schemaName: 'answer',
  schema: z.strictObject({ topic: z.string() }),
};

const text = (value: string): AiAgentEvent => ({ type: 'text', text: value });
const call = (id: string, name = 'lookup', input: unknown = { topic: 'x' }): AiAgentEvent => ({
  type: 'tool_call',
  id,
  name,
  input,
});
const stop = (reason: Extract<AiAgentEvent, { type: 'stop' }>['reason']): AiAgentEvent => ({ type: 'stop', reason });

/** What one attempt does: events and usage in order, then an error, a hang or the end. */
interface Attempt {
  readonly plays: readonly (AiAgentEvent | { readonly usage: AiUsage })[];
  readonly then?: Error | 'hang';
}

interface Fake {
  readonly adapter: AiGatewayAdapter;
  readonly signals: AbortSignal[];
}

function scripted(...attempts: Attempt[]): Fake {
  const signals: AbortSignal[] = [];
  return {
    signals,
    adapter: {
      generate: () => {
        throw new Error('fixture: not used');
      },
      describe: () => ({ name: 'Fake', version: 'test', configured: true }),
      async *runAgentStep(_request, signal, onUsage) {
        const attempt = attempts[Math.min(signals.length, attempts.length - 1)]!;
        signals.push(signal!);
        for (const play of attempt.plays) {
          if ('usage' in play) onUsage?.(play.usage);
          else yield play;
        }
        if (attempt.then === 'hang') await new Promise<never>(() => undefined);
        if (attempt.then instanceof Error) throw attempt.then;
      },
    },
  };
}

interface Run {
  readonly events: AiAgentEvent[];
  readonly error: unknown;
  readonly usage: AiUsage[];
}

async function step(
  gateway: ResilientAiGateway,
  options: { request?: AiAgentRequest; advanceMs?: number; signal?: AbortSignal } = {},
): Promise<Run> {
  const events: AiAgentEvent[] = [];
  const usage: AiUsage[] = [];
  const done = (async (): Promise<Run> => {
    try {
      const run = gateway.runAgentStep(options.request ?? REQUEST, options.signal, (count) => usage.push(count));
      for await (const event of run) events.push(event);
      return { events, usage, error: null };
    } catch (error) {
      return { events, usage, error };
    }
  })();
  await vi.advanceTimersByTimeAsync(options.advanceMs ?? 0);
  return done;
}

const kindOf = (error: unknown): string | null => (error instanceof AiGatewayError ? error.kind : null);
const outcomes = (metrics: AiGatewayMetrics) => Object.fromEntries(metrics.snapshot().outcomes);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('tools are off until ADR-064 D2 is answered', () => {
  it('refuses a request that offers tools, before the adapter and without touching the breaker', async () => {
    const fake = scripted({ plays: [call('c1'), stop('tool_use')] });
    const { toolCalls: _on, ...production } = OPTIONS;
    const gateway = new ResilientAiGateway(fake.adapter, production);

    for (let i = 0; i < 5; i += 1) {
      const run = await step(gateway);
      expect(run.events).toEqual([]);
      expect(kindOf(run.error)).toBe('unconfigured');
    }
    expect(fake.signals).toHaveLength(0);
    expect(gateway.breaker.current).toBe('closed');
  });

  it('still runs a text-only step, and accepts no tool call in it', async () => {
    const { toolCalls: _on, ...production } = OPTIONS;
    const request = { ...REQUEST, tools: [] };

    const plain = new ResilientAiGateway(scripted({ plays: [text('Hi'), stop('end')] }).adapter, production);
    expect(await step(plain, { request })).toMatchObject({ events: [text('Hi'), stop('end')], error: null });

    const asking = new ResilientAiGateway(scripted({ plays: [call('c1'), stop('tool_use')] }).adapter, production);
    const run = await step(asking, { request });
    expect(run.events).toEqual([]);
    expect(kindOf(run.error)).toBe('invalid_response');
  });
});

describe('a step delivers text at once and tool calls only when it ended in tool_use', () => {
  it('passes text, then parallel calls with parsed arguments, then the stop', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ plays: [text('One '), call('c1'), call('c2', 'propose'), text('moment.'), stop('tool_use')] });
    const run = await step(new ResilientAiGateway(fake.adapter, OPTIONS, metrics));

    expect(run.error).toBeNull();
    expect(run.events).toEqual([text('One '), text('moment.'), call('c1'), call('c2', 'propose'), stop('tool_use')]);
    expect(outcomes(metrics)).toEqual({ success: 1 });
  });

  it.each(['max_tokens', 'refusal', 'end', 'other'] as const)('drops the calls of a step that stopped for %s', async (reason) => {
    const run = await step(new ResilientAiGateway(scripted({ plays: [call('c1'), stop(reason)] }).adapter, OPTIONS));
    expect(run).toMatchObject({ events: [stop(reason)], error: null });
  });

  it('a refusal is an outcome: not an error, not retried, and no sign of an unhealthy provider', async () => {
    const fake = scripted({ plays: [stop('refusal')] });
    const gateway = new ResilientAiGateway(fake.adapter, OPTIONS);
    for (let i = 0; i < 3; i += 1) expect((await step(gateway)).error).toBeNull();
    expect(fake.signals).toHaveLength(3);
    expect(gateway.breaker.current).toBe('closed');
  });

  it('a caller that stops reading at the stop event still counts as a success', async () => {
    const metrics = new AiGatewayMetrics();
    const gateway = new ResilientAiGateway(scripted({ plays: [text('Hi'), stop('end')] }).adapter, OPTIONS, metrics);
    for await (const event of gateway.runAgentStep(REQUEST)) if (event.type === 'stop') break;
    expect(outcomes(metrics)).toEqual({ success: 1 });
  });
});

describe('what the model wrote is checked, and never quoted', () => {
  it.each<[string, readonly AiAgentEvent[]]>([
    ['arguments of the wrong type', [call('c1', 'lookup', { topic: { [SECRET]: 1 } }), stop('tool_use')]],
    ['an argument the tool does not have', [call('c1', 'lookup', { topic: 'x', patientId: SECRET }), stop('tool_use')]],
    ['arguments that are not JSON', [call('c1', 'lookup', `{"topic":"${SECRET}`), stop('tool_use')]],
    ['oversized text', [call('c1', 'lookup', { topic: SECRET.repeat(5) }), stop('tool_use')]],
    ['a tool that was not offered', [call('c1', SECRET), stop('tool_use')]],
  ])('refuses %s', async (_label, plays) => {
    const fake = scripted({ plays });
    const gateway = new ResilientAiGateway(fake.adapter, OPTIONS);
    for (let i = 0; i < 3; i += 1) {
      const run = await step(gateway);
      expect(run.events).toEqual([]);
      expect(kindOf(run.error)).toBe('invalid_response');
      expect(inspect(run.error, { depth: 10 })).not.toContain(SECRET);
    }
    // Not retried, and one person's messages cannot open the shared circuit.
    expect(fake.signals).toHaveLength(3);
    expect(gateway.breaker.current).toBe('closed');
  });

  it.each<[string, readonly unknown[]]>([
    ['no stop event', [text('')]],
    ['an event after the stop', [stop('tool_use'), call('c1')]],
    ['a stop for a tool with none named', [stop('tool_use')]],
    ['two calls with one id', [call('c1'), call('c1'), stop('tool_use')]],
    ['an unknown stop reason', [{ type: 'stop', reason: 'vendor_reason' }]],
    ['an unknown event', [{ type: 'vendor_event' }]],
  ])('refuses an adapter that sends %s, as a provider failure', async (_label, plays) => {
    const gateway = new ResilientAiGateway(scripted({ plays: plays as AiAgentEvent[] }).adapter, OPTIONS);
    const run = await step(gateway);
    expect(run.events.filter((event) => event.type !== 'text')).toEqual([]);
    expect(kindOf(run.error)).toBe('invalid_response');
    await step(gateway);
    expect(gateway.breaker.current).toBe('open');
  });

  it('writes no prompt, answer or argument to the log', async () => {
    const lines: unknown[] = [];
    for (const level of ['log', 'warn', 'error', 'debug', 'verbose'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void lines.push(args));
    }
    const failing = scripted({ plays: [text(SECRET), call('c1', 'lookup', { topic: SECRET })], then: new Error(SECRET) });
    const gateway = new ResilientAiGateway(failing.adapter, OPTIONS);
    for (let i = 0; i < 2; i += 1) await step(gateway);

    expect(gateway.breaker.current).toBe('open');
    expect(lines.length).toBeGreaterThan(0);
    expect(inspect(lines, { depth: 10 })).not.toContain(SECRET);
  });
});

describe('deadline, cancellation, retry and the circuit breaker', () => {
  const failure = new AiGatewayError('unavailable');

  it('retries a step that failed after its tool calls but before its end: nobody saw them', async () => {
    const fake = scripted({ plays: [call('c1')], then: failure }, { plays: [call('c9'), stop('tool_use')] });
    const run = await step(new ResilientAiGateway(fake.adapter, OPTIONS, undefined, () => 0), { advanceMs: 10 });
    expect(run).toMatchObject({ events: [call('c9'), stop('tool_use')], error: null });
    expect(fake.signals).toHaveLength(2);
  });

  it('does not retry once text was shown', async () => {
    const fake = scripted({ plays: [text('Hel')], then: failure });
    const run = await step(new ResilientAiGateway(fake.adapter, OPTIONS), { advanceMs: 5_000 });
    expect(run.events).toEqual([text('Hel')]);
    expect(kindOf(run.error)).toBe('unavailable');
    expect(fake.signals).toHaveLength(1);
  });

  it.each([
    ['prepare', 1],
    ['read', 3],
  ] as const)('after a %s tool ran in this turn, a failed step is attempted %i time(s)', async (effect, attempts) => {
    const fake = scripted({ plays: [], then: failure });
    const request: AiAgentRequest = {
      ...REQUEST,
      turns: [
        ...REQUEST.turns,
        { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'propose', input: { topic: 'x' } }] },
        { role: 'tool', callId: 'c1', name: 'propose', effect, outcome: { ok: true, data: {} } },
      ],
    };
    const run = await step(new ResilientAiGateway(fake.adapter, OPTIONS), { request, advanceMs: 9_000 });
    expect(kindOf(run.error)).toBe('unavailable');
    expect(fake.signals).toHaveLength(attempts);
  });

  it('ends a step that hangs after a tool call at the deadline, aborts the adapter and asks for nothing', async () => {
    const fake = scripted({ plays: [call('c1')], then: 'hang' });
    const run = await step(new ResilientAiGateway(fake.adapter, OPTIONS), { advanceMs: OPTIONS.deadlineMs });
    expect(run.events).toEqual([]);
    expect(kindOf(run.error)).toBe('timeout');
    expect(fake.signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  it('a cancelled step asks for nothing, reaches the adapter, and is not a provider failure', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ plays: [{ usage: { inputTokens: 7, outputTokens: 1 } }, call('c1')], then: 'hang' });
    const controller = new AbortController();
    const running = step(new ResilientAiGateway(fake.adapter, OPTIONS, metrics), { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    const run = await running;

    expect(run.events).toEqual([]);
    expect(run.error).not.toBeNull();
    expect(fake.signals[0]?.aborted).toBe(true);
    expect(outcomes(metrics)).toEqual({ aborted: 1 });
    expect(run.usage).toEqual([{ inputTokens: 7, outputTokens: 1 }]);
  });

  it('an abort that lands with the last event still asks for no tool', async () => {
    const controller = new AbortController();
    const adapter: AiGatewayAdapter = {
      ...scripted({ plays: [] }).adapter,
      async *runAgentStep() {
        await Promise.resolve();
        yield call('c1');
        yield stop('tool_use');
        controller.abort();
      },
    };
    const run = await step(new ResilientAiGateway(adapter, OPTIONS), { signal: controller.signal });
    expect(run.events).toEqual([]);
    expect(run.error).not.toBeNull();
  });

  it('fails fast when open, sharing one circuit with text generation', async () => {
    const fake = scripted({ plays: [], then: new AiGatewayError('unavailable', { retryable: false }) });
    const gateway = new ResilientAiGateway(fake.adapter, OPTIONS);
    await step(gateway);
    await step(gateway);
    expect(kindOf((await step(gateway)).error)).toBe('circuit_open');
    expect(fake.signals).toHaveLength(2);
    await expect(gateway.generate({ ...STRUCTURED }).next()).rejects.toMatchObject({ kind: 'circuit_open' });
  });
});

describe('usage', () => {
  const count = (inputTokens: number, outputTokens: number) => ({ usage: { inputTokens, outputTokens } });

  it('reports the last count of a call once, and nothing when the provider counted nothing', async () => {
    const counted = scripted({ plays: [count(10, 0), text('Hi'), count(10, 4), stop('end')] });
    expect((await step(new ResilientAiGateway(counted.adapter, OPTIONS))).usage).toEqual([
      { inputTokens: 10, outputTokens: 4 },
    ]);
    const silent = scripted({ plays: [text('Hi'), stop('end')] });
    expect((await step(new ResilientAiGateway(silent.adapter, OPTIONS))).usage).toEqual([]);
  });

  it('adds up every attempt, a failed one included', async () => {
    const failure = new AiGatewayError('unavailable');
    const fake = scripted({ plays: [count(10, 2)], then: failure }, { plays: [count(10, 5), stop('end')] });
    const run = await step(new ResilientAiGateway(fake.adapter, OPTIONS, undefined, () => 0), { advanceMs: 10 });
    expect(run).toMatchObject({ error: null, usage: [{ inputTokens: 20, outputTokens: 7 }] });
  });

  it('reports a call that failed, and ignores a count that is not one', async () => {
    const failure = new AiGatewayError('unavailable', { retryable: false });
    const failed = scripted({ plays: [count(10, 2)], then: failure });
    expect((await step(new ResilientAiGateway(failed.adapter, OPTIONS))).usage).toEqual([
      { inputTokens: 10, outputTokens: 2 },
    ]);
    const nonsense = scripted({ plays: [count(Number.NaN, -1), stop('end')] });
    expect((await step(new ResilientAiGateway(nonsense.adapter, OPTIONS))).usage).toEqual([]);
  });
});

describe('a structured answer', () => {
  type Answer = AiStructuredResult<unknown> | Error | 'hang';

  function answering(...answers: Answer[]): { gateway: ResilientAiGateway; signals: AbortSignal[] } {
    const signals: AbortSignal[] = [];
    const adapter: AiGatewayAdapter = {
      ...scripted({ plays: [] }).adapter,
      generateStructured(_request: AiStructuredRequest, signal?: AbortSignal, onUsage?: AiUsageSink) {
        const answer = answers[Math.min(signals.length, answers.length - 1)]!;
        signals.push(signal!);
        onUsage?.({ inputTokens: 3, outputTokens: 1 });
        if (answer === 'hang') return new Promise(() => undefined);
        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
    };
    return { gateway: new ResilientAiGateway(adapter, OPTIONS, undefined, () => 0), signals };
  }

  async function ask(gateway: ResilientAiGateway, advanceMs = 0, signal?: AbortSignal) {
    const usage: AiUsage[] = [];
    const settled = gateway.generateStructured(STRUCTURED, signal, (count) => usage.push(count)).then(
      (result) => ({ result, error: null as unknown, usage }),
      (error: unknown) => ({ result: null, error, usage }),
    );
    await vi.advanceTimersByTimeAsync(advanceMs);
    return settled;
  }

  it('is returned only when it matches its schema', async () => {
    const good = answering({ stopReason: 'end', value: { topic: 'x' } });
    expect(await ask(good.gateway)).toMatchObject({ result: { stopReason: 'end', value: { topic: 'x' } }, error: null });

    for (const value of [{ topic: 1 }, { topic: 'x', extra: SECRET }, SECRET, undefined]) {
      const bad = answering({ stopReason: 'end', value });
      const { result, error } = await ask(bad.gateway);
      expect(result).toBeNull();
      expect(kindOf(error)).toBe('invalid_response');
      expect(inspect(error, { depth: 10 })).not.toContain(SECRET);
      expect(bad.signals).toHaveLength(1);
    }
  });

  it.each(['refusal', 'max_tokens', 'other'] as const)('says %s and carries no partial value', async (stopReason) => {
    const partial = { stopReason, value: { topic: 'half' } } as AiStructuredResult<unknown>;
    expect((await ask(answering(partial).gateway)).result).toEqual({ stopReason });
  });

  it('retries a retryable failure, counts both attempts, and has no first-token timeout', async () => {
    const retried = answering(new AiGatewayError('rate_limited_upstream'), { stopReason: 'end', value: { topic: 'x' } });
    expect(await ask(retried.gateway, 10)).toMatchObject({ error: null, usage: [{ inputTokens: 6, outputTokens: 2 }] });

    const slow = answering('hang');
    const pending = ask(slow.gateway, OPTIONS.firstTokenTimeoutMs * 2);
    await vi.advanceTimersByTimeAsync(0);
    expect(slow.signals.map((signal) => signal.aborted)).toEqual([false]);
    await vi.advanceTimersByTimeAsync(OPTIONS.deadlineMs);
    expect(kindOf((await pending).error)).toBe('timeout');
    expect(slow.signals.map((signal) => signal.aborted)).toEqual([true]);
  });

  it('stops when the caller aborts', async () => {
    const { gateway, signals } = answering('hang');
    const controller = new AbortController();
    const pending = ask(gateway, 10, controller.signal);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    expect((await pending).result).toBeNull();
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe('an adapter without the optional calls', () => {
  it('is refused as unconfigured and does not open the circuit', async () => {
    const { runAgentStep: _none, ...textOnly } = scripted({ plays: [] }).adapter;
    const gateway = new ResilientAiGateway(textOnly, OPTIONS);
    for (let i = 0; i < 3; i += 1) {
      expect(kindOf((await step(gateway)).error)).toBe('unconfigured');
      await expect(gateway.generateStructured(STRUCTURED)).rejects.toMatchObject({ kind: 'unconfigured' });
    }
    expect(gateway.breaker.current).toBe('closed');
  });
});

describe('what a tool may declare (ADR-064 §6, §10)', () => {
  const declare = (...tools: Partial<AiToolSpec>[]) => () =>
    assertToolSpecs({ audience: tools[0]?.audience ?? 'patient', tools: tools.map((tool) => ({ ...LOOKUP, ...tool })) });

  it('accepts strict read and prepare tools, and a hospital filter on a public search', () => {
    expect(declare({}, { name: 'propose', effect: 'prepare' })).not.toThrow();
    expect(
      declare({ hospitalFilter: 'public_search', input: z.strictObject({ hospitalId: z.uuid().optional() }) }),
    ).not.toThrow();
  });

  it.each(['patientId', 'patient_id', 'userId', 'USER-ID', 'role'])('refuses an identity argument: %s', (name) => {
    expect(declare({ input: z.strictObject({ [name]: z.string() }) })).toThrow(/identity comes from the session/);
    // However deep it is.
    expect(
      declare({ input: z.strictObject({ filters: z.array(z.strictObject({ [name]: z.string() })).optional() }) }),
    ).toThrow(/identity comes from the session/);
  });

  it('refuses a hospital id that is not declared as a filter, or that comes with an effect', () => {
    const input = z.strictObject({ hospitalId: z.string() });
    expect(declare({ input })).toThrow(/only filters a public search/);
    expect(declare({ input, hospitalFilter: 'public_search', effect: 'prepare' })).toThrow(/only filters a public search/);
  });

  it('refuses arguments that are not closed and described at every level', () => {
    expect(declare({ input: z.object({ topic: z.string() }) })).toThrow(/unknown arguments/);
    expect(declare({ input: z.strictObject({ filter: z.object({}) }) })).toThrow(/unknown arguments/);
    expect(declare({ input: z.strictObject({ anything: z.unknown() }) })).toThrow(/must say what "anything" may hold/);
    expect(declare({ input: z.string() })).toThrow(/must take an object/);
  });

  it('refuses a bad name, a duplicate, and a tool of the other assistant', () => {
    expect(declare({ name: 'Book Now' })).toThrow(/snake_case/);
    expect(declare({}, {})).toThrow(/declared twice/);
    expect(declare({ audience: 'patient' }, { name: 'staff', audience: 'clinician' })).toThrow(/not a tool of the patient/);
  });

  it('gives the clinician assistant no actions', () => {
    expect(declare({ audience: 'clinician', effect: 'prepare' })).toThrow(/has no actions/);
  });

  it('is enforced by the gateway, before the adapter', async () => {
    const fake = scripted({ plays: [stop('end')] });
    const request = { ...REQUEST, tools: [{ ...LOOKUP, input: z.strictObject({ patientId: z.string() }) }] };
    expect((await step(new ResilientAiGateway(fake.adapter, OPTIONS), { request })).error).toBeInstanceOf(Error);
    expect(fake.signals).toHaveLength(0);
  });

  it('gives an adapter plain JSON Schema that refuses unknown arguments', () => {
    expect(providerSchemaOf(LOOKUP.input)).toMatchObject({
      type: 'object',
      properties: { topic: { type: 'string', maxLength: 40 } },
      required: ['topic'],
      additionalProperties: false,
    });
  });
});
