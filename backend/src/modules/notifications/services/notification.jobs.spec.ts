import { describe, expect, it, vi } from 'vitest';

import {
  FREQUENT_RETRY,
  InMemoryDeadLetterStore,
  JobMetricsService,
  JobRegistry,
  JobRunner,
  type RunHooks,
} from '../../../shared/jobs';

import type { NotificationDeliveryService } from './notification-delivery.service';
import type { NotificationDispatchService } from './notification-dispatch.service';
import { DRAIN_RETRY, NotificationJobs } from './notification.jobs';

/**
 * #270: the outbox's retry spacing is the one-minute schedule. A job-level
 * retry of the drain would re-run it seconds later with a fresh "already
 * tried" list and spend a second outbox attempt on a hanging event in the
 * same slot. These run the registered definition through the real run loop.
 */
function registered(drain: NotificationDispatchService['drain']) {
  const registry = new JobRegistry();
  const dispatch = { drain: vi.fn(drain) };
  const delivery = { run: vi.fn() };
  new NotificationJobs(
    registry,
    dispatch as unknown as NotificationDispatchService,
    delivery as unknown as NotificationDeliveryService,
  ).onModuleInit();

  return { registry, dispatch };
}

const hooks: RunHooks = {
  sleep: () => Promise.resolve(),
  clock: () => new Date('2026-12-01T09:00:00.000Z'),
};

describe('notifications.event-drain retry policy (#270)', () => {
  it('runs a failed drain once per scheduled slot: the next tick is the retry', async () => {
    const { registry, dispatch } = registered(() => Promise.reject(new Error('lock timeout')));
    const job = registry.findRunnable('notifications.event-drain');
    expect(job).not.toBeNull();

    const report = await new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()).runToCompletion(
      job!,
      'schedule',
      hooks,
    );

    expect(dispatch.drain).toHaveBeenCalledTimes(1);
    expect(report.attempts).toBe(1);
    expect(report.deadLetter).not.toBeNull();
  });

  it('uses the single-attempt policy for the drain only', () => {
    const { registry } = registered(() => Promise.reject(new Error('unused')));

    expect(registry.findRunnable('notifications.event-drain')?.retry).toEqual(DRAIN_RETRY);
    expect(DRAIN_RETRY.attempts).toBe(1);
    expect(registry.findRunnable('notifications.delivery-run')?.retry).toEqual(FREQUENT_RETRY);
  });
});
