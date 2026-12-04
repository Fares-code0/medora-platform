/**
 * The schedule-lease retention schedule (#138, ADR-052).
 *
 * The inline driver writes one `job_schedule_leases` row per claimed slot,
 * so something has to bound the table. The same shape as the dead-letter
 * sweep (`dead-letter.jobs.ts`): delete rows whose slot is older than
 * `SCHEDULE_LEASE_RETENTION_DAYS` (7) and that are finished or expired, at
 * most `BATCH_SIZE` rows per statement and `MAX_BATCHES` statements per run.
 * Idempotent: the predicate is the age, so a repeated or concurrent run
 * deletes nothing twice. A live lease is never deleted.
 *
 * Seven days keeps every slot of every daily schedule for a week, which is
 * all the table is for: "which replica ran slot S, and did it finish".
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { JobRegistry } from './job-registry.service';
import { DAY_MS, everyHours } from './job-schedule';
import { DEFAULT_RETRY } from './retry-policy';
import { SCHEDULE_LEASE_RETENTION_DAYS, ScheduleLeaseStore } from './schedule-lease';

export const SCHEDULE_LEASE_SWEEP_BATCH_SIZE = 1_000;
export const SCHEDULE_LEASE_SWEEP_MAX_BATCHES = 100;

@Injectable()
export class ScheduleLeaseJobs implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly leases: ScheduleLeaseStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'jobs.schedule-lease-retention-sweep',
      summary: `Deletes finished or expired inline schedule leases older than ${String(SCHEDULE_LEASE_RETENTION_DAYS)} days (ADR-052).`,
      schedule: everyHours(1),
      retry: DEFAULT_RETRY,
      timeoutMs: 5 * 60_000,
      handler: async ({ now }) => ({ deleted: await this.sweep(now) }),
    });
  }

  async sweep(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - SCHEDULE_LEASE_RETENTION_DAYS * DAY_MS);
    let deleted = 0;

    for (let batch = 0; batch < SCHEDULE_LEASE_SWEEP_MAX_BATCHES; batch += 1) {
      const count = await this.leases.purgeOlderThan(cutoff, SCHEDULE_LEASE_SWEEP_BATCH_SIZE);

      deleted += count;

      if (count < SCHEDULE_LEASE_SWEEP_BATCH_SIZE) break;
    }

    return deleted;
  }
}
