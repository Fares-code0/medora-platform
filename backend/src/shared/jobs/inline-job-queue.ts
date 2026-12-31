/**
 * The in-process driver (RM M30.1).
 *
 * One node runs the schedules on its own timers. It is the default, and
 * it is the honest default for the deployments this platform actually
 * has today: a single API container, where a broker would add an
 * operational dependency and buy nothing the timers do not already give.
 *
 * ## What it deliberately does not claim
 *
 * Its timers do **not** coordinate across replicas: without the slot lease
 * below, two instances with `JOBS_ENABLED=true` and this driver run every
 * sweep twice. (With the lease, which the kernel binds, each slot runs on
 * one of them; see "Scheduled runs claim their slot first".) That is
 * survivable — every job M30.2 registers is idempotent by construction,
 * and the two drains claim their rows with `FOR UPDATE SKIP LOCKED` so a
 * double run is wasted work rather than duplicate output — but it is
 * waste, and it is the reason `BullmqJobQueue` exists. The choice is one
 * environment variable, and `GET /administration/jobs` names which
 * driver is bound so nobody has to guess.
 *
 * ## The grid is shared even though the timers are not
 *
 * Firing instants come from `nextRunAfter`, which anchors at the epoch.
 * So two instances of *this* driver at least agree on **when** a
 * fifteen-minute sweep runs, rather than drifting apart by however long
 * apart they were started — which turns "twice at the same moment,
 * second one finds nothing to claim" into the common case instead of
 * "twice, half a window apart, both find work".
 *
 * ## Scheduled runs claim their slot first (#138, ADR-052)
 *
 * Agreeing on *when* is not enough to run once. When the kernel binds a
 * `ScheduleLeaseStore` (it always does for this driver in the application),
 * every timer fire first claims its slot (the grid instant it was armed for)
 * in `job_schedule_leases`, and only the replica whose claim succeeded runs
 * the job; the others log at debug and do nothing. The rules (one winner per
 * slot, no overlap with a live lease, no late catch-up, expiry as the crash
 * detector) are in `schedule-lease.ts`. While a run lasts its lease is
 * renewed; when it ends the lease is marked finished. A renewal, and the check
 * before a retry, also takes back a lease that expired during an outage. A run
 * is ended only when another replica has claimed a newer slot meanwhile. A claim
 * that throws (database unreachable) runs nothing. Manual runs and replays take
 * no lease.
 *
 * Without a store (unit tests) the behaviour is the one described above:
 * every instance runs every tick.
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { runOutsideRequestScope } from '../authz/request-scope';

import { JobRegistry } from './job-registry.service';
import { JobRunner, REAL_HOOKS, type RunHooks } from './job-runner.service';
import { describeSchedule, nextRunAfter } from './job-schedule';
import type { JobQueuePort, JobTrigger, RunnableJob } from './job.types';
import { classifyQueueHealth, type QueueHealth } from './queue-health';
import {
  SCHEDULE_LEASE_RENEW_MS,
  SCHEDULE_LEASE_TTL_MS,
  scheduleLeaseInstanceId,
  type ScheduleLeaseOptions,
  type ScheduleLeaseStore,
} from './schedule-lease';

interface ResolvedLease {
  readonly store: ScheduleLeaseStore;
  readonly instanceId: string;
  readonly ttlMs: number;
  readonly renewEveryMs: number;
}

@Injectable()
export class InlineJobQueue implements JobQueuePort {
  readonly driver = 'inline' as const;

  private readonly logger = new Logger('InlineJobQueue');
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** In-flight runs, by job name — the overlap guard and the drain set. */
  private readonly running = new Map<string, Promise<void>>();
  private started = false;
  private readonly lease: ResolvedLease | null;

  constructor(
    private readonly registry: JobRegistry,
    private readonly runner: JobRunner,
    private readonly hooks: RunHooks = REAL_HOOKS,
    lease: ScheduleLeaseOptions | null = null,
  ) {
    this.lease =
      lease === null
        ? null
        : {
            store: lease.store,
            instanceId: lease.instanceId ?? scheduleLeaseInstanceId(),
            ttlMs: lease.ttlMs ?? SCHEDULE_LEASE_TTL_MS,
            renewEveryMs: lease.renewEveryMs ?? SCHEDULE_LEASE_RENEW_MS,
          };
  }

  /** This process's lease owner label, or `null` when no lease store is bound. */
  get leaseOwner(): string | null {
    return this.lease?.instanceId ?? null;
  }

  start(): Promise<void> {
    if (this.started) return Promise.resolve();

    this.started = true;

    for (const job of this.registry.runnable()) {
      this.arm(job);
      this.logger.log(
        { job: job.name, schedule: describeSchedule(job.schedule) },
        'Scheduled a background job',
      );
    }

    return Promise.resolve();
  }

  async stop(): Promise<void> {
    this.started = false;

    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();

    // Drained rather than abandoned: a half-finished sweep during a
    // rolling deploy is safe (every job is idempotent), but an unsettled
    // promise after `app.close()` is an open handle a test suite hangs on.
    await Promise.allSettled([...this.running.values()]);
  }

  /** No broker: `not_applicable`, and nothing to count (#137). */
  health(): Promise<QueueHealth> {
    return Promise.resolve(
      classifyQueueHealth({
        driver: 'inline',
        brokerReachable: null,
        brokerLatencyMs: null,
        counts: null,
        workers: null,
        oldestWaitingAgeMs: null,
      }),
    );
  }

  enqueue(name: string, trigger: JobTrigger): Promise<void> {
    const job = this.registry.findRunnable(name);

    if (job === null) {
      // Not an exception: `enqueue` is called from a timer as well as
      // from a request, and there is nobody to hand a rejection to in
      // the first case. The request path checks the registry first and
      // answers 404 itself.
      this.logger.warn({ job: name }, 'Ignored an enqueue for a job that is not runnable');

      return Promise.resolve();
    }

    this.run(job, trigger);

    return Promise.resolve();
  }

  /**
   * Awaits everything currently in flight.
   *
   * Exists for the e2e spec, which triggers a job over HTTP and then has
   * to observe what it did. The alternative — polling the metrics until
   * a counter moves — is a sleep with extra steps.
   */
  async settle(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.allSettled([...this.running.values()]);
    }
  }

  /**
   * What a timer does when slot `slot` of job `name` falls due: claim the
   * slot (when a lease store is bound) and run the job if the claim won.
   * Resolves once the fire is accepted, like `enqueue`; `settle()` awaits it.
   *
   * Public so the multi-replica spec can drive many slots deterministically
   * instead of waiting on wall-clock timers. Nothing under `src/modules/`
   * calls it.
   */
  fireScheduled(name: string, slot: Date): Promise<void> {
    const job = this.registry.findRunnable(name);

    if (job !== null) this.run(job, 'schedule', slot);

    return Promise.resolve();
  }

  private arm(job: RunnableJob): void {
    const now = this.hooks.clock();
    const at = nextRunAfter(job.schedule, now);
    const delay = Math.max(0, at.getTime() - now.getTime());

    const timer = setTimeout(() => {
      this.run(job, 'schedule', at);
      // Re-armed from the firing rather than from an interval, so a run
      // that overruns its window does not queue a backlog of ticks
      // behind it.
      if (this.started) this.arm(job);
    }, delay);

    timer.unref();
    this.timers.set(job.name, timer);
  }

  /**
   * Starts a run unless one is already going.
   *
   * The overlap guard is per job and per process. A fifteen-minute sweep
   * that takes twenty minutes must not have a second copy started on top
   * of it — every sweep is idempotent, so the second would be harmless
   * and useless, and two of them contending for the same rows is how a
   * slow sweep becomes a stuck one.
   */
  private run(job: RunnableJob, trigger: JobTrigger, slot?: Date): void {
    if (this.running.has(job.name)) {
      this.logger.warn(
        { job: job.name, trigger },
        'Skipped a run because the previous one has not finished',
      );

      return;
    }

    const correlationId = randomUUID();
    const lease = slot === undefined ? null : this.lease;
    const execute = (hooks: RunHooks, leaseLost?: AbortSignal) =>
      this.runner
        .runToCompletion(job, trigger, hooks, correlationId, leaseLost)
        .then(() => undefined);
    // `enqueue` is called from a request for a manual run or a replay. The
    // whole chain — the run, its bookkeeping, and the re-armed timer of a
    // scheduled run — is created outside that request's store (F5, #24).
    const promise = runOutsideRequestScope(() =>
      (lease === null || slot === undefined
        ? execute(this.hooks)
        : this.runLeased(job, slot, lease, execute)
      ).finally(() => {
        this.running.delete(job.name);
      }),
    );

    this.running.set(job.name, promise);
  }

  /** Claim, run with renewal, finish. Never rejects (it runs in a timer). */
  private async runLeased(
    job: RunnableJob,
    slot: Date,
    lease: ResolvedLease,
    execute: (hooks: RunHooks, leaseLost: AbortSignal) => Promise<void>,
  ): Promise<void> {
    const owner = lease.instanceId;
    let won: boolean;

    try {
      won = await lease.store.claim(job.name, slot, owner, lease.ttlMs);
    } catch (error) {
      // Fail closed: without a lease nobody can tell whether another replica
      // runs this slot, so this one does not.
      this.logger.error(
        {
          job: job.name,
          slot: slot.toISOString(),
          err: error instanceof Error ? error.name : 'UnknownError',
        },
        'Skipped a scheduled run because its slot lease could not be claimed',
      );

      return;
    }

    if (!won) {
      this.logger.debug(
        { job: job.name, slot: slot.toISOString() },
        'Skipped a scheduled run: its slot is claimed elsewhere or a previous run still holds a live lease',
      );

      return;
    }

    const lost = new AbortController();
    let done = false;
    // Takes the lease again if it expired and nobody else took it. Only the
    // answer "it is gone" ends the run; no answer (an outage) does not.
    const renew = async (): Promise<void> => {
      try {
        const held = await lease.store.renew(job.name, slot, owner, lease.ttlMs);
        if (held || done || lost.signal.aborted) return;
        lost.abort();
        this.logger.error(
          { job: job.name, slot: slot.toISOString() },
          'Ended a running job because another replica took its slot lease',
        );
      } catch (error) {
        this.logger.warn(
          {
            job: job.name,
            slot: slot.toISOString(),
            err: error instanceof Error ? error.name : 'UnknownError',
          },
          'Could not renew the slot lease of a running job',
        );
      }
    };
    const renewal = setInterval(() => void renew(), lease.renewEveryMs);

    renewal.unref();

    // Asked again after each backoff, so that a retry does not start beside
    // another replica's run. Bounded: a connection that hangs must not hold it.
    const hooks: RunHooks = {
      ...this.hooks,
      sleep: async (ms) => {
        await this.hooks.sleep(ms);
        await Promise.race([renew(), REAL_HOOKS.sleep(lease.renewEveryMs)]);
      },
    };

    try {
      await execute(hooks, lost.signal);
    } finally {
      done = true;
      clearInterval(renewal);
      await lease.store.finish(job.name, slot, owner).catch((error: unknown) => {
        // The lease then expires by itself within its TTL.
        this.logger.warn(
          {
            job: job.name,
            slot: slot.toISOString(),
            err: error instanceof Error ? error.name : 'UnknownError',
          },
          'Could not mark a slot lease finished; it will expire',
        );
      });
    }
  }
}
