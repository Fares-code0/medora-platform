import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppException } from '../../common/errors/app.exception';
import { AiGatewayMetrics, type AiGatewayOutcome } from '../metrics';

import { AI_GATEWAY_ERROR_KINDS, AiGatewayError, aiFailureCode } from './ai-gateway.errors';
import type { AiDelta, AiGatewayPort, AiGenerationRequest } from './ai-gateway.types';
import { type AiResilienceOptions, ResilientAiGateway } from './resilient-ai-gateway';
import { UnconfiguredAiGateway } from './unconfigured-ai-gateway';

/**
 * The resilience decorator (traceability M-8), driven by a scripted fake
 * inner gateway under fake timers.
 *
 * **Not provider evidence.** Every failure here is one the fake was told to
 * raise, already typed; what a real provider raises, and how fast, is unknown
 * until one is approved and its adapter maps its errors onto `AiGatewayError`.
 */

const REQUEST: AiGenerationRequest = {
  system: 'system',
  turns: [{ role: 'user', content: 'question' }],
  temperature: 0.3,
  maxOutputTokens: 100,
  language: 'en',
};

const OPTIONS: AiResilienceOptions = {
  deadlineMs: 10_000,
  firstTokenTimeoutMs: 1_000,
  maxRetries: 2,
  retryBaseDelayMs: 100,
  retryMaxDelayMs: 1_000,
  breakerFailureThreshold: 3,
  breakerCooldownMs: 5_000,
};

/** What one call to the fake does. */
type Step =
  | { readonly kind: 'stream'; readonly deltas: readonly string[]; readonly gapMs?: number }
  | { readonly kind: 'fail'; readonly error: unknown }
  | {
      readonly kind: 'stream-then-fail';
      readonly deltas: readonly string[];
      readonly error: unknown;
    }
  | { readonly kind: 'hang'; readonly deltas?: readonly string[] };

interface Fake {
  readonly gateway: AiGatewayPort;
  /** The signal each call received, in order. */
  readonly signals: AbortSignal[];
  /** How many iterators were released through `return()`. */
  returned: number;
}

function scripted(...steps: Step[]): Fake {
  const fake: Fake = { gateway: undefined as never, signals: [], returned: 0 };
  let call = 0;
  const gateway: AiGatewayPort = {
    generate(_request: AiGenerationRequest, signal?: AbortSignal): AsyncIterable<AiDelta> {
      const step = steps[Math.min(call, steps.length - 1)];
      call += 1;
      if (step === undefined || signal === undefined) throw new Error('fixture: no step or signal');
      fake.signals.push(signal);

      async function* run(): AsyncGenerator<AiDelta> {
        try {
          switch (step!.kind) {
            case 'fail':
              throw step!.error;
            case 'stream':
              for (const text of step!.deltas) {
                if (step!.gapMs !== undefined)
                  await new Promise((resolve) => setTimeout(resolve, step!.gapMs));
                yield { text };
              }
              return;
            case 'stream-then-fail':
              for (const text of step!.deltas) yield { text };
              throw step!.error;
            case 'hang':
              for (const text of step!.deltas ?? []) yield { text };
              // An adapter that ignores its signal: only the decorator's race ends this.
              await new Promise<never>(() => undefined);
          }
        } finally {
          fake.returned += 1;
        }
      }
      return run();
    },
    describe: () => ({ name: 'Fake', version: 'test', configured: true }),
  };
  (fake as { gateway: AiGatewayPort }).gateway = gateway;
  return fake;
}

interface Run {
  readonly deltas: string[];
  readonly error: unknown;
}

/** Drains one generation, advancing fake time by `advanceMs` while it runs. */
async function run(gateway: AiGatewayPort, advanceMs = 0, signal?: AbortSignal): Promise<Run> {
  const deltas: string[] = [];
  const done = (async (): Promise<Run> => {
    try {
      for await (const delta of gateway.generate(REQUEST, signal)) deltas.push(delta.text);
      return { deltas, error: null };
    } catch (error) {
      return { deltas, error };
    }
  })();
  await vi.advanceTimersByTimeAsync(advanceMs);
  return done;
}

function kindOf(error: unknown): string | null {
  return error instanceof AiGatewayError ? error.kind : null;
}

function outcomes(metrics: AiGatewayMetrics): Record<string, number> {
  return Object.fromEntries(metrics.snapshot().outcomes);
}

const unavailable = (): AiGatewayError => new AiGatewayError('unavailable');

beforeEach(() => {
  vi.useFakeTimers();
  // The breaker's "circuit opened" line; asserted on below where it matters.
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ResilientAiGateway — pass-through', () => {
  it('streams the inner deltas unchanged and records a success', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ kind: 'stream', deltas: ['Hel', 'lo'] });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, metrics);

    const result = await run(gateway);

    expect(result).toEqual({ deltas: ['Hel', 'lo'], error: null });
    expect(fake.signals).toHaveLength(1);
    expect(outcomes(metrics)).toEqual({ success: 1 });
    expect(gateway.breaker.current).toBe('closed');
  });

  it('delegates describe() to the inner adapter', () => {
    const gateway = new ResilientAiGateway(new UnconfiguredAiGateway(), OPTIONS);

    expect(gateway.describe()).toEqual({
      name: 'Medora Clinical Assistant',
      version: 'unconfigured',
      configured: false,
    });
  });
});

describe('ResilientAiGateway — retries only before the first delta', () => {
  it('retries a retryable failure with exponential backoff, then streams once', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted(
      { kind: 'fail', error: unavailable() },
      { kind: 'fail', error: unavailable() },
      { kind: 'stream', deltas: ['ok'] },
    );
    // random() just under 1 → just under the ceiling: 99 ms, then 199 ms.
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, metrics, () => 0.999_999);

    const pending = run(gateway);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(98);
    expect(fake.signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.signals).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(198);
    expect(fake.signals).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);

    const result = await pending;
    expect(result).toEqual({ deltas: ['ok'], error: null });
    expect(fake.signals).toHaveLength(3);
    expect(Object.fromEntries(metrics.snapshot().retries)).toEqual({ unavailable: 2 });
    expect(outcomes(metrics)).toEqual({ success: 1 });
  });

  it('applies jitter: random() scales the backoff down', async () => {
    const fake = scripted(
      { kind: 'fail', error: unavailable() },
      { kind: 'stream', deltas: ['ok'] },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, undefined, () => 0.5);

    const pending = run(gateway);
    await vi.advanceTimersByTimeAsync(49);
    expect(fake.signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.signals).toHaveLength(2);
    expect((await pending).error).toBeNull();
  });

  it('gives up after maxRetries and throws the typed error', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ kind: 'fail', error: unavailable() });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, metrics);

    const result = await run(gateway, 5_000);

    expect(kindOf(result.error)).toBe('unavailable');
    expect(fake.signals).toHaveLength(OPTIONS.maxRetries + 1);
    expect(outcomes(metrics)).toEqual({ unavailable: 1 });
  });

  it('does not retry a non-retryable failure', async () => {
    const fake = scripted({ kind: 'fail', error: new AiGatewayError('invalid_response') });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);

    const result = await run(gateway, 5_000);

    expect(kindOf(result.error)).toBe('invalid_response');
    expect(fake.signals).toHaveLength(1);
  });

  it('never retries after a delta was emitted — no duplicated output', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted(
      { kind: 'stream-then-fail', deltas: ['partial '], error: unavailable() },
      { kind: 'stream', deltas: ['SECOND ANSWER'] },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, metrics);

    const result = await run(gateway, 5_000);

    expect(result.deltas).toEqual(['partial ']);
    expect(kindOf(result.error)).toBe('unavailable');
    expect(fake.signals).toHaveLength(1);
    expect(metrics.snapshot().retries.size).toBe(0);
  });

  it('classifies an untyped adapter error as non-retryable `unavailable` and does not pass its text on', async () => {
    const fake = scripted({
      kind: 'fail',
      error: new Error('provider said: patient John Doe, req_123'),
    });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);

    const result = await run(gateway, 5_000);

    expect(kindOf(result.error)).toBe('unavailable');
    expect((result.error as Error).message).toBe(
      'The assistant is temporarily unavailable. Try again.',
    );
    expect(JSON.stringify(result.error)).not.toContain('John');
    expect(fake.signals).toHaveLength(1);
  });

  it('waits at least an upstream retryAfterMs hint', async () => {
    const fake = scripted(
      { kind: 'fail', error: new AiGatewayError('rate_limited_upstream', { retryAfterMs: 800 }) },
      { kind: 'stream', deltas: ['ok'] },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, undefined, () => 0);

    const pending = run(gateway);
    await vi.advanceTimersByTimeAsync(799);
    expect(fake.signals).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.signals).toHaveLength(2);
    expect((await pending).error).toBeNull();
  });

  it('does not retry when the backoff would cross the deadline', async () => {
    const fake = scripted(
      {
        kind: 'fail',
        error: new AiGatewayError('rate_limited_upstream', { retryAfterMs: 60_000 }),
      },
      { kind: 'stream', deltas: ['ok'] },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);

    const result = await run(gateway, 0);

    expect(kindOf(result.error)).toBe('rate_limited_upstream');
    expect(fake.signals).toHaveLength(1);
  });
});

describe('ResilientAiGateway — timeouts', () => {
  it('fails `timeout` when no first token arrives in time, and aborts the inner call', async () => {
    const fake = scripted({ kind: 'hang' });
    const gateway = new ResilientAiGateway(fake.gateway, { ...OPTIONS, maxRetries: 0 });

    const pending = run(gateway);
    await vi.advanceTimersByTimeAsync(999);
    expect(fake.signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const result = await pending;
    expect(kindOf(result.error)).toBe('timeout');
    expect(fake.signals[0]?.aborted).toBe(true);
  });

  it('retries a first-token timeout (nothing was emitted)', async () => {
    const fake = scripted({ kind: 'hang' }, { kind: 'stream', deltas: ['late but fine'] });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, undefined, () => 0);

    const result = await run(gateway, 1_100);

    expect(result).toEqual({ deltas: ['late but fine'], error: null });
    expect(fake.signals).toHaveLength(2);
  });

  it('stops the first-token clock at the first delta', async () => {
    const fake = scripted({ kind: 'stream', deltas: ['a', 'b'], gapMs: 900 });
    // Two 900 ms gaps: 1 800 ms in total, past the 1 000 ms first-token limit.
    const gateway = new ResilientAiGateway(fake.gateway, { ...OPTIONS, maxRetries: 0 });

    const result = await run(gateway, 2_000);

    expect(result).toEqual({ deltas: ['a', 'b'], error: null });
  });

  it('ends a stream that outlives the overall deadline as `timeout`, keeping what was streamed, without retry', async () => {
    const fake = scripted(
      { kind: 'hang', deltas: ['partial'] },
      { kind: 'stream', deltas: ['never'] },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);

    const pending = run(gateway);
    await vi.advanceTimersByTimeAsync(OPTIONS.deadlineMs - 1);
    expect(fake.signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const result = await pending;
    expect(result.deltas).toEqual(['partial']);
    expect(kindOf(result.error)).toBe('timeout');
    expect((result.error as AiGatewayError).retryable).toBe(false);
    expect(fake.signals).toHaveLength(1);
    expect(fake.signals[0]?.aborted).toBe(true);
  });

  it('counts retries and backoff against the same deadline', async () => {
    const fake = scripted({ kind: 'hang' });
    // First-token 4 s per attempt, deadline 10 s, retries unlimited in practice.
    const gateway = new ResilientAiGateway(
      fake.gateway,
      { ...OPTIONS, firstTokenTimeoutMs: 4_000, maxRetries: 5 },
      undefined,
      () => 0,
    );

    const result = await run(gateway, 20_000);

    expect(kindOf(result.error)).toBe('timeout');
    // 0–4 s, 4–8 s, then 8–10 s is cut by the deadline: three attempts.
    expect(fake.signals).toHaveLength(3);
  });
});

describe('ResilientAiGateway — circuit breaker', () => {
  const failing = (): AiGatewayError => new AiGatewayError('invalid_response');

  it('opens after N consecutive failed generations and fails fast without calling the adapter', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ kind: 'fail', error: failing() });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, metrics);

    for (let index = 0; index < OPTIONS.breakerFailureThreshold; index += 1) {
      expect(kindOf((await run(gateway)).error)).toBe('invalid_response');
    }
    expect(gateway.breaker.current).toBe('open');

    const refused = await run(gateway);
    expect(kindOf(refused.error)).toBe('circuit_open');
    expect(refused.error).toBeInstanceOf(AppException);
    expect(fake.signals).toHaveLength(OPTIONS.breakerFailureThreshold);
    expect(metrics.snapshot().circuit).toBe('open');
    expect(metrics.snapshot().circuitOpened).toBe(1);
    expect(outcomes(metrics)).toEqual({ invalid_response: 3, circuit_open: 1 });
  });

  it('a success resets the consecutive count', async () => {
    const fake = scripted(
      { kind: 'fail', error: failing() },
      { kind: 'fail', error: failing() },
      { kind: 'stream', deltas: ['ok'] },
      { kind: 'fail', error: failing() },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);

    for (let index = 0; index < 5; index += 1) await run(gateway);

    expect(gateway.breaker.current).toBe('closed');
  });

  it('half-opens after the cooldown: one probe, concurrent callers still fail fast, success closes it', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted(
      { kind: 'fail', error: failing() },
      { kind: 'fail', error: failing() },
      { kind: 'fail', error: failing() },
      { kind: 'stream', deltas: ['probe ok'], gapMs: 100 },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, metrics);
    for (let index = 0; index < 3; index += 1) await run(gateway);

    await vi.advanceTimersByTimeAsync(OPTIONS.breakerCooldownMs - 1);
    expect(kindOf((await run(gateway)).error)).toBe('circuit_open');
    await vi.advanceTimersByTimeAsync(1);

    const probe = run(gateway);
    // The probe is in flight (waiting on its 100 ms gap): a second caller is refused.
    const concurrent = await run(gateway);
    expect(kindOf(concurrent.error)).toBe('circuit_open');
    expect(gateway.breaker.current).toBe('half_open');

    await vi.advanceTimersByTimeAsync(100);
    expect(await probe).toEqual({ deltas: ['probe ok'], error: null });
    expect(gateway.breaker.current).toBe('closed');
    expect(metrics.snapshot().circuit).toBe('closed');
  });

  it('a failed probe re-opens the circuit for another cooldown', async () => {
    const fake = scripted({ kind: 'fail', error: failing() });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);
    for (let index = 0; index < 3; index += 1) await run(gateway);

    await vi.advanceTimersByTimeAsync(OPTIONS.breakerCooldownMs);
    expect(kindOf((await run(gateway)).error)).toBe('invalid_response');
    expect(gateway.breaker.current).toBe('open');
    expect(kindOf((await run(gateway)).error)).toBe('circuit_open');
    expect(fake.signals).toHaveLength(4);
  });

  it('a retried-then-successful generation is one success, not a failure', async () => {
    const fake = scripted(
      { kind: 'fail', error: unavailable() },
      { kind: 'stream', deltas: ['ok'] },
    );
    const gateway = new ResilientAiGateway(
      fake.gateway,
      { ...OPTIONS, breakerFailureThreshold: 1 },
      undefined,
      () => 0,
    );

    expect((await run(gateway)).error).toBeNull();
    expect(gateway.breaker.current).toBe('closed');
  });
});

describe('ResilientAiGateway — the unconfigured stub keeps today’s behaviour', () => {
  it('is not retried, never opens the breaker, and keeps the 503 service_unavailable message', async () => {
    const metrics = new AiGatewayMetrics();
    const gateway = new ResilientAiGateway(new UnconfiguredAiGateway(), OPTIONS, metrics);

    for (let index = 0; index < OPTIONS.breakerFailureThreshold * 3; index += 1) {
      const { error } = await run(gateway);
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getStatus()).toBe(503);
      expect((error as AppException).code).toBe('service_unavailable');
      expect((error as AppException).message).toBe('The AI assistant is not configured');
      expect(kindOf(error)).toBe('unconfigured');
    }

    expect(gateway.breaker.current).toBe('closed');
    expect(metrics.snapshot().retries.size).toBe(0);
    expect(outcomes(metrics)).toEqual({ unconfigured: 9 });
  });
});

describe('ResilientAiGateway — abort propagation', () => {
  it('aborts the inner call when the caller aborts, without retry or breaker charge', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ kind: 'hang', deltas: ['a'] });
    const gateway = new ResilientAiGateway(
      fake.gateway,
      { ...OPTIONS, breakerFailureThreshold: 1 },
      metrics,
    );
    const controller = new AbortController();

    const pending = run(gateway, 0, controller.signal);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    const result = await pending;

    expect(result.deltas).toEqual(['a']);
    expect(result.error).toBeInstanceOf(Error);
    expect(kindOf(result.error)).toBeNull();
    expect(fake.signals[0]?.aborted).toBe(true);
    expect(fake.signals).toHaveLength(1);
    expect(gateway.breaker.current).toBe('closed');
    expect(outcomes(metrics)).toEqual({ aborted: 1 });
  });

  it('aborts the inner call when the consumer stops pulling (return())', async () => {
    const metrics = new AiGatewayMetrics();
    const fake = scripted({ kind: 'stream', deltas: ['a', 'b', 'c'] });
    const gateway = new ResilientAiGateway(
      fake.gateway,
      { ...OPTIONS, breakerFailureThreshold: 1 },
      metrics,
    );

    const seen: string[] = [];
    for await (const delta of gateway.generate(REQUEST)) {
      seen.push(delta.text);
      break;
    }

    expect(seen).toEqual(['a']);
    expect(fake.signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.returned).toBe(1);
    expect(gateway.breaker.current).toBe('closed');
    expect(outcomes(metrics)).toEqual({ aborted: 1 });
  });

  it('stops during backoff when the caller aborts', async () => {
    const fake = scripted(
      { kind: 'fail', error: unavailable() },
      { kind: 'stream', deltas: ['never'] },
    );
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS, undefined, () => 0.999_999);
    const controller = new AbortController();

    const pending = run(gateway, 0, controller.signal);
    await vi.advanceTimersByTimeAsync(50);
    controller.abort();
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pending;

    expect(result.error).toBeInstanceOf(Error);
    expect(kindOf(result.error)).toBeNull();
    expect(fake.signals).toHaveLength(1);
  });

  it('never calls the adapter for an already-aborted signal', async () => {
    const fake = scripted({ kind: 'stream', deltas: ['never'] });
    const gateway = new ResilientAiGateway(fake.gateway, OPTIONS);
    const controller = new AbortController();
    controller.abort();

    const result = await run(gateway, 0, controller.signal);

    expect(result.error).toBeInstanceOf(Error);
    expect(fake.signals).toHaveLength(0);
  });
});

describe('the error taxonomy', () => {
  it('every kind is a 503 service_unavailable AppException with a fixed sentence', () => {
    for (const kind of AI_GATEWAY_ERROR_KINDS) {
      const error = new AiGatewayError(kind, { detail: 'operator detail' });
      expect(error).toBeInstanceOf(AppException);
      expect(error.getStatus()).toBe(503);
      expect(error.code).toBe('service_unavailable');
      expect(error.message.length).toBeGreaterThan(0);
      expect(aiFailureCode(error)).toBe(`ai_${kind}`);
    }
    expect(aiFailureCode(new Error('x'))).toBe('generation_failed');
  });

  it('retryable by default: timeout, unavailable, rate_limited_upstream — never unconfigured, circuit_open, invalid_response', () => {
    const retryable = AI_GATEWAY_ERROR_KINDS.filter((kind) => new AiGatewayError(kind).retryable);
    expect(retryable.sort()).toEqual(['rate_limited_upstream', 'timeout', 'unavailable']);
  });

  it('every error kind is a metrics outcome', () => {
    // Compile-time: the metrics vocabulary accepts every error kind.
    const asOutcomes: readonly AiGatewayOutcome[] = AI_GATEWAY_ERROR_KINDS;
    expect(asOutcomes).toHaveLength(6);
  });
});
