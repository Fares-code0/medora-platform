/**
 * The notification schedules (RM M30.1).
 *
 * M19 built both halves of the pipeline and deliberately started no
 * timer for either — `NotificationDispatchService`'s header says a
 * `setInterval` in a request-serving process "is precisely the ad-hoc
 * periodic behaviour M30's exit gate forbids". This is the file that
 * replaces the timer neither of them wrote.
 *
 * ## Why the drain and the delivery run are two jobs and not one
 *
 * They fail independently and for different reasons. The drain talks
 * only to Postgres; the delivery run talks to an SMTP relay. A relay
 * outage must not stop events becoming notifications — the in-app feed
 * keeps working, and the email backlog drains when the relay returns —
 * and a single job would tie the two together by its retry policy.
 *
 * ## A minute, and both are safe to run concurrently with themselves
 *
 * The badge the shell polls is supposed to be live, and a minute is the
 * coarsest interval that still reads as live. Both claim their rows with
 * `FOR UPDATE SKIP LOCKED`, so an overlapping run skips what the other
 * holds rather than doing the work twice — which is what lets the interval
 * be this short without an overlap guard doing the real work. The drain
 * also commits each event's fan-out and its `delivered` flip together
 * (#270), so a run cut off by its timeout leaves the event `pending`, and
 * the minute is the retry spacing of a failed event.
 *
 * That is also why the drain alone runs with `DRAIN_RETRY` (one attempt)
 * rather than `FREQUENT_RETRY`. A job-level retry re-runs a drain that
 * failed or timed out about 5 s later with a fresh "already tried" list,
 * so a hanging event would spend two of its five outbox attempts in one
 * scheduled slot. With one attempt, a failed run is dead-lettered as a
 * job run and the next tick is the retry. The delivery run keeps
 * `FREQUENT_RETRY`: its rows carry their own attempt counter and backoff.
 *
 * The drain's outcome carries `retried`, `deadLettered` and
 * `criticalDeadLettered`, so the administrator's jobs screen
 * (`lastOutcome`) shows a dead letter without a log search.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import {
  CRITICAL_LAB_RERAISE_JOB,
  everyMinutes,
  FREQUENT_RETRY,
  JobRegistry,
  type RetryPolicy,
} from '../../../shared/jobs';

import { CriticalLabRoutingService } from './critical-lab-routing.service';
import { DELIVERY_JOB_TIMEOUT_MS, NotificationDeliveryService } from './notification-delivery.service';
import { HospitalEscalationService } from './hospital-escalation.service';
import { NotificationDispatchService } from './notification-dispatch.service';

/**
 * One attempt per scheduled run: the one-minute schedule is the outbox's
 * retry, so the outbox spends at most one attempt per event per minute
 * (#270). `attempts: 1` is the minimum `assertValidRetry` accepts.
 */
export const DRAIN_RETRY: RetryPolicy = { attempts: 1, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 };

@Injectable()
export class NotificationJobs implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly dispatch: NotificationDispatchService,
    private readonly delivery: NotificationDeliveryService,
    private readonly criticalLabs: CriticalLabRoutingService,
    private readonly escalations: HospitalEscalationService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'notifications.event-drain',
      summary: 'Turns committed domain events into notifications and delivery rows (M19.2).',
      schedule: everyMinutes(1),
      retry: DRAIN_RETRY,
      timeoutMs: 60_000,
      handler: async ({ signal }) => {
        const result = await this.dispatch.drain(undefined, signal);

        return {
          claimed: result.claimed,
          notificationsCreated: result.notificationsCreated,
          skippedNoRule: result.skippedNoRule,
          failed: result.failed,
          retried: result.retried,
          deadLettered: result.deadLettered,
          criticalDeadLettered: result.criticalDeadLettered,
        };
      },
    });

    this.registry.register({
      name: 'notifications.delivery-run',
      summary: 'Sends the pending per-channel deliveries (M19.5).',
      schedule: everyMinutes(1),
      retry: FREQUENT_RETRY,
      timeoutMs: DELIVERY_JOB_TIMEOUT_MS,
      handler: async ({ signal }) => {
        const result = await this.delivery.run(undefined, signal);

        return {
          claimed: result.claimed,
          sent: result.sent,
          failed: result.failed,
          skipped: result.skipped,
          retried: result.retried,
        };
      },
    });

    // ADR-065. Every five minutes is how often the staffing is compared, a
    // technical choice: it is not a clinical deadline for anybody to respond.
    // It also runs at once when a doctor joins or leaves a patient's care team.
    this.registry.register({
      name: CRITICAL_LAB_RERAISE_JOB,
      summary: 'Raises an unreviewed critical lab result again for whoever should have it today and was not told since.',
      schedule: everyMinutes(5),
      retry: DRAIN_RETRY,
      timeoutMs: 60_000,
      handler: async ({ now, signal }) => {
        const result = await this.criticalLabs.reraise(now, signal);

        return { unreviewed: result.unreviewed, reraised: result.reraised };
      },
    });

    // D-065-03. Each hospital is due one at 08:00 on its own clock, so the run
    // is more often than that; a hospital that had its summary gets no other.
    this.registry.register({
      name: 'notifications.critical-lab-summary',
      summary: 'Sends the Hospital Admins one summary a day of the critical lab results that are still unreviewed.',
      schedule: everyMinutes(15),
      retry: DRAIN_RETRY,
      timeoutMs: 60_000,
      handler: async ({ now, signal }) => {
        const result = await this.escalations.publishSummaries(now, signal);

        return { published: result.published };
      },
    });
  }
}
