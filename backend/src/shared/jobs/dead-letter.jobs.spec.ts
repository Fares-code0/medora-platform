import { describe, expect, it } from 'vitest';

import type { ConfigService } from '../../config';

import { DeadLetterJobs } from './dead-letter.jobs';
import { InMemoryDeadLetterStore } from './dead-letter.store';
import { JobRegistry } from './job-registry.service';
import { DAY_MS } from './job-schedule';

const NOW = new Date('2026-12-04T12:00:00.000Z');
const base = { attempts: 3, error: 'e', correlationId: 'c', trigger: 'schedule' } as const;

function build(days = 30) {
  const store = new InMemoryDeadLetterStore();
  const registry = new JobRegistry();
  const jobs = new DeadLetterJobs(registry, store, { deadLetterRetentionDays: days } as ConfigService);

  return { store, registry, jobs };
}

describe('DeadLetterJobs', () => {
  it('registers a runnable hourly sweep', () => {
    const { registry, jobs } = build();

    jobs.onModuleInit();

    expect(registry.findRunnable('jobs.dead-letter-retention-sweep')).not.toBeNull();
  });

  it('deletes entries past the window and keeps the recent ones', async () => {
    const { store, jobs } = build(30);

    await store.record({ ...base, job: 'old', failedAt: new Date(NOW.getTime() - 31 * DAY_MS) });
    await store.record({ ...base, job: 'recent', failedAt: new Date(NOW.getTime() - 29 * DAY_MS) });

    expect(await jobs.sweep(NOW)).toBe(1);
    expect((await store.list()).map((entry) => entry.job)).toEqual(['recent']);
  });

  it('is idempotent: a second run deletes nothing', async () => {
    const { store, jobs } = build(1);

    await store.record({ ...base, job: 'old', failedAt: new Date(NOW.getTime() - 2 * DAY_MS) });

    expect(await jobs.sweep(NOW)).toBe(1);
    expect(await jobs.sweep(NOW)).toBe(0);
  });

  it('honours the configured window', async () => {
    const { store, jobs } = build(7);

    await store.record({ ...base, job: 'eight-days', failedAt: new Date(NOW.getTime() - 8 * DAY_MS) });

    expect(await jobs.sweep(NOW)).toBe(1);
  });
});
