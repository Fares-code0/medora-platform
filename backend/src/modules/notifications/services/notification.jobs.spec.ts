import { describe, expect, it, vi } from 'vitest';

import {
  FREQUENT_RETRY,
  InMemoryDeadLetterStore,
  JobMetricsService,
  JobRegistry,
  JobRunner,
  type RunHooks,
} from '../../../shared/jobs';

import { SEND_LIMITS } from '../../../shared/mail';

import {
  DELIVERY_CLAIM_WINDOW_MS,
  DELIVERY_JOB_TIMEOUT_MS,
  type NotificationDeliveryService,
} from './notification-delivery.service';
import type { CriticalLabRoutingService } from './critical-lab-routing.service';
import type { HospitalEscalationService } from './hospital-escalation.service';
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
  const delivery = { run: vi.fn().mockResolvedValue({ claimed: 0, sent: 0, failed: 0, skipped: 0, retried: 0 }) };
  const criticalLabs = { reraise: vi.fn().mockResolvedValue({ unreviewed: 2, reraised: 1 }) };
  const escalations = { publishSummaries: vi.fn().mockResolvedValue({ published: 3 }) };
  new NotificationJobs(
    registry,
    dispatch as unknown as NotificationDispatchService,
    delivery as unknown as NotificationDeliveryService,
    criticalLabs as unknown as CriticalLabRoutingService,
    escalations as unknown as HospitalEscalationService,
  ).onModuleInit();

  return { registry, dispatch, delivery, criticalLabs, escalations };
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

describe('notifications.delivery-run and its time limit', () => {
  it('hands the run the signal that stops it, and reports what waits for another attempt', async () => {
    const { registry, delivery } = registered(() => Promise.reject(new Error('unused')));
    delivery.run.mockResolvedValue({ claimed: 2, sent: 0, failed: 0, skipped: 0, retried: 2 });
    const job = registry.findRunnable('notifications.delivery-run');
    expect(job?.timeoutMs).toBe(DELIVERY_JOB_TIMEOUT_MS);

    const report = await new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()).runToCompletion(
      job!,
      'schedule',
      hooks,
    );

    expect(delivery.run).toHaveBeenCalledWith(undefined, expect.any(AbortSignal));
    expect(report.outcome).toEqual({ claimed: 2, sent: 0, failed: 0, skipped: 0, retried: 2 });
  });

  it('claims no email so late that a relay which never takes it could outlast the job', () => {
    expect(DELIVERY_CLAIM_WINDOW_MS).toBeGreaterThan(0);
    expect(DELIVERY_CLAIM_WINDOW_MS + SEND_LIMITS.beforeHandoverMs).toBeLessThan(DELIVERY_JOB_TIMEOUT_MS);
  });
});

describe('notifications.critical-lab-reraise (ADR-065)', () => {
  it('runs on a schedule with the run’s own time, and reports what it did', async () => {
    const { registry, criticalLabs } = registered(() => Promise.reject(new Error('not the drain')));
    const job = registry.findRunnable('notifications.critical-lab-reraise');

    const report = await new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()).runToCompletion(
      job!,
      'schedule',
      hooks,
    );

    expect(criticalLabs.reraise).toHaveBeenCalledWith(new Date('2026-12-01T09:00:00.000Z'), expect.any(AbortSignal));
    expect(report.outcome).toEqual({ unreviewed: 2, reraised: 1 });
  });
});

describe('notifications.critical-lab-summary (ADR-065)', () => {
  it('runs on its own schedule with the run’s own time, apart from the alerts', async () => {
    const { registry, criticalLabs, escalations } = registered(() => Promise.reject(new Error('not the drain')));
    const job = registry.findRunnable('notifications.critical-lab-summary');

    const report = await new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()).runToCompletion(
      job!,
      'schedule',
      hooks,
    );

    expect(escalations.publishSummaries).toHaveBeenCalledWith(new Date('2026-12-01T09:00:00.000Z'), expect.any(AbortSignal));
    expect(criticalLabs.reraise).not.toHaveBeenCalled();
    expect(report.outcome).toEqual({ published: 3 });
  });
});
