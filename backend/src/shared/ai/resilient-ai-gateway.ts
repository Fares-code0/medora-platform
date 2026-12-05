import { Logger } from '@nestjs/common';

import type { AiCircuitState, AiGatewayMetrics, AiGatewayOutcome } from '../metrics';

import { AiGatewayError } from './ai-gateway.errors';
import type {
  AiDelta,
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
}

/** DI token for the adapter the decorator wraps. Kernel-internal. */
export const AI_GATEWAY_INNER = Symbol('AI_GATEWAY_INNER');

type Ticket = 'normal' | 'probe';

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
    private readonly inner: AiGatewayPort,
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

  async *generate(request: AiGenerationRequest, signal?: AbortSignal): AsyncGenerator<AiDelta> {
    if (isAborted(signal)) throw abortReason(signal);

    let ticket: Ticket;
    try {
      ticket = this.breaker.admit();
    } catch (error) {
      this.observe('circuit_open');
      throw error;
    }

    const deadlineAt = Date.now() + this.options.deadlineMs;
    const progress = { emitted: false };
    let settled = false;

    try {
      for (let attempt = 1; ; attempt += 1) {
        try {
          yield* this.attempt(request, signal, deadlineAt, progress);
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
          const delay = this.retryDelay(error, attempt, progress.emitted, deadlineAt);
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
          if (error.kind === 'unconfigured') this.breaker.neutral(ticket);
          else this.breaker.failure(ticket);
          this.observe(error.kind);
          throw error;
        }
      }
    } finally {
      // The caller stopped pulling (`return()` at a `yield`): a client that
      // went away. Neither a success nor a provider failure.
      if (!settled) {
        this.breaker.neutral(ticket);
        this.observe('aborted');
      }
    }
  }

  /**
   * The backoff before the next attempt, or `null` when there is none: not
   * retryable, output already emitted, retries spent, or no time left.
   */
  private retryDelay(
    error: AiGatewayError,
    attempt: number,
    emitted: boolean,
    deadlineAt: number,
  ): number | null {
    if (emitted || !error.retryable || attempt > this.options.maxRetries) return null;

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
  private async *attempt(
    request: AiGenerationRequest,
    signal: AbortSignal | undefined,
    deadlineAt: number,
    progress: { emitted: boolean },
  ): AsyncGenerator<AiDelta> {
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
      this.options.firstTokenTimeoutMs < remaining
        ? setTimeout(() => {
            timedOut = 'first_token';
            controller.abort();
          }, this.options.firstTokenTimeoutMs)
        : undefined;

    const iterator = this.inner.generate(request, controller.signal)[Symbol.asyncIterator]();
    let finished = false;

    try {
      for (;;) {
        const next = iterator.next();
        // The losing side of the race must not become an unhandled rejection.
        next.catch(() => undefined);
        const step = await Promise.race([next, aborted]);
        if (step.done === true) {
          finished = true;
          return;
        }
        if (typeof (step.value as { text?: unknown } | undefined)?.text !== 'string') {
          throw new AiGatewayError('invalid_response', {
            detail: 'The adapter yielded a delta without text',
          });
        }
        if (firstTokenTimer !== undefined) {
          clearTimeout(firstTokenTimer);
          firstTokenTimer = undefined;
        }
        progress.emitted = true;
        yield step.value;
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
        void Promise.resolve(iterator.return?.()).catch(() => undefined);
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
