/**
 * The two notification schedules (RM M30.1).
 *
 * M19 built both halves of the pipeline and deliberately started no
 * timer for either — `NotificationDispatchService`'s header says a
 * `setInterval` in a request-serving process "is precisely the ad-hoc
 * periodic behaviour M30's exit gate forbids". This is the file that
 * replaces the timer neither of them wrote.
 *
 * ## Why they are two jobs and not one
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
 * The drain's outcome carries `retried`, `deadLettered` and
 * `criticalDeadLettered`, so the administrator's jobs screen
 * (`lastOutcome`) shows a dead letter without a log search.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { everyMinutes, FREQUENT_RETRY, JobRegistry } from '../../../shared/jobs';

import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationDispatchService } from './notification-dispatch.service';

@Injectable()
export class NotificationJobs implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly dispatch: NotificationDispatchService,
    private readonly delivery: NotificationDeliveryService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'notifications.event-drain',
      summary: 'Turns committed domain events into notifications and delivery rows (M19.2).',
      schedule: everyMinutes(1),
      retry: FREQUENT_RETRY,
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
      timeoutMs: 120_000,
      handler: async () => {
        const result = await this.delivery.run();

        return {
          claimed: result.claimed,
          sent: result.sent,
          failed: result.failed,
          skipped: result.skipped,
        };
      },
    });
  }
}
