/**
 * The adapter conformance contract for `AI_GATEWAY` (RM M16.1, M-8).
 *
 * Every provider adapter bound behind `AI_GATEWAY_INNER`
 * (`src/shared/ai/ai.module.ts`) must pass this suite before it is bound.
 * It codifies what the **existing** port already promises in
 * `ai-gateway.types.ts` and `ai-gateway.errors.ts`; it adds no new
 * capability and says nothing about tool calls or structured output (IC-01,
 * still proposed and blocked on KD-1).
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

import {
  AiGatewayError,
  type AiDelta,
  type AiGatewayErrorKind,
  type AiGatewayPort,
  type AiGenerationRequest,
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
 * - `hang_midway`: it sends some text and then nothing more (abort test).
 * - `cut_off`: it sends some text and stops because the output limit was reached.
 * - `refused`: it ends without an answer, reporting that it declined or blocked it.
 * - `empty`: it ends normally having sent no text.
 * - `broken_stream`: it sends some text and the connection drops.
 */
export type AiAdapterScenario =
  | { readonly kind: 'text'; readonly chunks: readonly string[] }
  | { readonly kind: 'rate_limited' }
  | { readonly kind: 'server_error' }
  | { readonly kind: 'malformed' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'hang' }
  | { readonly kind: 'hang_midway' }
  | { readonly kind: 'cut_off' }
  | { readonly kind: 'refused' }
  | { readonly kind: 'empty' }
  | { readonly kind: 'broken_stream' };

export interface AiAdapterHarness {
  /** An adapter whose transport plays `scenario`. Fixtures only; never a live provider. */
  create(scenario: AiAdapterScenario): AiGatewayPort;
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

/**
 * How an answer that did not finish must surface. The port yields text and
 * nothing else, so a caller stores a stream that simply ends as a **complete**
 * answer: an adapter must throw whenever the provider says otherwise. `partial`
 * says whether text may come first; the caller keeps it and marks it failed.
 */
export const EXPECTED_INCOMPLETE: Readonly<
  Record<'cut_off' | 'refused' | 'empty' | 'broken_stream', { kind: AiGatewayErrorKind; partial: boolean }>
> = {
  cut_off: { kind: 'invalid_response', partial: true },
  refused: { kind: 'invalid_response', partial: true },
  empty: { kind: 'invalid_response', partial: false },
  broken_stream: { kind: 'unavailable', partial: true },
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
export function checkDescription(adapter: AiGatewayPort, expectConfigured: boolean): string[] {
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
export async function checkTextStream(adapter: AiGatewayPort, chunks: readonly string[]): Promise<string[]> {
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
  adapter: AiGatewayPort,
  scenario: keyof typeof EXPECTED_FAILURES,
  secrets: readonly string[],
): Promise<string[]> {
  const expected = EXPECTED_FAILURES[scenario];
  return checkRejection(adapter, expected.kind, expected.retryable, secrets);
}

/** An answer that did not finish rejects, as a typed error that carries no secret. */
export async function checkIncomplete(
  adapter: AiGatewayPort,
  scenario: keyof typeof EXPECTED_INCOMPLETE,
  secrets: readonly string[],
): Promise<string[]> {
  const { kind, partial } = EXPECTED_INCOMPLETE[scenario];
  // Whether it is worth asking again is the adapter's to say here: once text
  // has been sent nobody retries, and before that the default applies.
  return checkRejection(adapter, kind, null, secrets, partial);
}

/** An unconfigured adapter says so in `describe()` and rejects every generation `unconfigured`. */
export async function checkUnconfigured(adapter: AiGatewayPort): Promise<string[]> {
  return [...checkDescription(adapter, false), ...(await checkRejection(adapter, 'unconfigured', false, []))];
}

/**
 * Aborting a generation settles it promptly and yields nothing afterwards,
 * whether or not text had started (`afterFirstDelta`). Rejecting or ending are both acceptable; hanging
 * is not, because the client that disconnected is waiting on it.
 */
export async function checkAbort(adapter: AiGatewayPort, settleMs = 1_000, afterFirstDelta = false): Promise<string[]> {
  const controller = new AbortController();
  const iterator = adapter.generate(contractRequest(), controller.signal)[Symbol.asyncIterator]();
  if (afterFirstDelta && (await iterator.next()).done === true) return ['generate() ended instead of yielding text'];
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

  if (outcome.settled === 'hung') return [`generate() did not settle within ${String(settleMs)} ms of abort`];
  if (outcome.settled === 'resolved' && outcome.result.done !== true) {
    return ['generate() yielded a delta after the request was aborted'];
  }
  return [];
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

    for (const scenario of Object.keys(EXPECTED_INCOMPLETE) as (keyof typeof EXPECTED_INCOMPLETE)[]) {
      it(`never lets a ${scenario} answer end as a complete one: throws '${EXPECTED_INCOMPLETE[scenario].kind}'`, async () => {
        expect(await checkIncomplete(harness.create({ kind: scenario }), scenario, harness.secrets)).toEqual([]);
      });
    }

    it('settles promptly when the caller aborts, before and after the first text', async () => {
      expect(await checkAbort(harness.create({ kind: 'hang' }), harness.abortSettleMs)).toEqual([]);
      expect(await checkAbort(harness.create({ kind: 'hang_midway' }), harness.abortSettleMs, true)).toEqual([]);
    });
  });
}

/** Registers the suite every unconfigured binding must pass. */
export function describeUnconfiguredAiGatewayContract(name: string, create: () => AiGatewayPort): void {
  describe(`AI_GATEWAY unconfigured contract — ${name}`, () => {
    it('reports configured: false and refuses every generation as unconfigured, before any delta', async () => {
      expect(await checkUnconfigured(create())).toEqual([]);
    });
  });
}

/* ── Internals ────────────────────────────────────────────────────── */

async function checkRejection(
  adapter: AiGatewayPort,
  kind: AiGatewayErrorKind,
  /** `null` when the port does not fix it. */
  retryable: boolean | null,
  secrets: readonly string[],
  partialAllowed = false,
): Promise<string[]> {
  let yielded = 0;
  let caught: unknown;
  try {
    for await (const _delta of adapter.generate(contractRequest())) yielded += 1;
  } catch (error) {
    caught = error;
  }
  if (caught === undefined) return [`generate() completed instead of failing '${kind}'`];

  const violations: string[] = [];
  if (yielded > 0 && !partialAllowed) violations.push(`generate() yielded ${String(yielded)} delta(s) before failing (must reject before the first)`);
  if (!(caught instanceof AiGatewayError)) {
    violations.push(`generate() threw ${errorName(caught)}, not an AiGatewayError`);
    return violations;
  }
  if (caught.kind !== kind) violations.push(`error kind is '${caught.kind}', expected '${kind}'`);
  if (retryable !== null && caught.retryable !== retryable) violations.push(`error retryable is ${String(caught.retryable)}, expected ${String(retryable)}`);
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
