/**
 * One run, from first attempt to dead letter (RM M30.1).
 *
 * The retry policy has two enforcers — this loop for the in-process
 * driver, and the broker for the BullMQ one — and both read the same
 * `RetryPolicy` off the same definition. What is *not* duplicated is
 * what happens around an attempt: the timeout, the metrics, the
 * PHI-safe logging and the dead letter all live here, and the BullMQ
 * driver calls `attempt()` and `deadLetter()` rather than reimplementing
 * them.
 *
 * ## A handler never sees a rejection it did not cause
 *
 * `attempt()` races the handler against its timeout and normalises
 * whatever comes back into an `Error` with a message. Nothing else in
 * the kernel touches a thrown value, so a job that rejects with a string
 * — or with a Prisma error whose `message` names a column and a value —
 * is turned into a bounded message at exactly one place.
 *
 * ## Nothing here logs an outcome's shape it has not been promised
 *
 * `JobOutcome` is scalars by contract, so the log line spreads it
 * directly. A handler that returned a row would be a type error at the
 * handler, which is the point of typing the return.
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { maskLoggedText } from '../../common/logging/redaction';

import { runOutsideRequestScope } from '../authz/request-scope';
import { runAsSystemUntil } from '../database';

import { describeFailure } from './dead-letter-redaction';
import { DeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import { backoffDelayMs } from './retry-policy';
import type { DeadLetter, JobOutcome, JobTrigger, RunnableJob } from './job.types';

/**
 * The two pieces of the outside world a run touches, injected so a test
 * controls both.
 *
 * Not DI providers: a spec that had to override two global tokens to
 * make a backoff finish instantly would be testing Nest. The driver
 * passes the real pair, tests pass an instant `sleep`.
 */
export interface RunHooks {
  readonly sleep: (ms: number) => Promise<void>;
  readonly clock: () => Date;
}

export const REAL_HOOKS: RunHooks = {
  sleep: (ms) =>
    new Promise((resolve) => {
      // `unref` so a pending backoff never holds the process open during
      // a shutdown — the run is abandoned, which is correct: the next
      // tick re-selects whatever it left.
      setTimeout(resolve, ms).unref();
    }),
  clock: () => new Date(),
};

/**
 * A run exceeded its timeout. A class of its own so the durable dead letter
 * can say so (`JobTimeoutError job_timeout`) without keeping message text.
 */
export class JobTimeoutError extends Error {
  readonly code = 'job_timeout';

  constructor(job: string, timeoutMs: number) {
    super(`Job \`${job}\` exceeded its ${String(timeoutMs)} ms timeout.`);
    this.name = 'JobTimeoutError';
  }
}

/**
 * A scheduled run lost its slot lease (#138): no renewal succeeded for a whole
 * TTL, so another replica may start the next slot. The run ends, as at a timeout.
 */
export class JobLeaseLostError extends Error {
  readonly code = 'job_lease_lost';

  constructor(job: string) {
    super(`Job \`${job}\` lost its slot lease.`);
    this.name = 'JobLeaseLostError';
  }
}

interface AttemptContext {
  readonly attempt: number;
  readonly trigger: JobTrigger;
  readonly correlationId: string;
  readonly now: Date;
  readonly leaseLost?: AbortSignal | undefined;
}

export interface RunReport {
  readonly job: string;
  readonly attempts: number;
  readonly outcome: JobOutcome | null;
  readonly deadLetter: DeadLetter | null;
}

@Injectable()
export class JobRunner {
  private readonly logger = new Logger('JobRunner');

  constructor(
    private readonly metrics: JobMetricsService,
    private readonly deadLetters: DeadLetterStore,
  ) {}

  /**
   * One attempt, with its timeout, its metrics and its log line.
   *
   * Throws on failure — the caller decides whether that is a retry or a
   * dead letter, because that decision differs between the in-process
   * loop and the broker.
   *
   * Runs outside any request store (audit F5): this is the BullMQ worker's
   * entry point, and the in-process loop's per-attempt step.
   */
  attempt(job: RunnableJob, context: AttemptContext): Promise<JobOutcome> {
    return runOutsideRequestScope(() => this.attemptOnce(job, context));
  }

  private async attemptOnce(job: RunnableJob, context: AttemptContext): Promise<JobOutcome> {
    const startedAt = Date.now();
    this.metrics.started(job.name, context.now);

    try {
      const outcome = await this.withTimeout(
        job,
        {
          now: context.now,
          attempt: context.attempt,
          trigger: context.trigger,
          correlationId: context.correlationId,
        },
        context.leaseLost,
      );
      const durationMs = Date.now() - startedAt;

      this.metrics.succeeded(job.name, durationMs, outcome);
      this.logger.log(
        {
          job: job.name,
          attempt: context.attempt,
          trigger: context.trigger,
          durationMs,
          correlationId: context.correlationId,
          outcome,
        },
        'Job attempt succeeded',
      );

      return outcome;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const message = messageOf(error);

      this.metrics.attemptFailed(job.name, durationMs, message);
      this.logger.error(
        {
          job: job.name,
          attempt: context.attempt,
          trigger: context.trigger,
          durationMs,
          correlationId: context.correlationId,
          err: message,
        },
        'Job attempt failed',
      );

      throw error instanceof Error ? error : new Error(message);
    }
  }

  /**
   * Files the failure and counts it. The run is over.
   *
   * Never rejects: the dead letter is now a database write, and a write
   * that failed must not turn a failed sweep into an unhandled rejection
   * in a timer or a broker callback. A failed write is logged with the
   * error's class only (a driver message can quote a value), counted in
   * `deadLetterWriteFailures`, and reported as `null`. There is no
   * in-memory fallback: the entry would be invisible to every other
   * replica and lost on restart, which is the behaviour this replaced —
   * the failure counters and the log line are the record of last resort,
   * and under the BullMQ driver the broker's own failed set still holds it.
   */
  async deadLetter(input: {
    job: string;
    attempts: number;
    error: unknown;
    correlationId: string;
    trigger: JobTrigger;
    failedAt: Date;
  }): Promise<DeadLetter | null> {
    this.metrics.deadLettered(input.job);

    try {
      const entry = await this.deadLetters.record({
        job: input.job,
        failedAt: input.failedAt,
        attempts: input.attempts,
        error: input.error,
        correlationId: input.correlationId,
        trigger: input.trigger,
      });

      this.logger.error(
        {
          job: input.job,
          attempts: input.attempts,
          correlationId: input.correlationId,
          deadLetterId: entry.id,
        },
        'Job exhausted its retry policy and was dead-lettered',
      );

      return entry;
    } catch (error) {
      this.metrics.deadLetterWriteFailed(input.job);
      this.logger.error(
        {
          job: input.job,
          attempts: input.attempts,
          correlationId: input.correlationId,
          writeError: error instanceof Error ? error.name : 'UnknownError',
        },
        'Job exhausted its retry policy but its dead letter could not be stored',
      );

      return null;
    }
  }

  /**
   * The whole run: attempts, backoff between them, dead letter at the
   * end. This is the in-process driver's loop.
   *
   * It resolves rather than throwing even when the job dies — a driver
   * that propagated would turn a failed sweep into an unhandled
   * rejection in a timer callback, which takes the process down.
   *
   * `leaseLost` ends the run early: the attempt in hand fails with
   * `JobLeaseLostError`, its database access ends, and there is no retry.
   */
  runToCompletion(
    job: RunnableJob,
    trigger: JobTrigger,
    hooks: RunHooks = REAL_HOOKS,
    correlationId: string = randomUUID(),
    leaseLost?: AbortSignal,
  ): Promise<RunReport> {
    // A job is independent of whatever started it — a manual run or replay
    // is enqueued from an HTTP request — so it must not inherit that
    // request's AsyncLocalStorage store (audit F5, #24). Entered here, for
    // both drivers; every attempt and backoff below runs outside it too.
    return runOutsideRequestScope(() =>
      this.attempts(job, trigger, hooks, correlationId, leaseLost),
    );
  }

  private async attempts(
    job: RunnableJob,
    trigger: JobTrigger,
    hooks: RunHooks,
    correlationId: string,
    leaseLost?: AbortSignal,
  ): Promise<RunReport> {
    let lastError: unknown = null;
    let made = 0;

    for (let attempt = 1; attempt <= job.retry.attempts; attempt += 1) {
      const delay = backoffDelayMs(job.retry, attempt);

      if (delay > 0) await hooks.sleep(delay);

      // Lost while waiting to retry: no attempt was started, so none is counted.
      if (made > 0 && leaseLost?.aborted === true) {
        lastError = new JobLeaseLostError(job.name);
        break;
      }
      made = attempt;

      try {
        const outcome = await this.attempt(job, {
          attempt,
          trigger,
          correlationId,
          now: hooks.clock(),
          leaseLost,
        });

        return { job: job.name, attempts: attempt, outcome, deadLetter: null };
      } catch (error) {
        lastError = error;
        if (leaseLost?.aborted === true) break;
      }
    }

    const deadLetter = await this.deadLetter({
      job: job.name,
      attempts: made,
      error: lastError,
      correlationId,
      trigger,
      failedAt: hooks.clock(),
    });

    return { job: job.name, attempts: made, outcome: null, deadLetter };
  }

  /**
   * Races the handler against its timeout.
   *
   * The timer is cleared in `finally` rather than left to `unref`,
   * because a job on a one-minute schedule would otherwise accumulate a
   * pending timer per run for the length of its own timeout.
   */
  private async withTimeout(
    job: RunnableJob,
    context: { now: Date; attempt: number; trigger: JobTrigger; correlationId: string },
    leaseLost?: AbortSignal,
  ): Promise<JobOutcome> {
    // Lost before the first attempt: the handler is not started.
    if (leaseLost?.aborted === true) throw new JobLeaseLostError(job.name);

    let timer: NodeJS.Timeout | undefined;
    let onLeaseLost: (() => void) | undefined;
    // F-14: the race below abandons a handler at its timeout but cannot stop
    // it. Aborting ends its database access as well: every further statement
    // under its `system` context is refused before it reaches the database
    // (an open transaction rolls back), and the handler may watch `signal`.
    const abort = new AbortController();

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new JobTimeoutError(job.name, job.timeoutMs));
      }, job.timeoutMs);
      onLeaseLost = () => {
        abort.abort();
        reject(new JobLeaseLostError(job.name));
      };
      leaseLost?.addEventListener('abort', onLeaseLost, { once: true });
    });

    try {
      // §2.15: a job is not a request and carries no caller's tenant. It runs
      // under an explicit `system` RLS scope (every current job is platform
      // maintenance: retention, sweeps, reminders across hospitals). A job
      // that acts for one hospital should run its units under that
      // hospital's scope with `runWithTenantContext`.
      return await Promise.race([
        runAsSystemUntil(abort.signal, () => job.handler({ ...context, signal: abort.signal })),
        timeout,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onLeaseLost !== undefined) leaseLost?.removeEventListener('abort', onLeaseLost);
    }
  }
}

/**
 * A bounded message from an unknown throw.
 *
 * Capped, because a Prisma error's message can run to several hundred
 * characters of query text — which is both unreadable on an operations
 * screen and the one place a column value could reach a log line.
 */
const MAX_ERROR_CHARS = 300;

export function messageOf(error: unknown): string {
  // Classified and redacted FIRST, then capped: a cut can never leave the
  // head of a secret, and a database error's row text is never read
  // (`describeFailure`, ADR-051). This text feeds the log and the metrics
  // `lastError`; the dead letter stores only `classifyFailure`'s
  // classification of the raw error, never this text.
  // #55: and then masked as logged text is (`PT%2D…` handles, which the
  // dead-letter rules do not read), so the admin jobs API sees no handle.
  const trimmed = maskLoggedText(describeFailure(error));

  return trimmed.length > MAX_ERROR_CHARS ? `${trimmed.slice(0, MAX_ERROR_CHARS)}…` : trimmed;
}
