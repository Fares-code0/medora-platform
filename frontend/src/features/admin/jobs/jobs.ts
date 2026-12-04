import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  notConnected,
  readArray,
  readBoolean,
  readData,
  readEnum,
  readNumber,
  readOptionalNumber,
  readOptionalString,
  readString,
} from '@/api/http';
import { selectService } from '@/api/seam';

/**
 * Background jobs over HTTP (#137) — `GET /administration/jobs` and
 * `GET /administration/jobs/dead-letters`, admin-only
 * (`backend/src/modules/administration/controllers/jobs.controller.ts`).
 *
 * The screen keeps three answers apart, because they fail differently:
 *
 * · **process health** — `jobs[].metrics`, counted by the instance that
 *   answered (`processLocal`), so zero means "none here", not "none";
 * · **queue health** — `queue`, the broker as observed now. A broker outage
 *   arrives *inside* a 200 as `status: 'unavailable'`: an infrastructure
 *   state, not a failed request;
 * · **durable failed jobs** — the dead letters, PostgreSQL rows every
 *   replica reads (ADR-051).
 */

export type QueueStatus = 'ok' | 'degraded' | 'unavailable' | 'not_applicable';
export type QueueReason = 'broker_unreachable' | 'counts_unavailable' | 'no_workers' | 'backlog';

export interface QueueHealth {
  readonly driver: 'inline' | 'bullmq';
  readonly status: QueueStatus;
  readonly reasons: readonly QueueReason[];
  readonly brokerReachable: boolean | null;
  readonly brokerLatencyMs: number | null;
  readonly counts: {
    readonly waiting: number;
    readonly active: number;
    readonly delayed: number;
    readonly failed: number;
    readonly completed: number;
  } | null;
  readonly workers: number | null;
  readonly oldestWaitingAgeMs: number | null;
}

export interface JobProcessRow {
  readonly name: string;
  readonly state: 'runnable' | 'blocked';
  readonly started: number;
  readonly succeeded: number;
  readonly failedAttempts: number;
  readonly deadLettered: number;
  readonly lastRunAt: string | null;
}

export interface JobsOverview {
  readonly driver: 'inline' | 'bullmq';
  readonly enabled: boolean;
  readonly processLocal: boolean;
  readonly queue: QueueHealth;
  readonly jobs: readonly JobProcessRow[];
}

export interface DeadLetter {
  readonly id: string;
  readonly job: string;
  readonly failedAt: string;
  readonly attempts: number;
  readonly error: string;
  readonly correlationId: string;
}

const DRIVERS = ['inline', 'bullmq'] as const;
const STATUSES: readonly QueueStatus[] = ['ok', 'degraded', 'unavailable', 'not_applicable'];
const REASONS: readonly QueueReason[] = [
  'broker_unreachable',
  'counts_unavailable',
  'no_workers',
  'backlog',
];

export function toQueueHealth(value: unknown): QueueHealth {
  const what = 'jobs.queue';
  const record = asRecord(value, what);
  const broker = record['broker'] === null ? null : asRecord(record['broker'], `${what}.broker`);
  const counts = record['counts'] === null ? null : asRecord(record['counts'], `${what}.counts`);

  return {
    driver: readEnum(record, 'driver', DRIVERS, what),
    status: readEnum(record, 'status', STATUSES, what),
    reasons: readArray(record, 'reasons', what).filter((reason): reason is QueueReason =>
      (REASONS as readonly unknown[]).includes(reason),
    ),
    brokerReachable: broker === null ? null : readBoolean(broker, 'reachable', `${what}.broker`),
    brokerLatencyMs: broker === null ? null : readOptionalNumber(broker, 'latencyMs', what),
    counts:
      counts === null
        ? null
        : {
            waiting: readNumber(counts, 'waiting', what),
            active: readNumber(counts, 'active', what),
            delayed: readNumber(counts, 'delayed', what),
            failed: readNumber(counts, 'failed', what),
            completed: readNumber(counts, 'completed', what),
          },
    workers: readOptionalNumber(record, 'workers', what),
    oldestWaitingAgeMs: readOptionalNumber(record, 'oldestWaitingAgeMs', what),
  };
}

function toJobRow(value: unknown): JobProcessRow {
  const what = 'jobs.jobs[]';
  const record = asRecord(value, what);
  const metrics = asRecord(record['metrics'], `${what}.metrics`);

  return {
    name: readString(record, 'name', what),
    state: readEnum(record, 'state', ['runnable', 'blocked'] as const, what),
    started: readNumber(metrics, 'started', what),
    succeeded: readNumber(metrics, 'succeeded', what),
    failedAttempts: readNumber(metrics, 'failedAttempts', what),
    deadLettered: readNumber(metrics, 'deadLettered', what),
    lastRunAt: readOptionalString(metrics, 'lastRunAt', what),
  };
}

export function toJobsOverview(body: unknown): JobsOverview {
  const record = asRecord(readData(body, 'jobs'), 'jobs');

  return {
    driver: readEnum(record, 'driver', DRIVERS, 'jobs'),
    enabled: readBoolean(record, 'enabled', 'jobs'),
    processLocal: readBoolean(record, 'processLocal', 'jobs'),
    queue: toQueueHealth(record['queue']),
    jobs: readArray(record, 'jobs', 'jobs').map(toJobRow),
  };
}

export function toDeadLetters(body: unknown): readonly DeadLetter[] {
  const data = readData(body, 'dead letters');
  if (!Array.isArray(data)) throw malformedResponse('dead letters');

  return (data as readonly unknown[]).map((value) => {
    const what = 'dead letters[]';
    const record = asRecord(value, what);
    return {
      id: readString(record, 'id', what),
      job: readString(record, 'job', what),
      failedAt: readString(record, 'failedAt', what),
      attempts: readNumber(record, 'attempts', what),
      error: readString(record, 'error', what),
      correlationId: readString(record, 'correlationId', what),
    };
  });
}

export interface JobsService {
  overview(): Promise<JobsOverview>;
  deadLetters(): Promise<readonly DeadLetter[]>;
}

export const httpJobsService: JobsService = {
  overview: async (): Promise<JobsOverview> =>
    toJobsOverview(await apiClient.get('/administration/jobs')),
  deadLetters: async (): Promise<readonly DeadLetter[]> =>
    toDeadLetters(await apiClient.get('/administration/jobs/dead-letters')),
};

/**
 * The demo build has no job registry to show, and inventing one would put
 * fictional infrastructure next to a real screen: it says "Not connected
 * yet" instead (FE-10 §18), the same posture a live build takes for a
 * section with no server route.
 */
export const demoJobsService: JobsService = {
  overview: () => Promise.reject(notConnected('background jobs')),
  deadLetters: () => Promise.reject(notConnected('background jobs')),
};

export const jobsKeys = {
  overview: ['admin', 'jobs', 'overview'] as const,
  deadLetters: ['admin', 'jobs', 'dead-letters'] as const,
};

export const jobsService: JobsService = selectService({
  mock: demoJobsService,
  http: httpJobsService,
});
