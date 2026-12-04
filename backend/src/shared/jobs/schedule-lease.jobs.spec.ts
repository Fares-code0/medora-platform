import { describe, expect, it } from 'vitest';

import { JobRegistry } from './job-registry.service';
import { DAY_MS } from './job-schedule';
import { SCHEDULE_LEASE_RETENTION_DAYS, ScheduleLeaseStore } from './schedule-lease';
import {
  SCHEDULE_LEASE_SWEEP_BATCH_SIZE,
  SCHEDULE_LEASE_SWEEP_MAX_BATCHES,
  ScheduleLeaseJobs,
} from './schedule-lease.jobs';

const NOW = new Date('2026-12-04T12:00:00.000Z');

/** Records the purge calls and answers with a scripted backlog. */
function storeWith(backlog: number) {
  let remaining = backlog;
  const cutoffs: Date[] = [];
  const store: ScheduleLeaseStore = {
    claim: () => Promise.resolve(false),
    renew: () => Promise.resolve(false),
    finish: () => Promise.resolve(),
    purgeOlderThan: (cutoff, batchSize) => {
      cutoffs.push(cutoff);
      const deleted = Math.min(remaining, batchSize);
      remaining -= deleted;

      return Promise.resolve(deleted);
    },
  };

  return { store, cutoffs };
}

describe('ScheduleLeaseJobs', () => {
  it('registers a runnable hourly sweep', () => {
    const registry = new JobRegistry();

    new ScheduleLeaseJobs(registry, storeWith(0).store).onModuleInit();

    expect(registry.findRunnable('jobs.schedule-lease-retention-sweep')?.schedule).toEqual({
      kind: 'every',
      ms: 60 * 60_000,
    });
  });

  it('purges with a cutoff of seven days, in batches, until a short batch', async () => {
    const { store, cutoffs } = storeWith(2 * SCHEDULE_LEASE_SWEEP_BATCH_SIZE + 5);

    expect(await new ScheduleLeaseJobs(new JobRegistry(), store).sweep(NOW)).toBe(
      2 * SCHEDULE_LEASE_SWEEP_BATCH_SIZE + 5,
    );
    expect(cutoffs).toHaveLength(3);
    expect(cutoffs[0]).toEqual(new Date(NOW.getTime() - SCHEDULE_LEASE_RETENTION_DAYS * DAY_MS));
  });

  it('is bounded per run, whatever the backlog', async () => {
    const { store, cutoffs } = storeWith(
      10 * SCHEDULE_LEASE_SWEEP_MAX_BATCHES * SCHEDULE_LEASE_SWEEP_BATCH_SIZE,
    );

    await new ScheduleLeaseJobs(new JobRegistry(), store).sweep(NOW);

    expect(cutoffs).toHaveLength(SCHEDULE_LEASE_SWEEP_MAX_BATCHES);
  });
});
