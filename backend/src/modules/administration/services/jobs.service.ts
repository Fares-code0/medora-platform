/**
 * The jobs screen and its two actions (RM M30.1).
 *
 * A projection over the kernel — the registry, the metrics and the
 * dead-letter list — plus the audit rows the two mutations owe. It holds
 * no state of its own, which is what keeps "what is registered" a single
 * answer rather than two that can disagree.
 */

import { randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { ConfigService } from '../../../config';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import {
  classifySchedulerOwnership,
  DeadLetterStore,
  describeSchedule,
  isRunnable,
  JOB_QUEUE,
  JobMetricsService,
  JobRegistry,
  nextRunAfter,
  type DeadLetter,
  type JobDefinition,
  type JobMetrics,
  type JobQueuePort,
  type QueueHealth,
} from '../../../shared/jobs';
import type {
  DeadLetterView,
  JobMetricsView,
  JobTriggerView,
  JobsView,
  JobView,
  QueueHealthView,
} from '../dto/jobs.dto';

@Injectable()
export class JobsService {
  private readonly logger = new Logger('JobsService');

  constructor(
    private readonly registry: JobRegistry,
    private readonly metrics: JobMetricsService,
    private readonly deadLetters: DeadLetterStore,
    private readonly config: ConfigService,
    @Inject(JOB_QUEUE) private readonly queue: JobQueuePort,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
  ) {}

  async overview(now: Date = new Date()): Promise<JobsView> {
    const queue = await this.queueHealth();

    return {
      driver: this.queue.driver,
      enabled: this.config.jobsEnabled,
      // True while the **counters** (`jobs[].metrics`) come from this
      // process alone. The dead letters no longer do: they are rows in
      // PostgreSQL that every replica reads (ADR-051), which
      // `deadLettersDurable` says. Both fields are sent so a client written
      // against the old meaning still gets a truthful `processLocal`.
      processLocal: true,
      deadLettersDurable: true,
      scheduler: classifySchedulerOwnership({
        driver: this.queue.driver,
        enabled: this.config.jobsEnabled,
        inlineSingleInstance: this.config.jobsInlineSingleInstance,
      }),
      queue,
      jobs: this.registry.all().map((job) => this.toView(job, now)),
    };
  }

  /**
   * The port promises never to reject; this is the belt to those braces,
   * so a driver bug still leaves the rest of the view standing.
   */
  private async queueHealth(): Promise<QueueHealthView> {
    try {
      return toQueueHealthView(await this.queue.health());
    } catch (error) {
      this.logger.warn(
        { err: error instanceof Error ? error.name : 'UnknownError' },
        'The queue health probe failed; reporting the broker as unavailable',
      );

      return {
        driver: this.queue.driver,
        status: this.queue.driver === 'inline' ? 'not_applicable' : 'unavailable',
        reasons: this.queue.driver === 'inline' ? [] : ['broker_unreachable'],
        broker: this.queue.driver === 'inline' ? null : { reachable: false, latencyMs: null },
        counts: null,
        workers: null,
        oldestWaitingAgeMs: null,
        checkedAt: new Date().toISOString(),
      };
    }
  }

  async deadLetterList(job?: string, includeReplayed = false): Promise<readonly DeadLetterView[]> {
    return (await this.deadLetters.list(job, includeReplayed)).map(toDeadLetterView);
  }

  /**
   * Runs a registered job now, outside its schedule.
   *
   * Answers as soon as the driver has accepted it. Waiting for the
   * handler would put a retention sweep's ten-minute timeout on an HTTP
   * request, and the contract's own rule is that no synchronous endpoint
   * may exceed thirty seconds (API §0).
   */
  async trigger(user: AuthenticatedUser, name: string): Promise<JobTriggerView> {
    const job = this.registry.find(name);

    if (job === null) throw AppException.notFound('No such background job');

    if (!isRunnable(job)) {
      // 409 rather than 404: the job is registered and visible on this
      // very screen, so "not found" would be false, and 422 would blame
      // the caller for asking about something the platform advertises.
      throw new AppException(409, {
        message: 'This job is registered but blocked, so it cannot be run.',
        code: 'job_blocked',
        detail: job.blocked.reason,
      });
    }

    await this.audit.record({
      action: 'job.trigger',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'job',
      entityId: name,
    });

    await this.queue.enqueue(name, 'manual');

    return { job: name, accepted: true };
  }

  /**
   * Re-runs a dead letter.
   *
   * The entry is **claimed** with one conditional write
   * (`replayed_at IS NULL`), so of N concurrent replays exactly one wins
   * and the others answer 404 — what an unknown or already-replayed id has
   * always answered. The row stays, stamped with who replayed it, when and
   * under which correlation id.
   *
   * Order: the runnable check (409, claims nothing) → the claim → the audit
   * row → the enqueue. The audit row follows the claim so that the losers
   * of a race, which replay nothing, leave no `job.replay` row claiming
   * they did. If the audit write or the enqueue fails after the claim, the
   * claim is **released** (compensating update, matched on this request's
   * correlation id) and the error propagates, so the operator can retry; a
   * claim that stayed would make the failure unreplayable and silent. If
   * the release itself fails the entry stays marked replayed — the
   * conservative side: a job is never run twice by a retry — and the
   * failure is logged and counted (`replayReleaseFailures`); the manual
   * reset is in ADR-051.
   */
  async replay(
    user: AuthenticatedUser,
    id: string,
    correlationId: string = randomUUID(),
  ): Promise<JobTriggerView> {
    const entry = await this.deadLetters.find(id);

    if (entry === null || entry.replayedAt !== null) {
      throw AppException.notFound('No such dead letter');
    }

    if (this.registry.findRunnable(entry.job) === null) {
      throw new AppException(409, {
        message: 'The job this failure belongs to is no longer runnable.',
        code: 'job_blocked',
      });
    }

    const claim = { userId: user.id, correlationId };
    const claimed = await this.deadLetters.claimReplay(id, claim);

    if (claimed === null) throw AppException.notFound('No such dead letter');

    try {
      await this.audit.record({
        action: 'job.replay',
        actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
        entityType: 'job',
        entityId: claimed.job,
        metadata: { deadLetterId: id, originalTrigger: claimed.trigger },
      });

      await this.queue.enqueue(claimed.job, 'replay');
    } catch (error) {
      await this.deadLetters.releaseReplay(id, claim).catch((releaseError: unknown) => {
        // Never silent: the entry now reads "replayed" though nothing ran.
        // Class and correlation id only — no message, which could quote a row.
        this.metrics.replayReleaseFailed(claimed.job);
        this.logger.error(
          {
            deadLetterId: id,
            job: claimed.job,
            correlationId,
            releaseError: releaseError instanceof Error ? releaseError.name : 'UnknownError',
          },
          'A dead-letter replay failed and its claim could not be released; reset it manually (ADR-051)',
        );
      });

      throw error;
    }

    return { job: claimed.job, accepted: true };
  }

  private toView(job: JobDefinition, now: Date): JobView {
    const metrics = this.metrics.snapshot(job.name);

    if (!isRunnable(job)) {
      return {
        name: job.name,
        summary: job.summary,
        schedule: describeSchedule(job.schedule),
        state: 'blocked',
        blocked: job.blocked,
        // Null, not a date. A blocked job has a declared cadence and no
        // next run, and printing one would be a promise nothing keeps.
        nextRunAt: null,
        retry: null,
        metrics: toMetricsView(metrics),
      };
    }

    return {
      name: job.name,
      summary: job.summary,
      schedule: describeSchedule(job.schedule),
      state: 'runnable',
      // The instant the schedule names, whether or not this instance is
      // the one that will fire it — `enabled` on the envelope is what
      // says that, and conflating the two would leave an operator on a
      // request-serving replica thinking the sweep is never due.
      nextRunAt: nextRunAfter(job.schedule, now).toISOString(),
      retry: { attempts: job.retry.attempts, backoff: job.retry.backoff },
      metrics: toMetricsView(metrics),
    };
  }
}

function toMetricsView(metrics: JobMetrics): JobMetricsView {
  return {
    started: metrics.started,
    succeeded: metrics.succeeded,
    failedAttempts: metrics.failedAttempts,
    deadLettered: metrics.deadLettered,
    deadLetterWriteFailures: metrics.deadLetterWriteFailures,
    replayReleaseFailures: metrics.replayReleaseFailures,
    lastRunAt: metrics.lastRunAt?.toISOString() ?? null,
    lastDurationMs: metrics.lastDurationMs,
    lastOutcome: metrics.lastOutcome,
    lastError: metrics.lastError,
  };
}

function toQueueHealthView(health: QueueHealth): QueueHealthView {
  return {
    driver: health.driver,
    status: health.status,
    reasons: [...health.reasons],
    broker:
      health.brokerReachable === null
        ? null
        : { reachable: health.brokerReachable, latencyMs: health.brokerLatencyMs },
    counts: health.counts === null ? null : { ...health.counts },
    workers: health.workers,
    oldestWaitingAgeMs: health.oldestWaitingAgeMs,
    checkedAt: health.checkedAt.toISOString(),
  };
}

function toDeadLetterView(entry: DeadLetter): DeadLetterView {
  return {
    id: entry.id,
    job: entry.job,
    failedAt: entry.failedAt.toISOString(),
    attempts: entry.attempts,
    error: entry.error,
    correlationId: entry.correlationId,
    trigger: entry.trigger,
    replayedAt: entry.replayedAt?.toISOString() ?? null,
    replayedBy: entry.replayedBy,
    replayCorrelationId: entry.replayCorrelationId,
  };
}
