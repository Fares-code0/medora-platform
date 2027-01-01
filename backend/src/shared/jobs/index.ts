/**
 * Public API — background jobs (RM M2.3, M30.1).
 *
 * The two drivers are deliberately not exported. A module registers a
 * definition and never learns where it runs: that is what makes
 * `JOBS_DRIVER` a deployment choice rather than a code path, and it is
 * the same contract `shared/files`, `shared/mail` and `shared/outbox`
 * hold behind their own tokens.
 *
 * `InlineJobQueue` is the one exception, and only for the test harness:
 * an e2e spec that triggers a job over HTTP has to be able to await the
 * run it started, and polling a counter until it moves is a sleep with
 * extra steps. Nothing under `src/modules/` imports it — the boundary
 * zone allows this index, and `settle()` exists on the class rather than
 * on the port for exactly that reason.
 */

export {
  JOB_QUEUE,
  isRunnable,
  type BlockedJob,
  type DeadLetter,
  type JobBlocker,
  type JobContext,
  type JobDefinition,
  type JobHandler,
  type JobMetrics,
  type JobOutcome,
  type JobQueuePort,
  type JobSchedule,
  type JobTrigger,
  type RetryPolicy,
  type RunnableJob,
} from './job.types';

export {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  cronPatternFor,
  dailyAtUtc,
  describeSchedule,
  everyHours,
  everyMinutes,
  nextRunAfter,
} from './job-schedule';

/**
 * ADR-065: looks for critical results that today's treating doctors were not
 * told about. Named here because two modules need it and may not import each
 * other: `notifications` registers it, and `patients` runs it at once when a
 * care team changes.
 */
export const CRITICAL_LAB_RERAISE_JOB = 'notifications.critical-lab-reraise';

export { DEFAULT_RETRY, FREQUENT_RETRY, backoffDelayMs } from './retry-policy';

export {
  classifySchedulerOwnership,
  type SchedulerOwnership,
  type SchedulerTopology,
} from './job-topology';

export {
  QUEUE_BACKLOG_DEGRADED_MS,
  QUEUE_PROBE_TIMEOUT_MS,
  classifyQueueHealth,
  type QueueHealth,
  type QueueHealthReason,
  type QueueHealthStatus,
  type QueueJobCounts,
  type QueueObservation,
} from './queue-health';

export { JobRegistry } from './job-registry.service';
export { JobMetricsService } from './job-metrics.service';
export {
  DeadLetterStore,
  DEAD_LETTER_CAPACITY,
  InMemoryDeadLetterStore,
  type DeadLetterInput,
  type ReplayClaim,
} from './dead-letter.store';
export { PrismaDeadLetterStore } from './prisma-dead-letter.store';
export { PrismaScheduleLeaseStore } from './prisma-schedule-lease.store';
export {
  SCHEDULE_LEASE_RENEW_MS,
  SCHEDULE_LEASE_RETENTION_DAYS,
  SCHEDULE_LEASE_TTL_MS,
  ScheduleLeaseStore,
  scheduleLeaseInstanceId,
  type ScheduleLeaseOptions,
} from './schedule-lease';
export { DEAD_LETTER_ERROR_MAX_CHARS, classifyFailure, describeFailure, sanitizeDeadLetterError } from './dead-letter-redaction';
export { JobLeaseLostError, JobRunner, JobTimeoutError, messageOf, REAL_HOOKS, type RunHooks, type RunReport } from './job-runner.service';
export { InlineJobQueue } from './inline-job-queue';
export { JobsKernelModule } from './jobs-kernel.module';
