import { Logger } from '@nestjs/common';

import type { AiCircuitState, AiGatewayMetrics, AiGatewayOutcome } from '../metrics';

import { AgentStepReader, assertToolSpecs, parseStructured, UnusableModelOutput } from './ai-agent-checks';
import type {
  AiAgentEvent,
  AiAgentRequest,
  AiStructuredRequest,
  AiStructuredResult,
  AiUsage,
  AiUsageSink,
} from './ai-agent.types';
import { AiGatewayError } from './ai-gateway.errors';
import type {
  AiDelta,
  AiGatewayAdapter,
  AiGatewayPort,
  AiGenerationRequest,
  AiModelDescription,
} from './ai-gateway.types';

/**
 * Provider-independent resilience around whatever adapter is bound behind
 * `AI_GATEWAY` (traceability M-8).
 *
 * `AiKernelModule` binds `AI_GATEWAY` to this decorator and the decorator to
 * the inner binding (today `UnconfiguredAiGateway`; a provider adapter, once
 * one is approved, replaces only the inner binding). Callers see the same
 * port and the same three outcomes (`complete` / `stopped` / `error`).
 *
 * ## What it adds
 *
 * - **An overall deadline** per generation (`deadlineMs`), retries and
 *   backoff included. Past it the attempt is aborted and the stream fails
 *   `timeout`, keeping whatever was already streamed for the caller to store.
 * - **A first-token timeout** per attempt (`firstTokenTimeoutMs`).
 * - **Bounded retries** with exponential backoff and full jitter, only for an
 *   error classified retryable **and only while nothing has been emitted**.
 *   Once a delta has reached the caller a retry would stream a second answer
 *   after the first one's opening words, so any later failure is final.
 * - **A circuit breaker**: after `breakerFailureThreshold` consecutive failed
 *   generations it opens and fails fast (`circuit_open`) without calling the
 *   adapter; after `breakerCooldownMs` one half-open probe is let through,
 *   which closes it on success or re-opens it on failure.
 * - **The same for an agent step and a structured answer** (IC-01): one path
 *   serves all three calls. A structured answer has no first token, so only
 *   the deadline bounds it.
 * - **Checked model output** (`ai-agent-checks.ts`): tool arguments and
 *   structured values reach the caller only if they match their schema.
 * - **Tools are off** unless `toolCalls` says otherwise, and nothing in this
 *   repository does: ADR-064 D2 is open. A request offering tools is refused
 *   `unconfigured` before the adapter sees it.
 * - **Abort propagation**: the caller's signal aborts the attempt's own
 *   signal, which is what the adapter receives; an abort is never retried
 *   and never counted against the breaker.
 *
 * ## What it does not count as a provider failure
 *
 * `unconfigured` (no adapter, no key) is a configuration state: it is
 * neither retried nor counted, so a deployment without a key keeps
 * answering with today's message instead of `circuit_open` after N sends.
 *
 * ## Scope and evidence
 *
 * Per instance: the breaker and the counters live in this process, like the
 * rate limiter's in-memory fallback. Its tests drive a scripted fake inner
 * gateway with fake timers (`resilient-ai-gateway.spec.ts`); **that is not
 * evidence about any real provider**, whose error shapes, latencies and
 * retry semantics are unknown until one is approved and its adapter maps
 * them onto `AiGatewayError`.
 *
 * Nothing here reads, logs or labels prompt or completion content.
 */
export interface AiResilienceOptions {
  readonly deadlineMs: number;
  readonly firstTokenTimeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly retryMaxDelayMs: number;
  readonly breakerFailureThreshold: number;
  readonly breakerCooldownMs: number;
  /**
   * Whether a request may offer tools. Absent means no. Turning it on is a
   * reviewed code change that waits for ADR-064 D2, not a deployment setting.
   */
  readonly toolCalls?: boolean;
}

/** DI token for the adapter the decorator wraps. Kernel-internal. */
export const AI_GATEWAY_INNER = Symbol('AI_GATEWAY_INNER');

type Ticket = 'normal' | 'probe';

/** One kind of call to the adapter, and what makes its output deliverable. */
interface GatewayCall<Raw, Out> {
  /** Starts one attempt. */
  open(signal: AbortSignal, onUsage: AiUsageSink): AsyncIterable<Raw>;
  /** A new reader per attempt: a retried attempt must not see an earlier one's events. */
  reader(): {
    /** Checks one event and returns what may be delivered now. */
    read(event: Raw): readonly Out[];
    /** What the normal end of the stream releases, or throws if it was incomplete. */
    end(): readonly Out[];
  };
  readonly retries: boolean;
  readonly firstTokenTimeout: boolean;
}

interface Progress {
  /** Something reached the caller: from here on a failure is final. */
  emitted: boolean;
  /** The adapter finished and its output was accepted. */
  completed: boolean;
}

/**
 * Consecutive-failure breaker. `closed` → (N failures) → `open` →
 * (cooldown) → `half_open` (one probe) → `closed` | `open`.
 */
export class AiCircuitBreaker {
  private state: AiCircuitState = 'closed';
  private failures = 0;
  private openedAt = 0;
  private probeInFlight = false;
  private readonly logger = new Logger('AiCircuitBreaker');

  constructor(
    private readonly threshold: number,
    private readonly cooldownMs: number,
    private readonly onState: (state: AiCircuitState) => void = () => undefined,
  ) {}

  get current(): AiCircuitState {
    return this.state;
  }

  /** Lets a generation through, or throws `circuit_open`. */
  admit(): Ticket {
    if (this.state === 'open') {
      if (Date.now() - this.openedAt < this.cooldownMs) throw new AiGatewayError('circuit_open');
      this.transition('half_open');
    }
    if (this.state === 'half_open') {
      if (this.probeInFlight) throw new AiGatewayError('circuit_open');
      this.probeInFlight = true;
      return 'probe';
    }
    return 'normal';
  }

  success(ticket: Ticket): void {
    if (ticket === 'probe') {
      this.probeInFlight = false;
      this.failures = 0;
      this.transition('closed');
      return;
    }
    if (this.state === 'closed') this.failures = 0;
  }

  failure(ticket: Ticket): void {
    if (ticket === 'probe') {
      this.probeInFlight = false;
      this.open();
      return;
    }
    if (this.state !== 'closed') return;
    this.failures += 1;
    if (this.failures >= this.threshold) this.open();
  }

  /** An outcome that says nothing about the provider (abort, unconfigured). */
  neutral(ticket: Ticket): void {
    if (ticket === 'probe') this.probeInFlight = false;
  }

  private open(): void {
    this.openedAt = Date.now();
    this.failures = 0;
    if (this.state !== 'open') {
      // Counts and durations only: no request, user or content.
      this.logger.warn(`AI gateway circuit opened; failing fast for ${String(this.cooldownMs)} ms`);
    }
    this.transition('open');
  }

  private transition(state: AiCircuitState): void {
    this.state = state;
    this.onState(state);
  }
}

/** Rejection for the attempt's own abort; translated before it leaves `attempt`. */
class AttemptAborted extends Error {}

export class ResilientAiGateway implements AiGatewayPort {
  readonly breaker: AiCircuitBreaker;

  constructor(
    private readonly inner: AiGatewayAdapter,
    private readonly options: AiResilienceOptions,
    private readonly metrics?: AiGatewayMetrics,
    private readonly random: () => number = Math.random,
  ) {
    this.breaker = new AiCircuitBreaker(
      options.breakerFailureThreshold,
      options.breakerCooldownMs,
      (state) => {
        this.metrics?.setCircuit(state);
      },
    );
  }

  describe(): AiModelDescription {
    return this.inner.describe();
  }

  generate(request: AiGenerationRequest, signal?: AbortSignal): AsyncGenerator<AiDelta> {
    return this.run<AiDelta, AiDelta>(
      {
        open: (attemptSignal) => this.inner.generate(request, attemptSignal),
        reader: () => ({ read: (delta) => [checkedDelta(delta)], end: () => [] }),
        retries: true,
        firstTokenTimeout: true,
      },
      signal,
    );
  }

  async *runAgentStep(
    request: AiAgentRequest,
    signal?: AbortSignal,
    onUsage?: AiUsageSink,
  ): AsyncGenerator<AiAgentEvent> {
    if (request.tools.length > 0) {
      if (this.options.toolCalls !== true) throw notAvailable('Tool calls are not enabled (ADR-064 D2)');
      assertToolSpecs(request);
    }
    const { inner } = this;
    yield* this.run<AiAgentEvent, AiAgentEvent>(
      {
        open: (attemptSignal, report) => {
          if (inner.runAgentStep === undefined) throw notAvailable('The adapter does not support agent steps');
          return inner.runAgentStep(request, attemptSignal, report);
        },
        reader: () => {
          const step = new AgentStepReader(request);
          return {
            read: (event) => step.read(event),
            end: () => {
              // An abort that lands with the last event still asks for no tool.
              if (isAborted(signal)) throw abortReason(signal);
              return step.end();
            },
          };
        },
        // Once a tool that prepares something has run in this turn, a failed
        // step is final: nothing after it is asked for a second time.
        retries: !request.turns.some((turn) => turn.role === 'tool' && turn.effect !== 'read'),
        firstTokenTimeout: true,
      },
      signal,
      onUsage,
    );
  }

  async generateStructured<T>(
    request: AiStructuredRequest<T>,
    signal?: AbortSignal,
    onUsage?: AiUsageSink,
  ): Promise<AiStructuredResult<T>> {
    const { inner } = this;
    const results = this.run<AiStructuredResult<unknown>, AiStructuredResult<T>>(
      {
        open: (attemptSignal, report) => {
          if (inner.generateStructured === undefined) {
            throw notAvailable('The adapter does not support structured output');
          }
          return once(inner.generateStructured(request, attemptSignal, report));
        },
        reader: () => ({ read: (result) => [parseStructured(request, result)], end: () => [] }),
        retries: true,
        firstTokenTimeout: false,
      },
      signal,
      onUsage,
    );
    let answer: AiStructuredResult<T> | undefined;
    for await (const result of results) answer = result;
    if (answer === undefined) throw new AiGatewayError('invalid_response', { detail: 'The adapter returned nothing' });
    return answer;
  }

  private async *run<Raw, Out>(
    call: GatewayCall<Raw, Out>,
    signal: AbortSignal | undefined,
    onUsage?: AiUsageSink,
  ): AsyncGenerator<Out> {
    if (isAborted(signal)) throw abortReason(signal);

    let ticket: Ticket;
    try {
      ticket = this.breaker.admit();
    } catch (error) {
      this.observe('circuit_open');
      throw error;
    }

    const deadlineAt = Date.now() + this.options.deadlineMs;
    const progress: Progress = { emitted: false, completed: false };
    /** The last count of each attempt that reported one. */
    const usage: AiUsage[] = [];
    let settled = false;

    try {
      for (let attempt = 1; ; attempt += 1) {
        try {
          yield* this.attempt(call, signal, deadlineAt, progress, (count) => (usage[attempt - 1] = count));
          settled = true;
          this.breaker.success(ticket);
          this.observe('success');
          return;
        } catch (cause) {
          if (isAborted(signal)) {
            settled = true;
            this.breaker.neutral(ticket);
            this.observe('aborted');
            throw cause;
          }

          const error = classify(cause);
          const final = progress.emitted || !call.retries;
          const delay = this.retryDelay(error, attempt, final, deadlineAt);
          if (delay !== null) {
            this.metrics?.observeRetry(error.kind);
            const slept = await sleep(delay, signal);
            if (!slept) {
              settled = true;
              this.breaker.neutral(ticket);
              this.observe('aborted');
              throw abortReason(signal);
            }
            continue;
          }

          settled = true;
          if (error.kind === 'unconfigured' || error instanceof UnusableModelOutput) this.breaker.neutral(ticket);
          else this.breaker.failure(ticket);
          this.observe(error.kind);
          throw error;
        }
      }
    } finally {
      // The caller stopped pulling (`return()` at a `yield`): a client that
      // went away. Neither a success nor a provider failure, unless the
      // adapter had already finished (a caller that stops at `stop`).
      if (!settled && progress.completed) {
        this.breaker.success(ticket);
        this.observe('success');
      } else if (!settled) {
        this.breaker.neutral(ticket);
        this.observe('aborted');
      }
      const total = sumOf(usage);
      if (total !== null) onUsage?.(total);
    }
  }

  /**
   * The backoff before the next attempt, or `null` when there is none: not
   * retryable, `final` (output emitted, or a call that is never retried),
   * retries spent, or no time left.
   */
  private retryDelay(
    error: AiGatewayError,
    attempt: number,
    final: boolean,
    deadlineAt: number,
  ): number | null {
    if (final || !error.retryable || attempt > this.options.maxRetries) return null;

    const ceiling = Math.min(
      this.options.retryMaxDelayMs,
      this.options.retryBaseDelayMs * 2 ** (attempt - 1),
    );
    // Full jitter: spreads the retries of many callers that failed together.
    const jittered = Math.floor(this.random() * ceiling);
    const delay = Math.max(jittered, error.retryAfterMs ?? 0);

    return Date.now() + delay < deadlineAt ? delay : null;
  }

  /** One call to the inner adapter, under its own abort signal and timers. */
  private async *attempt<Raw, Out>(
    call: GatewayCall<Raw, Out>,
    signal: AbortSignal | undefined,
    deadlineAt: number,
    progress: Progress,
    onUsage: AiUsageSink,
  ): AsyncGenerator<Out> {
    const controller = new AbortController();
    let timedOut: 'deadline' | 'first_token' | null = null;

    const onOuterAbort = (): void => {
      controller.abort(signal?.reason);
    };
    signal?.addEventListener('abort', onOuterAbort, { once: true });

    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener(
        'abort',
        () => {
          reject(new AttemptAborted('attempt aborted'));
        },
        { once: true },
      );
    });
    aborted.catch(() => undefined);

    const remaining = Math.max(0, deadlineAt - Date.now());
    const deadlineTimer = setTimeout(() => {
      timedOut = 'deadline';
      controller.abort();
    }, remaining);
    let firstTokenTimer: ReturnType<typeof setTimeout> | undefined =
      call.firstTokenTimeout && this.options.firstTokenTimeoutMs < remaining
        ? setTimeout(() => {
            timedOut = 'first_token';
            controller.abort();
          }, this.options.firstTokenTimeoutMs)
        : undefined;

    let iterator: AsyncIterator<Raw> | undefined;
    let finished = false;

    try {
      const reader = call.reader();
      iterator = call.open(controller.signal, onUsage)[Symbol.asyncIterator]();
      for (;;) {
        const next = iterator.next();
        // The losing side of the race must not become an unhandled rejection.
        next.catch(() => undefined);
        const step = await Promise.race([next, aborted]);
        const ready = step.done === true ? reader.end() : reader.read(step.value);
        if (firstTokenTimer !== undefined) {
          clearTimeout(firstTokenTimer);
          firstTokenTimer = undefined;
        }
        if (step.done === true) {
          finished = true;
          progress.completed = true;
        }
        for (const event of ready) {
          progress.emitted = true;
          yield event;
        }
        if (finished) return;
      }
    } catch (cause) {
      if (isAborted(signal)) throw abortReason(signal);
      if (timedOut === 'first_token') {
        throw new AiGatewayError('timeout', {
          detail: 'No first token before AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS',
        });
      }
      if (timedOut === 'deadline') {
        throw new AiGatewayError('timeout', {
          retryable: false,
          detail: 'Generation exceeded AI_GATEWAY_DEADLINE_MS',
        });
      }
      throw cause;
    } finally {
      clearTimeout(deadlineTimer);
      if (firstTokenTimer !== undefined) clearTimeout(firstTokenTimer);
      signal?.removeEventListener('abort', onOuterAbort);
      if (!finished) {
        // Tell the adapter to stop (its HTTP request is in flight), and
        // release its iterator without waiting on it.
        controller.abort();
        void Promise.resolve(iterator?.return?.()).catch(() => undefined);
      }
    }
  }

  private observe(outcome: AiGatewayOutcome): void {
    this.metrics?.observeOutcome(outcome);
  }
}

/**
 * A typed gateway error as-is; anything else (an adapter bug, an untyped
 * SDK error) as a non-retryable `unavailable`, whose message is a fixed
 * sentence — the original may carry provider text and is not passed on.
 */
function classify(cause: unknown): AiGatewayError {
  if (cause instanceof AiGatewayError) return cause;
  return new AiGatewayError('unavailable', {
    retryable: false,
    detail: 'The adapter raised an untyped error',
  });
}

/** Refused by configuration, so neither retried nor counted by the breaker. */
function notAvailable(detail: string): AiGatewayError {
  return new AiGatewayError('unconfigured', { detail });
}

function checkedDelta(delta: AiDelta): AiDelta {
  if (typeof (delta as { text?: unknown } | undefined)?.text !== 'string') {
    throw new AiGatewayError('invalid_response', { detail: 'The adapter yielded a delta without text' });
  }
  return delta;
}

/** One promise as a stream of one, so a structured answer shares the streaming path. */
async function* once<T>(value: Promise<T>): AsyncGenerator<T> {
  yield await value;
}

/** The total of the attempts that reported a usable count, or `null` when none did. */
function sumOf(attempts: readonly (AiUsage | undefined)[]): AiUsage | null {
  const counted = attempts.filter(
    (usage): usage is AiUsage =>
      usage !== undefined && [usage.inputTokens, usage.outputTokens].every((n) => Number.isSafeInteger(n) && n >= 0),
  );
  if (counted.length === 0) return null;
  return {
    inputTokens: counted.reduce((sum, usage) => sum + usage.inputTokens, 0),
    outputTokens: counted.reduce((sum, usage) => sum + usage.outputTokens, 0),
  };
}

/** A function, not an inline check: TypeScript would keep an earlier narrowing across awaits. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function abortReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new Error('The generation was aborted');
}

/** Resolves `true` after `ms`, or `false` as soon as `signal` aborts. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    if (isAborted(signal)) {
      resolve(false);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
