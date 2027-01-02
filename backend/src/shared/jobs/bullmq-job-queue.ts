/**
 * The BullMQ driver (RM M30.1, MG §17).
 *
 * > MG §17: "BullMQ jobs: notification fan-out + channel delivery,
 * > scheduled reports, prescription-expiry and license-expiry sweeps,
 * > retention purges, backup runs, malware scans, satisfaction-survey
 * > dispatch."
 *
 * What the broker buys over `InlineJobQueue` is exactly one thing, and
 * it is the thing a second replica needs: **the schedule fires once**.
 * A job scheduler in Redis is claimed by whichever worker gets there
 * first, so three API containers produce one retention sweep rather than
 * three. Everything else — the registry, the retry numbers, the metrics,
 * the dead-letter list — is the kernel's and is identical under both
 * drivers, which is the point of the port.
 *
 * ## One queue, one worker, job name as the routing key
 *
 * Eleven queues would mean eleven Redis connections and eleven workers
 * to shut down. BullMQ routes by job name inside a queue perfectly well,
 * and the registry is already keyed by that name.
 *
 * ## Backoff is computed by this repository, not by BullMQ
 *
 * BullMQ's built-in `exponential` has no ceiling, and `RetryPolicy`
 * does. Rather than approximate one policy with the other, the worker
 * registers a custom backoff strategy that calls `backoffDelayMs` — so
 * the delays a job sees under the broker are the delays the unit test
 * asserts, computed by the same function.
 *
 * ## The failure path lands in the same two places
 *
 * A final failure writes to the kernel's `DeadLetterStore`, so the
 * administration screen reads one list whichever driver is bound, and
 * BullMQ keeps its own failed job beside it. Both are durable and shared
 * by every replica: the kernel's list is a PostgreSQL table (ADR-051).
 */

import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Queue, Worker, type Job, type MinimalJob, type WorkerOptions } from 'bullmq';
import { Redis } from 'ioredis';

import { AppException } from '../../common/errors/app.exception';

import { JobRegistry } from './job-registry.service';
import { JobRunner, messageOf } from './job-runner.service';
import { backoffDelayMs } from './retry-policy';
import { cronPatternFor, describeSchedule, nextRunAfter } from './job-schedule';
import type { JobQueuePort, JobSchedule, JobTrigger, RunnableJob } from './job.types';
import {
  classifyQueueHealth,
  QUEUE_PROBE_TIMEOUT_MS,
  unreachableObservation,
  type QueueHealth,
  type QueueJobCounts,
  type QueueObservation,
} from './queue-health';

/** One queue for every job; the job's name routes it. */
export const QUEUE_NAME = 'medora-jobs';

interface JobData {
  readonly trigger: JobTrigger;
}

/**
 * How long `start()` waits for the broker to accept the schedulers before
 * letting the application finish booting (#138).
 *
 * Measured on bullmq 6.3.8: with Redis unreachable, `upsertJobScheduler`
 * neither resolves nor rejects; ioredis keeps the command in its offline
 * queue and reconnects for ever. Awaited without a bound, that held
 * `onApplicationBootstrap`, so the API never started listening. The
 * registration is not abandoned after the wait: it completes when Redis
 * comes back (`bullmq-job-queue.spec.ts`).
 */
export const BROKER_START_WAIT_MS = 10_000;

/**
 * How often `stop()`, while BullMQ is closing, checks whether the broker still
 * answers (#138). With Redis down `Worker.close()` never settles (its `QUIT`
 * waits in ioredis's offline queue), which held the shutdown until the platform
 * killed the process. Two checks in a row must fail, each bounded by
 * `QUEUE_PROBE_TIMEOUT_MS`: at most 7 s, inside Docker's default 10 s grace.
 */
export const BROKER_STOP_WAIT_MS = 2_000;

/**
 * The most time kept between computing an `every` scheduler's `startDate`
 * and the slot it names. Covers the few awaits between this computation and
 * the moment BullMQ reads its own clock (and an event-loop stall under load):
 * a start date BullMQ sees as past is replaced by its "now", which takes the
 * schedule off the epoch grid for good. Never more than half the interval
 * (`scheduleStartLeadMs`), so the first slot stays the next or the one
 * after: every real sweep (minutes or more) gets the full second.
 */
export const SCHEDULE_START_LEAD_MS = 1_000;

/** The lead for one schedule: `SCHEDULE_START_LEAD_MS`, capped at half its interval. */
export function scheduleStartLeadMs(schedule: JobSchedule): number {
  return schedule.kind === 'every'
    ? Math.min(SCHEDULE_START_LEAD_MS, Math.floor(schedule.ms / 2))
    : SCHEDULE_START_LEAD_MS;
}

/**
 * The first slot of `schedule` on the shared epoch grid that is at least
 * `scheduleStartLeadMs(schedule)` after `now`: always a grid point and
 * always in the future, so BullMQ keeps it (and every later run) on the grid.
 */
export function scheduleStartDate(schedule: JobSchedule, now: number): Date {
  return nextRunAfter(schedule, new Date(now + scheduleStartLeadMs(schedule)));
}

/** Test seams only; production uses BullMQ's defaults and the `BROKER_*_WAIT_MS` bounds. */
export interface BullmqTuning {
  readonly worker?: Pick<WorkerOptions, 'lockDuration' | 'stalledInterval' | 'maxStalledCount'>;
  readonly startWaitMs?: number;
  readonly stopWaitMs?: number;
}

@Injectable()
export class BullmqJobQueue implements JobQueuePort {
  readonly driver = 'bullmq' as const;

  private readonly logger = new Logger('BullmqJobQueue');
  private queue: Queue<JobData> | null = null;
  private worker: Worker<JobData> | null = null;

  constructor(
    private readonly registry: JobRegistry,
    private readonly runner: JobRunner,
    private readonly redisUrl: string,
    private readonly tuning: BullmqTuning = {},
    /** Overridable only so a spec can use a queue no other spec touches. */
    private readonly queueName: string = QUEUE_NAME,
  ) {}

  async start(): Promise<void> {
    if (this.queue !== null) return;

    const connection = { url: this.redisUrl };

    this.queue = new Queue<JobData>(this.queueName, { connection });
    this.worker = new Worker<JobData>(this.queueName, (job) => this.process(job), {
      connection,
      ...this.tuning.worker,
      settings: {
        // The ceiling `RetryPolicy` declares and BullMQ's own
        // `exponential` does not have — see the header.
        backoffStrategy: (attemptsMade: number, _type?: string, _err?: Error, job?: MinimalJob) => {
          const definition = this.registry.findRunnable(job?.name ?? '');

          if (definition === null) return 0;

          // BullMQ counts attempts *made*; `backoffDelayMs` is asked for
          // the delay before the next one, which is `made + 1`.
          return backoffDelayMs(definition.retry, attemptsMade + 1);
        },
      },
    });

    this.worker.on('failed', (job, error) => {
      if (job === undefined) return;

      const definition = this.registry.findRunnable(job.name);

      // Only the *final* failure is a dead letter; the intermediate ones
      // are retries the broker is about to make. BullMQ stamps `finishedOn`
      // when it moves the job to its failed set, which for a job that stalled
      // too often happens with attempts left (#138).
      if (definition === null || job.finishedOn === undefined) return;

      void this.runner.deadLetter({
        job: job.name,
        attempts: job.attemptsMade,
        error,
        correlationId: String(job.id ?? 'unknown'),
        trigger: job.data.trigger,
        failedAt: new Date(),
      });
    });

    const onBrokerError = (error: Error): void => {
      // A broker that cannot be reached must not take the API down with
      // it: the jobs stop, the requests keep being served, and the
      // administration screen shows the metrics stop moving.
      this.logger.error({ err: messageOf(error) }, 'The job broker reported an error');
    };
    this.worker.on('error', onBrokerError);
    // #55: without a listener BullMQ prints a Queue's error itself with
    // `console.error(err)` — every enumerable property, outside the ADR-061
    // redaction. The producer side reports through the same line as the
    // Worker.
    this.queue.on('error', onBrokerError);

    await this.registerWithinBound();
  }

  /**
   * Registers the schedulers, but waits at most `BROKER_START_WAIT_MS` for
   * it. Past that the API keeps booting with jobs not yet scheduled, logs an
   * error, and the pending registration finishes when the broker returns.
   */
  private async registerWithinBound(): Promise<void> {
    const waitMs = this.tuning.startWaitMs ?? BROKER_START_WAIT_MS;
    let timer: NodeJS.Timeout | undefined;
    const registration = this.registerSchedulers().then(
      () => 'registered' as const,
      (error: unknown) => {
        this.logger.error(
          { err: messageOf(error) },
          'Could not register the repeatable jobs with the broker',
        );

        return 'failed' as const;
      },
    );
    const waited = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout');
      }, waitMs);
      timer.unref();
    });

    const result = await Promise.race([registration, waited]);

    if (timer !== undefined) clearTimeout(timer);

    if (result === 'timeout') {
      this.logger.error(
        { waitMs },
        'The job broker did not answer at boot; the API continues without schedules until it does',
      );
      void registration.then((late) => {
        if (late === 'registered')
          this.logger.log('Registered the repeatable jobs once the broker answered');
      });
    }
  }

  /**
   * Waits for the running job for as long as the broker answers. When it fails
   * to twice in a row (one slow probe is not an outage), the close is left pending (it completes if Redis returns) and the
   * shutdown goes on: the outcome of a job still running could not be recorded
   * anyway, and the broker re-delivers it once its lock expires.
   */
  async stop(): Promise<void> {
    const { worker, queue } = this;
    const waitMs = this.tuning.stopWaitMs ?? BROKER_STOP_WAIT_MS;
    const closed = (async () => {
      await worker?.close();
      await queue?.close();

      return true;
    })();

    let unanswered = 0;

    while (!(await withDeadline(closed, waitMs, false))) {
      unanswered = (await this.health()).brokerReachable === true ? 0 : unanswered + 1;
      if (unanswered < 2) continue;

      this.logger.error(
        { waitMs },
        'The job broker did not answer at shutdown; stopping without closing its connections',
      );
      break;
    }

    this.worker = null;
    this.queue = null;
  }

  /**
   * Observes the broker (#137). Bounded by `QUEUE_PROBE_TIMEOUT_MS` and
   * never rejects: a broker that does not answer in time is `unavailable`.
   */
  async health(): Promise<QueueHealth> {
    const observation = await withDeadline(
      this.observe().catch(() => unreachableObservation('bullmq')),
      QUEUE_PROBE_TIMEOUT_MS,
      unreachableObservation('bullmq'),
    );

    return classifyQueueHealth(observation);
  }

  async enqueue(name: string, trigger: JobTrigger): Promise<void> {
    const job = this.registry.findRunnable(name);

    if (job === null) {
      this.logger.warn({ job: name }, 'Ignored an enqueue for a job that is not runnable');

      return;
    }

    const answers = this.queue !== null && (await this.health()).brokerReachable === true;
    // Read after the check: a shutdown may have closed the queue meanwhile.
    const queue = this.queue;

    if (!answers || queue === null) {
      // `JOBS_ENABLED=false`, shut down, or Redis is down. Only a manual run or
      // a replay gets here (the broker fires the schedules), and its caller must
      // not report it accepted: a replay releases its claim on this error
      // (ADR-051). Asked before `add`, which waits for Redis without a bound; a
      // timeout on `add` itself could refuse a job that is then queued anyway.
      throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
        message: 'The background job queue is unavailable on this instance',
        code: 'service_unavailable',
      });
    }

    await queue.add(name, { trigger }, optionsFor(job));
  }

  /**
   * Declares every runnable schedule as a BullMQ job scheduler.
   *
   * `upsertJobScheduler` is keyed by the job's own name, so a restart
   * updates the existing entry rather than adding a second one — which
   * is what stops a redeploy from doubling the schedule.
   */
  private async registerSchedulers(): Promise<void> {
    const queue = this.queue;

    if (queue === null) return;

    // BullMQ reads "now" only after its connection is ready (it awaits the
    // client, then passes `Date.now()` to the script). A `startDate`
    // computed before that wait can already be in the past when BullMQ
    // reads it — always so when Redis was unreachable at boot and the
    // registration completes minutes later (see `registerWithinBound`).
    // A past `startDate` makes BullMQ start at its own "now" and keep that
    // phase for ever, off the epoch grid (#138 test, CI on #208 and #303).
    // So: wait for the connection first, then compute each start date
    // just before its upsert, with a lead (`scheduleStartDate`).
    await queue.waitUntilReady();

    for (const job of this.registry.runnable()) {
      const repeat =
        job.schedule.kind === 'every'
          ? {
              every: job.schedule.ms,
              // Anchored to the same epoch grid `nextRunAfter` computes,
              // and that is not cosmetic. Without a `startDate` BullMQ
              // fires an `every` scheduler the moment it is upserted, so
              // every deploy would run all six interval sweeps at once —
              // and a rolling restart would do it again per replica.
              // With it, the broker and the in-process driver agree on
              // the instant, which is also what makes the two
              // interchangeable.
              startDate: scheduleStartDate(job.schedule, Date.now()),
            }
          : { pattern: cronPatternFor(job.schedule), tz: 'UTC' };

      await queue.upsertJobScheduler(job.name, repeat, {
        name: job.name,
        data: { trigger: 'schedule' as const },
        opts: optionsFor(job),
      });

      this.logger.log(
        { job: job.name, schedule: describeSchedule(job.schedule) },
        'Registered a repeatable job with the broker',
      );
    }
  }

  /**
   * One probe, on a connection of its own.
   *
   * Not the driver's queue connection: that one exists only after
   * `start()`, which a replica with `JOBS_ENABLED=false` never calls, and
   * it queues commands while Redis is down rather than failing them. This
   * one has no offline queue, no retries and no reconnect, so an outage
   * fails at once instead of hanging the request, and it is opened and
   * closed per probe, so the answer recovers the moment the broker does.
   */
  private async observe(): Promise<QueueObservation> {
    const client = new Redis(this.redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      connectTimeout: QUEUE_PROBE_TIMEOUT_MS,
      commandTimeout: QUEUE_PROBE_TIMEOUT_MS,
      retryStrategy: () => null,
      connectionName: 'medora-queue-health',
    });
    // An unreachable broker is the answer, not something to log per probe.
    client.on('error', () => undefined);

    let inspector: Queue | null = null;

    try {
      const started = Date.now();

      try {
        await client.connect();
        if ((await client.ping()) !== 'PONG') return unreachableObservation('bullmq');
      } catch {
        return unreachableObservation('bullmq');
      }

      const brokerLatencyMs = Date.now() - started;

      inspector = new Queue(this.queueName, { connection: client });
      inspector.on('error', () => undefined);

      const [counts, workers, oldest] = await Promise.allSettled([
        inspector.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
        // `CLIENT LIST` underneath; a managed Redis may refuse it, and then
        // the worker count is unknown rather than zero.
        inspector.getWorkersCount(),
        // Ascending: the oldest waiting job first.
        inspector.getJobs(['wait'], 0, 0, true),
      ]);
      const now = Date.now();

      return {
        driver: 'bullmq',
        brokerReachable: true,
        brokerLatencyMs,
        counts: counts.status === 'fulfilled' ? toCounts(counts.value) : null,
        workers: workers.status === 'fulfilled' ? workers.value : null,
        oldestWaitingAgeMs:
          oldest.status === 'fulfilled' && oldest.value[0] !== undefined
            ? Math.max(0, now - oldest.value[0].timestamp)
            : null,
      };
    } finally {
      await inspector?.close().catch(() => undefined);
      client.disconnect();
    }
  }

  /**
   * One delivery. The broker owns the retry loop, so this runs a single
   * attempt and lets a throw become BullMQ's retry.
   */
  private async process(job: Job<JobData>): Promise<void> {
    const definition = this.registry.findRunnable(job.name);

    if (definition === null) {
      // A job left in Redis by a previous deployment that no longer
      // declares it. Dropping it is right; failing it would retry
      // something this build has no handler for.
      this.logger.warn({ job: job.name }, 'Discarded a queued job with no definition');

      return;
    }

    await this.runner.attempt(definition, {
      attempt: job.attemptsMade + 1,
      trigger: job.data.trigger,
      correlationId: String(job.id ?? 'unknown'),
      now: new Date(),
    });
  }
}

function toCounts(raw: Readonly<Record<string, number>>): QueueJobCounts {
  return {
    waiting: raw['waiting'] ?? 0,
    active: raw['active'] ?? 0,
    delayed: raw['delayed'] ?? 0,
    failed: raw['failed'] ?? 0,
    completed: raw['completed'] ?? 0,
  };
}

/** Resolves with `fallback` if `work` has not settled within `ms`. */
function withDeadline<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref();
  });

  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Per-job broker options.
 *
 * `removeOnComplete` is bounded rather than `true`: a small tail of
 * completed jobs is what makes "did last night's sweep run" answerable
 * from the broker after a redeploy reset the in-memory metrics.
 * `removeOnFail` keeps more, because those are the ones anyone looks at.
 */
function optionsFor(job: RunnableJob) {
  return {
    attempts: job.retry.attempts,
    backoff: { type: 'custom' },
    removeOnComplete: { count: 50 },
    removeOnFail: { count: 200 },
  };
}
