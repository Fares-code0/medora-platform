import { describe, expect, it } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import type { ConfigService } from '../../../config';
import type { AuditDispatcher } from '../../../shared/audit';
import {
  DEFAULT_RETRY,
  everyMinutes,
  InMemoryDeadLetterStore,
  JobMetricsService,
  JobRegistry,
  type JobQueuePort,
} from '../../../shared/jobs';

import { JobsService } from './jobs.service';

const user = { id: 'u-1', role: 'admin', sessionId: 's-1' } as AuthenticatedUser;

async function build(
  options: { auditFails?: boolean; enqueueFails?: boolean; releaseFails?: boolean } = {},
) {
  const registry = new JobRegistry();
  registry.register({
    name: 'test.sweep',
    summary: 'a sweep',
    schedule: everyMinutes(5),
    retry: DEFAULT_RETRY,
    timeoutMs: 5_000,
    handler: () => Promise.resolve({}),
  });
  const store = new InMemoryDeadLetterStore();
  if (options.releaseFails) store.releaseReplay = () => Promise.reject(new Error('db down'));
  const metrics = new JobMetricsService();
  const audits: unknown[] = [];
  const enqueued: string[] = [];
  const queue = {
    driver: 'inline',
    enqueue: (name: string) => {
      if (options.enqueueFails) return Promise.reject(new Error('broker down'));
      enqueued.push(name);
      return Promise.resolve();
    },
  } as unknown as JobQueuePort;
  const audit = {
    record: (event: unknown) => {
      if (options.auditFails) return Promise.reject(new Error('audit down'));
      audits.push(event);
      return Promise.resolve();
    },
  } as unknown as AuditDispatcher;
  const service = new JobsService(
    registry,
    metrics,
    store,
    { jobsEnabled: false } as ConfigService,
    queue,
    audit,
  );
  const entry = await store.record({
    job: 'test.sweep',
    failedAt: new Date(),
    attempts: 3,
    error: 'boom',
    correlationId: 'c-1',
    trigger: 'schedule',
  });

  return { service, store, audits, enqueued, entry, metrics };
}

describe('JobsService.replay (ADR-051)', () => {
  it('claims, audits and enqueues once, and keeps the history', async () => {
    const { service, store, audits, enqueued, entry } = await build();

    await expect(service.replay(user, entry.id, 'req-1')).resolves.toEqual({
      job: 'test.sweep',
      accepted: true,
    });

    expect(enqueued).toEqual(['test.sweep']);
    expect(audits).toHaveLength(1);
    const [kept] = await store.list(undefined, true);
    expect(kept?.replayedBy).toBe('u-1');
    expect(kept?.replayCorrelationId).toBe('req-1');
  });

  it('answers 404 for the second replay and audits and enqueues nothing more', async () => {
    const { service, audits, enqueued, entry } = await build();

    await service.replay(user, entry.id, 'req-1');
    await expect(service.replay(user, entry.id, 'req-2')).rejects.toMatchObject({ status: 404 });

    expect(enqueued).toHaveLength(1);
    expect(audits).toHaveLength(1);
  });

  it('exactly one of several concurrent replays wins', async () => {
    const { service, enqueued, entry } = await build();

    const results = await Promise.allSettled(
      Array.from({ length: 5 }, (_, index) => service.replay(user, entry.id, `req-${String(index)}`)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(enqueued).toHaveLength(1);
  });

  it('releases the claim when the enqueue fails, so the replay can be retried', async () => {
    const { service, store, entry } = await build({ enqueueFails: true });

    await expect(service.replay(user, entry.id, 'req-1')).rejects.toThrow('broker down');

    expect(await store.list()).toHaveLength(1);
  });

  it('releases the claim when the audit write fails, and enqueues nothing', async () => {
    const { service, store, enqueued, entry } = await build({ auditFails: true });

    await expect(service.replay(user, entry.id, 'req-1')).rejects.toThrow('audit down');

    expect(enqueued).toEqual([]);
    expect(await store.list()).toHaveLength(1);
  });

  it('counts and reports a release that failed, and still surfaces the original error', async () => {
    const { service, store, entry, metrics } = await build({ enqueueFails: true, releaseFails: true });

    await expect(service.replay(user, entry.id, 'req-1')).rejects.toThrow('broker down');

    expect(metrics.snapshot('test.sweep').replayReleaseFailures).toBe(1);
    // Conservative: nothing re-ran, and the entry stays claimed for manual reset.
    expect(await store.list()).toHaveLength(0);
  });

  it('answers 404 for an unknown id', async () => {
    const { service } = await build();

    await expect(service.replay(user, 'nope')).rejects.toMatchObject({ status: 404 });
  });
});
