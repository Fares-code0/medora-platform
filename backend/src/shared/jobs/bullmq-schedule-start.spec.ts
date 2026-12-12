/**
 * The start date handed to BullMQ for an `every` scheduler (#138).
 *
 * BullMQ reads its own clock only after its connection is ready and, for a
 * first registration, replaces a `startDate` it sees as past by that "now",
 * keeping the phase for ever: every later run is off the epoch grid. These
 * tests need no Redis: `bullmq` is replaced by a queue that records what it
 * is given and when, so the ordering bug is reproduced deterministically.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface Upsert {
  readonly name: string;
  readonly startDate: number | undefined;
  /** BullMQ's own clock when it would compute the first run. */
  readonly brokerNow: number;
}

const fake = vi.hoisted(() => ({
  upserts: [] as Upsert[],
  /** How long the connection takes to become ready, in simulated ms. */
  readyAfterMs: 0,
}));

vi.mock('bullmq', () => {
  class Queue {
    on(): this {
      return this;
    }

    async waitUntilReady(): Promise<void> {
      // Simulate the time spent waiting for Redis (an outage at boot, or a
      // slow connection on a loaded machine).
      vi.setSystemTime(Date.now() + fake.readyAfterMs);
      await Promise.resolve();
    }

    async upsertJobScheduler(name: string, repeat: { startDate?: Date }): Promise<void> {
      fake.upserts.push({ name, startDate: repeat.startDate?.getTime(), brokerNow: Date.now() });
      await Promise.resolve();
    }

    async close(): Promise<void> {
      await Promise.resolve();
    }
  }
  class Worker {
    on(): this {
      return this;
    }

    async close(): Promise<void> {
      await Promise.resolve();
    }
  }
  return { Queue, Worker };
});

import {
  BullmqJobQueue,
  SCHEDULE_START_LEAD_MS,
  scheduleStartDate,
  scheduleStartLeadMs,
} from './bullmq-job-queue';
import { InMemoryDeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import { JobRegistry } from './job-registry.service';
import { JobRunner } from './job-runner.service';
import { everyMinutes } from './job-schedule';
import type { JobSchedule, RunnableJob } from './job.types';

const EVERY = 400;
const every: JobSchedule = { kind: 'every', ms: EVERY };

describe('scheduleStartDate', () => {
  it('caps the lead at half the interval, so a short schedule still starts within two slots', () => {
    expect(scheduleStartLeadMs(every)).toBe(EVERY / 2);
    expect(scheduleStartLeadMs({ kind: 'every', ms: 200 })).toBe(100);
    expect(scheduleStartLeadMs(everyMinutes(15))).toBe(SCHEDULE_START_LEAD_MS);
  });

  it('is always a grid point at least the lead time ahead, also just before a slot boundary', () => {
    const boundary = 1_797_058_004_000; // a multiple of 400
    const lead = scheduleStartLeadMs(every);
    for (const before of [0, 1, 7, 12, 199, 200, 201, 399, 400, 999, 1_000, 1_001]) {
      const now = boundary - before;
      const start = scheduleStartDate(every, now).getTime();

      expect(start % EVERY, `now = boundary - ${String(before)}`).toBe(0);
      expect(start - now).toBeGreaterThanOrEqual(lead);
      expect(start - now).toBeLessThanOrEqual(lead + EVERY);
    }
  });
});

describe('BullmqJobQueue scheduler registration', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-12T09:00:00.390Z'));
    fake.upserts.length = 0;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function queueWith(...schedules: JobSchedule[]): BullmqJobQueue {
    const jobs: RunnableJob[] = schedules.map((schedule, index) => ({
      name: `test.schedule-start-${String(index)}`,
      summary: 'a sweep',
      schedule,
      retry: { attempts: 1, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 },
      timeoutMs: 1_000,
      handler: () => Promise.resolve({ touched: 0 }),
    }));
    // The same registry stub as bullmq-job-queue.spec.ts: only what the
    // driver reads.
    const registry = {
      runnable: () => jobs,
      findRunnable: (name: string) => jobs.find((job) => job.name === name) ?? null,
    } as unknown as JobRegistry;
    return new BullmqJobQueue(
      registry,
      new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()),
      'redis://unused',
    );
  }

  it('computes the start date after the connection is ready: a slow connection never makes it past (CI on #208, #303)', async () => {
    fake.readyAfterMs = 5 * 60_000; // Redis reachable only five minutes after boot
    const queue = queueWith(every, everyMinutes(15));

    await queue.start();

    expect(fake.upserts).toHaveLength(2);
    for (const upsert of fake.upserts) {
      expect(upsert.startDate, upsert.name).toBeDefined();
      // In the future when BullMQ reads its clock, so BullMQ keeps it ...
      expect(upsert.startDate! - upsert.brokerNow, upsert.name).toBeGreaterThanOrEqual(
        scheduleStartLeadMs(upsert.name.endsWith('-0') ? every : everyMinutes(15)),
      );
    }
    // ... and on the grid of its schedule.
    expect(fake.upserts[0]!.startDate! % EVERY).toBe(0);
    expect(fake.upserts[1]!.startDate! % (15 * 60_000)).toBe(0);
  });

  it('keeps the start date ahead of the broker clock just before a slot boundary', async () => {
    fake.readyAfterMs = 0;
    vi.setSystemTime(new Date(Math.ceil(Date.now() / EVERY) * EVERY - 1)); // 1 ms before a slot
    const queue = queueWith(every);

    await queue.start();

    const [upsert] = fake.upserts;
    expect(upsert!.startDate! % EVERY).toBe(0);
    expect(upsert!.startDate! - upsert!.brokerNow).toBeGreaterThanOrEqual(scheduleStartLeadMs(every));
  });
});
