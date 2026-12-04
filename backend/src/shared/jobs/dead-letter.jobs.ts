/**
 * The dead-letter retention schedule (ADR-051, #137).
 *
 * Dead letters are durable now, so something has to bound the table: this
 * deletes entries whose failure is older than `DEAD_LETTER_RETENTION_DAYS`
 * (30 by default), replayed or not — the replay history is kept for the same
 * window as the failure it belongs to.
 *
 * Bounded: at most `BATCH_SIZE` rows per statement and `MAX_BATCHES`
 * statements per run, so a backlog of any size is worked off over several
 * runs instead of one long lock. Idempotent: the predicate is the age, so a
 * repeated or concurrent run deletes nothing twice. Hourly is plenty — a
 * row an hour past its window is harmless.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { ConfigService } from '../../config';

import { DeadLetterStore } from './dead-letter.store';
import { JobRegistry } from './job-registry.service';
import { DAY_MS, everyHours } from './job-schedule';
import { DEFAULT_RETRY } from './retry-policy';

export const DEAD_LETTER_SWEEP_BATCH_SIZE = 500;
export const DEAD_LETTER_SWEEP_MAX_BATCHES = 100;

@Injectable()
export class DeadLetterJobs implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly deadLetters: DeadLetterStore,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'jobs.dead-letter-retention-sweep',
      summary: 'Deletes dead letters (and their replay history) older than the retention window (ADR-051).',
      schedule: everyHours(1),
      retry: DEFAULT_RETRY,
      timeoutMs: 5 * 60_000,
      handler: async ({ now }) => ({ deleted: await this.sweep(now) }),
    });
  }

  async sweep(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.config.deadLetterRetentionDays * DAY_MS);
    let deleted = 0;

    for (let batch = 0; batch < DEAD_LETTER_SWEEP_MAX_BATCHES; batch += 1) {
      const count = await this.deadLetters.purgeOlderThan(cutoff, DEAD_LETTER_SWEEP_BATCH_SIZE);

      deleted += count;

      if (count < DEAD_LETTER_SWEEP_BATCH_SIZE) break;
    }

    return deleted;
  }
}
