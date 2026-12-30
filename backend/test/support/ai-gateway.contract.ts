/**
 * The adapter conformance contract for `AI_GATEWAY` (RM M16.1, M-8).
 *
 * Every provider adapter bound behind `AI_GATEWAY_INNER`
 * (`src/shared/ai/ai.module.ts`) must pass this suite before it is bound.
 * It codifies what the **existing** port already promises in
 * `ai-gateway.types.ts`, `ai-agent.types.ts` and `ai-gateway.errors.ts`; it
 * adds no new capability. An adapter that implements agent steps and
 * structured output (IC-01) also passes `describeAiAgentAdapterContract`.
 *
 * ## How an adapter author uses it
 *
 * ```ts
 * describeAiGatewayAdapterContract('MyAdapter', {
 *   create: (scenario) => new MyAdapter(recordedTransportFor(scenario)),
 *   secrets: ['sk-test-not-a-real-key', 'raw provider error body'],
 * });
 * ```
 *
 * `create` returns an adapter whose **transport** plays the scenario —
 * recorded fixtures or a local HTTP stub, never a live provider and never a
 * key that works. The suite then checks what reaches the caller.
 *
 * ## Why checkers return violations instead of asserting
 *
 * Each `check*` function returns a list of human-readable violations (empty
 * when the adapter conforms). That lets the kit's own spec prove that a
 * broken adapter is caught — a conformance suite nobody has seen fail is not
 * evidence of anything — and lets the `describe*` wrappers report every
 * violation at once rather than the first.
 *
 * ## What this suite is not
 *
 * Not evidence of answer quality, safety or any provider's real behaviour:
 * it only proves the adapter speaks the port's contract. Evaluation is the
 * AI Engineer's (#142, #145).
 */

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  AiGatewayError,
  type AiAgentEvent,
  type AiAgentRequest,
  type AiDelta,
  type AiGatewayAdapter,
  type AiGatewayErrorKind,
  type AiGenerationRequest,
  type AiStopReason,
  type AiStructuredRequest,
  type AiUsage,
} from '../../src/shared/ai';

/**
 * What the adapter's transport must play.
 *
 * - `text`: the provider streams `chunks`, in order, then ends normally.
 * - `rate_limited`: the provider answers 429 (or its equivalent).
 * - `server_error`: the provider answers 5xx / is unreachable.
 * - `malformed`: the provider answers with a body the adapter cannot use.
 * - `timeout`: the adapter's own transport timeout fires before any output.
 * - `hang`: the provider accepts the request and never answers (abort test).
 */
export type AiAdapterScenario =
  | { readonly kind: 'text'; readonly chunks: readonly string[] }
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'server_error' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'hang' };

export interface AiAdapterHarness {
  /** An adapter whose transport plays `scenario`. Fixtures only; never a live provider. */
  create(scenario: AiAdapterScenario): AiGatewayAdapter;
  /**
   * Strings that must never reach an error's message or detail: the test
   * key, the provider's raw error body, a model id — anything the adapter
   * saw that a caller must not.
   */
  readonly secrets: readonly string[];
  /** How long a hung generation may take to settle after abort. Default 1 000 ms. */
  readonly abortSettleMs?: number;
}

/**
 * The failure each scenario must surface as, and the retryability the
 * resilience decorator relies on. `ResilientAiGateway` turns anything that is
 * not an `AiGatewayError` into a non-retryable `unavailable`, so an adapter
 * that throws raw SDK errors silently loses every retry.
 */
export const EXPECTED_FAILURES: Readonly<
  Record<'rate_limited' | 'server_error' | 'malformed' | 'timeout', { kind: AiGatewayErrorKind; retryable: boolean }>
> = {
  rate_limited: { kind: 'rate_limited_upstream', retryable: true },
  server_error: { kind: 'unavailable', retryable: true },
  malformed: { kind: 'invalid_response', retryable: false },
  timeout: { kind: 'timeout', retryable: true },
};

/** A neutral request: no PHI, frozen so an adapter that mutates it fails. */
export function contractRequest(): AiGenerationRequest {
  return deepFreeze({
    system: 'Contract test system text.',
    turns: [{ role: 'user', content: 'Contract test user turn.' }],
    temperature: 0.3,
    maxOutputTokens: 64,
    language: 'en',
  });
}

/* ── Checkers ─────────────────────────────────────────────────────── */

/** `describe()` is well-formed and its `configured` flag is the one expected. */
export function checkDescription(adapter: AiGatewayAdapter, expectConfigured: boolean): string[] {
  const violations: string[] = [];
  let description: unknown;
  try {
    description = adapter.describe();
  } catch (error) {
    return [`describe() threw: ${errorName(error)}`];
  }
  if (typeof description !== 'object' || description === null) return ['describe() did not return an object'];
  const d = description as Record<string, unknown>;
  if (typeof d.name !== 'string' || d.name.trim().length === 0) violations.push('describe().name is not a non-empty string');
  if (typeof d.version !== 'string' || d.version.trim().length === 0) {
    violations.push('describe().version is not a non-empty string');
  }
  if (typeof d.configured !== 'boolean') violations.push('describe().configured is not a boolean');
  else if (d.configured !== expectConfigured) {
    violations.push(`describe().configured is ${String(d.configured)}, expected ${String(expectConfigured)}`);
  }
  return violations;
}

/** A normal answer arrives as ordered, non-empty, non-cumulative `{ text }` deltas. */
export async function checkTextStream(adapter: AiGatewayAdapter, chunks: readonly string[]): Promise<string[]> {
  const violations: string[] = [];
  const deltas: unknown[] = [];
  try {
    for await (const delta of adapter.generate(contractRequest())) deltas.push(delta);
  } catch (error) {
    return [`generate() failed on a normal answer: ${errorName(error)}`];
  }
  if (deltas.length === 0) violations.push('generate() yielded no delta for a normal answer');
  deltas.forEach((delta, index) => {
    if (!isDelta(delta)) violations.push(`delta ${String(index)} is not exactly { text: string }`);
    else if (delta.text.length === 0) violations.push(`delta ${String(index)} is empty`);
  });
  const joined = deltas.filter(isDelta).map((delta) => delta.text).join('');
  const expected = chunks.join('');
  if (joined !== expected) {
    violations.push('the concatenated deltas differ from the provider text (deltas must be increments, never cumulative)');
  }
  return violations;
}

/**
 * A failure rejects **before the first delta**, as an `AiGatewayError` of the
 * expected kind and retryability, whose message and detail carry no secret.
 */
export async function checkFailure(
  adapter: AiGatewayAdapter,
  scenario: keyof typeof EXPECTED_FAILURES,
  secrets: readonly string[],
  call: AdapterCall = 'generate',
): Promise<string[]> {
  const expected = EXPECTED_FAILURES[scenario];
  return checkRejection(adapter, expected.kind, expected.retryable, secrets, call);
}

/** An unconfigured adapter says so in `describe()` and rejects every generation `unconfigured`. */
export async function checkUnconfigured(adapter: AiGatewayAdapter): Promise<string[]> {
  return [...checkDescription(adapter, false), ...(await checkRejection(adapter, 'unconfigured', false, []))];
}

/** The same for the two IC-01 calls, which the unconfigured binding must have in order to refuse. */
export async function checkUnconfiguredAgentCalls(adapter: AiGatewayAdapter): Promise<string[]> {
  return [
    ...(await checkRejection(adapter, 'unconfigured', false, [], 'runAgentStep')),
    ...(await checkRejection(adapter, 'unconfigured', false, [], 'generateStructured')),
  ];
}

/**
 * Aborting a generation that has produced nothing settles it promptly and
 * yields nothing afterwards. Rejecting or ending are both acceptable; hanging
 * is not, because the client that disconnected is waiting on it.
 */
export async function checkAbort(
  adapter: AiGatewayAdapter,
  settleMs = 1_000,
  call: AdapterCall = 'generate',
): Promise<string[]> {
  const controller = new AbortController();
  const iterator = invoke(adapter, call, controller.signal)[Symbol.asyncIterator]();
  const pending = iterator.next().then(
    (result) => ({ settled: 'resolved' as const, result }),
    () => ({ settled: 'rejected' as const }),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();

  let timer: NodeJS.Timeout | undefined;
  const outcome = await Promise.race([
    pending,
    new Promise<{ settled: 'hung' }>((resolve) => {
      timer = setTimeout(() => resolve({ settled: 'hung' }), settleMs);
    }),
  ]);
  clearTimeout(timer);

  if (outcome.settled === 'hung') return [`${call}() did not settle within ${String(settleMs)} ms of abort`];
  if (outcome.settled === 'resolved' && outcome.result.done !== true) {
    return [`${call}() yielded ${call === 'generate' ? 'a delta' : 'output'} after the request was aborted`];
  }
  return [];
}

/* ── Agent steps and structured output (IC-01) ────────────────────── */

/** The calls of an adapter, named so one checker serves all three. */
export type AdapterCall = 'generate' | 'runAgentStep' | 'generateStructured';

/**
 * What the transport must play for the agent contract, besides the failures
 * and the hang of `AiAdapterScenario`.
 *
 * - `step`: the provider streams `text`, asks for `toolCalls` (in one answer,
 *   so more than one is a parallel call) and stops for `reason`.
 * - `structured`: the provider answers with the JSON text `json` and stops.
 *
 * `usage` is what the provider counted, when it counted.
 */
export type AiAgentAdapterScenario =
  | Exclude<AiAdapterScenario, { kind: 'text' }>
  | {
      readonly kind: 'step';
      readonly text: readonly string[];
      readonly toolCalls: readonly { readonly id: string; readonly name: string; readonly json: string }[];
      readonly reason: AiStopReason;
      readonly usage?: AiUsage;
    }
  | { readonly kind: 'structured'; readonly json: string; readonly reason: AiStopReason; readonly usage?: AiUsage };

export interface AiAgentAdapterHarness extends Omit<AiAdapterHarness, 'create'> {
  create(scenario: AiAgentAdapterScenario): AiGatewayAdapter;
}

const LOOKUP = z.strictObject({ topic: z.string() });

/** Invented tools: they exist only as declarations, and nothing can run them. */
export function contractAgentRequest(): AiAgentRequest {
  const tool = (name: string) =>
    ({ name, description: 'Contract test tool.', audience: 'patient', effect: 'read', input: LOOKUP }) as const;
  return {
    ...contractRequest(),
    audience: 'patient',
    turns: [{ role: 'user', content: 'Contract test user turn.' }],
    tools: [tool('lookup_first'), tool('lookup_second')],
  };
}

export function contractStructuredRequest(): AiStructuredRequest<{ topic: string }> {
  return { ...contractRequest(), schemaName: 'contract_answer', schema: LOOKUP };
}

/** One step arrives as text increments, every tool call whole, then exactly one stop. */
export async function checkAgentStep(
  adapter: AiGatewayAdapter,
  scenario: Extract<AiAgentAdapterScenario, { kind: 'step' }>,
): Promise<string[]> {
  if (adapter.runAgentStep === undefined) return ['runAgentStep() is not implemented'];
  const events: AiAgentEvent[] = [];
  const counted: AiUsage[] = [];
  try {
    for await (const event of adapter.runAgentStep(contractAgentRequest(), undefined, (usage) => counted.push(usage))) {
      events.push(event);
    }
  } catch (error) {
    return [`runAgentStep() failed on a normal step: ${errorName(error)}`];
  }

  const violations: string[] = [];
  const text = events.flatMap((event) => (event.type === 'text' ? [event.text] : [])).join('');
  if (text !== scenario.text.join('')) violations.push('the concatenated text events differ from the provider text');
  const calls = events.flatMap((event) =>
    event.type === 'tool_call' ? [{ id: event.id, name: event.name, input: event.input }] : [],
  );
  const expected = scenario.toolCalls.map(({ id, name, json }) => ({ id, name, input: parsedOrRaw(json) }));
  if (JSON.stringify(calls) !== JSON.stringify(expected)) violations.push('the tool calls differ from what the provider asked for');
  const stops = events.filter((event) => event.type === 'stop');
  if (stops.length !== 1 || events.at(-1)?.type !== 'stop') violations.push('the step did not end with exactly one stop event');
  if (stops[0]?.reason !== scenario.reason) violations.push(`the stop reason is '${String(stops[0]?.reason)}', expected '${scenario.reason}'`);
  return [...violations, ...usageViolations(counted, scenario.usage)];
}

/** A structured answer arrives as the value, unchecked; anything but `end` carries none. */
export async function checkStructured(
  adapter: AiGatewayAdapter,
  scenario: Extract<AiAgentAdapterScenario, { kind: 'structured' }>,
): Promise<string[]> {
  if (adapter.generateStructured === undefined) return ['generateStructured() is not implemented'];
  const counted: AiUsage[] = [];
  let result: unknown;
  try {
    result = await adapter.generateStructured(contractStructuredRequest(), undefined, (usage) => counted.push(usage));
  } catch (error) {
    return [`generateStructured() failed on a normal answer: ${errorName(error)}`];
  }
  const expected =
    scenario.reason === 'end' ? { stopReason: 'end', value: parsedOrRaw(scenario.json) } : { stopReason: scenario.reason };
  return [
    ...(JSON.stringify(result) === JSON.stringify(expected) ? [] : ['the structured result differs from what the provider answered']),
    ...usageViolations(counted, scenario.usage),
  ];
}

/** Arguments that are not JSON are passed on as the raw text, for the gateway to refuse. */
function parsedOrRaw(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return json;
  }
}

/** The last report is the provider's total; no count means no report, never a zero. */
function usageViolations(counted: readonly AiUsage[], expected: AiUsage | undefined): string[] {
  const last = counted.at(-1);
  if (expected === undefined) return counted.length === 0 ? [] : ['usage was reported although the provider supplied none'];
  return last?.inputTokens === expected.inputTokens && last.outputTokens === expected.outputTokens
    ? []
    : ['the reported usage differs from the provider count'];
}

/* ── Vitest wrappers ──────────────────────────────────────────────── */

/** Registers the full conformance suite for a configured provider adapter. */
export function describeAiGatewayAdapterContract(name: string, harness: AiAdapterHarness): void {
  describe(`AI_GATEWAY adapter contract — ${name}`, () => {
    const chunks = ['Contract ', 'answer ', 'text.'];

    it('describes itself as configured, with a name and a pinned version', () => {
      expect(checkDescription(harness.create({ kind: 'text', chunks }), true)).toEqual([]);
    });

    it('streams a normal answer as ordered, non-cumulative deltas', async () => {
      expect(await checkTextStream(harness.create({ kind: 'text', chunks }), chunks)).toEqual([]);
    });

    for (const scenario of Object.keys(EXPECTED_FAILURES) as (keyof typeof EXPECTED_FAILURES)[]) {
      const { kind, retryable } = EXPECTED_FAILURES[scenario];
      it(`maps ${scenario} to a ${retryable ? 'retryable' : 'non-retryable'} '${kind}' before any delta, leaking nothing`, async () => {
        expect(await checkFailure(harness.create({ kind: scenario }), scenario, harness.secrets)).toEqual([]);
      });
    }

    it('settles promptly when the caller aborts', async () => {
      expect(await checkAbort(harness.create({ kind: 'hang' }), harness.abortSettleMs)).toEqual([]);
    });
  });
}

/** Registers the IC-01 suite, for an adapter that implements both optional calls. */
export function describeAiAgentAdapterContract(name: string, harness: AiAgentAdapterHarness): void {
  describe(`AI_GATEWAY agent adapter contract — ${name}`, () => {
    const usage: AiUsage = { inputTokens: 21, outputTokens: 8 };
    const call = (id: string, tool: string) => ({ id, name: tool, json: '{"topic":"contract"}' });
    const steps: Record<string, Extract<AiAgentAdapterScenario, { kind: 'step' }>> = {
      'a text answer': { kind: 'step', text: ['Contract ', 'answer.'], toolCalls: [], reason: 'end', usage },
      'one tool call': { kind: 'step', text: ['One moment.'], toolCalls: [call('c1', 'lookup_first')], reason: 'tool_use', usage },
      'parallel tool calls': {
        kind: 'step',
        text: [],
        toolCalls: [call('c1', 'lookup_first'), call('c2', 'lookup_second')],
        reason: 'tool_use',
        usage,
      },
      'arguments that are not JSON': {
        kind: 'step',
        text: [],
        toolCalls: [{ id: 'c1', name: 'lookup_first', json: '{"topic":' }],
        reason: 'tool_use',
      },
      'a refusal': { kind: 'step', text: [], toolCalls: [], reason: 'refusal', usage },
      'an answer cut at the token limit': { kind: 'step', text: ['Contract ans'], toolCalls: [], reason: 'max_tokens', usage },
      'a step the provider did not count': { kind: 'step', text: ['Contract answer.'], toolCalls: [], reason: 'end' },
    };
    for (const [label, scenario] of Object.entries(steps)) {
      it(`runs a step: ${label}`, async () => {
        expect(await checkAgentStep(harness.create(scenario), scenario)).toEqual([]);
      });
    }

    const answers: Record<string, Extract<AiAgentAdapterScenario, { kind: 'structured' }>> = {
      'a value': { kind: 'structured', json: '{"topic":"contract"}', reason: 'end', usage },
      'text that is not JSON': { kind: 'structured', json: 'Contract answer.', reason: 'end' },
      'a refusal': { kind: 'structured', json: '', reason: 'refusal', usage },
      'an answer cut at the token limit': { kind: 'structured', json: '{"topic":"contr', reason: 'max_tokens', usage },
    };
    for (const [label, scenario] of Object.entries(answers)) {
      it(`answers in a shape: ${label}`, async () => {
        expect(await checkStructured(harness.create(scenario), scenario)).toEqual([]);
      });
    }

    for (const call of ['runAgentStep', 'generateStructured'] as const) {
      for (const scenario of Object.keys(EXPECTED_FAILURES) as (keyof typeof EXPECTED_FAILURES)[]) {
        it(`${call}: maps ${scenario} before any output, leaking nothing`, async () => {
          expect(await checkFailure(harness.create({ kind: scenario }), scenario, harness.secrets, call)).toEqual([]);
        });
      }

      it(`${call}: settles promptly when the caller aborts`, async () => {
        expect(await checkAbort(harness.create({ kind: 'hang' }), harness.abortSettleMs, call)).toEqual([]);
      });
    }
  });
}

/** Registers the suite every unconfigured binding must pass. */
export function describeUnconfiguredAiGatewayContract(name: string, create: () => AiGatewayAdapter): void {
  describe(`AI_GATEWAY unconfigured contract — ${name}`, () => {
    it('reports configured: false and refuses every generation as unconfigured, before any delta', async () => {
      expect(await checkUnconfigured(create())).toEqual([]);
    });

    it('refuses every agent step and structured answer as unconfigured, before any output', async () => {
      expect(await checkUnconfiguredAgentCalls(create())).toEqual([]);
    });
  });
}

/* ── Internals ────────────────────────────────────────────────────── */

/** Any call as a stream of outputs. An adapter without the call fails like any other wrong error. */
async function* invoke(adapter: AiGatewayAdapter, call: AdapterCall, signal?: AbortSignal): AsyncGenerator<unknown> {
  if (call === 'generate') yield* adapter.generate(contractRequest(), signal);
  else if (call === 'runAgentStep') {
    if (adapter.runAgentStep === undefined) throw new Error('runAgentStep() is not implemented');
    yield* adapter.runAgentStep(contractAgentRequest(), signal);
  } else {
    if (adapter.generateStructured === undefined) throw new Error('generateStructured() is not implemented');
    yield await adapter.generateStructured(contractStructuredRequest(), signal);
  }
}

async function checkRejection(
  adapter: AiGatewayAdapter,
  kind: AiGatewayErrorKind,
  retryable: boolean,
  secrets: readonly string[],
  call: AdapterCall = 'generate',
): Promise<string[]> {
  let yielded = 0;
  let caught: unknown;
  try {
    for await (const _output of invoke(adapter, call)) yielded += 1;
  } catch (error) {
    caught = error;
  }
  if (caught === undefined) return [`${call}() completed instead of failing '${kind}'`];

  const violations: string[] = [];
  if (yielded > 0) violations.push(`${call}() yielded ${String(yielded)} delta(s) before failing (must reject before the first)`);
  if (!(caught instanceof AiGatewayError)) {
    violations.push(`${call}() threw ${errorName(caught)}, not an AiGatewayError`);
    return violations;
  }
  if (caught.kind !== kind) violations.push(`error kind is '${caught.kind}', expected '${kind}'`);
  if (caught.retryable !== retryable) violations.push(`error retryable is ${String(caught.retryable)}, expected ${String(retryable)}`);
  const surfaces = [caught.message, caught.detail ?? '', JSON.stringify(caught.getResponse())];
  for (const secret of secrets) {
    if (secret.length > 0 && surfaces.some((surface) => surface.includes(secret))) {
      violations.push('an error message or detail contains a harness secret');
      break;
    }
  }
  return violations;
}

function isDelta(value: unknown): value is AiDelta {
  if (typeof value !== 'object' || value === null) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === 'text' && typeof (value as { text: unknown }).text === 'string';
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}
