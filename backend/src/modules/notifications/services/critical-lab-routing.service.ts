/**
 * Where a critical laboratory result goes (ADR-065, owner decision).
 *
 * ## The people treating the patient now, not whoever ordered the test
 *
 * The alert goes to the patient's care team at the hospital that owns the
 * order: every doctor with a live assignment there who may review laboratory
 * results. The ordering doctor is told when they are one of them, and not
 * because they ordered it: they may have left, and could not open the order.
 *
 * ## When none of them is available
 *
 * A doctor on vacation is told, since they keep access, but does not count as
 * available. With no available doctor the alert also goes to the Hospital
 * Admins of the same hospital, who can bring one in. Their notice names the
 * order and nothing clinical.
 *
 * With nobody available at all the routing fails once there is nobody left to
 * tell. The outbox then retries it and ends in the critical dead letter that
 * operations are alerted to (`NOTIFICATION_OUTBOX.md`); it is never recorded as
 * delivered to nobody. No other hospital is ever asked.
 *
 * Who should be on this path, how fast, and who covers out of hours needs
 * clinical approval (ADR-061 item 26). This is the interim rule.
 *
 * ## While the result stays unreviewed
 *
 * `reraise` looks at every critical value that nobody has reviewed. When
 * somebody who should have the alert today was not told (the doctor who was
 * has left, a new one took over, the alert could not be delivered), it
 * publishes the event again, for those people only. `missedBy` says who counts
 * as told. An administrator is also reminded daily while no doctor is there.
 */

import { createHash } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { TransactionalAuditWriter } from '../../../shared/audit';
import { CARE_ROLE, PermissionResolver } from '../../../shared/authz';
import { PrismaService } from '../../../shared/database';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import {
  type CriticalLabOrder,
  CriticalLabRecipientRepository,
  ESCALATION_TITLE,
  type TreatingDoctor,
} from '../repositories/critical-lab-recipient.repository';
import { DomainEventRepository } from '../repositories/domain-event.repository';

export const CRITICAL_LAB_TOPIC = 'lab_result.critical';

const escalationBody = (order: string): string =>
  `Order ${order} · No treating doctor at your hospital is available. Arrange for a doctor to review it now.`;

export interface CriticalLabRecipients {
  /** The treating doctors of the order's hospital. */
  readonly doctors: readonly string[];
  /** Those of them who are in practice today. */
  readonly available: readonly string[];
  /** Its Hospital Admins, when none of those doctors is available. */
  readonly administrators: readonly string[];
}

export interface CriticalLabTarget {
  readonly userId: string;
  readonly patientId: string;
  readonly labOrderId: string;
  readonly appointmentId: null;
  /** Replaces the rule's own text. */
  readonly notice?: { readonly title: string; readonly body: string };
}

export interface CriticalLabRouting {
  readonly targets: readonly CriticalLabTarget[];
  /** Files who was told, and who ordered the test, in the fan-out's transaction. */
  record(tx: Prisma.TransactionClient): Promise<void>;
}

export interface ReraiseResult {
  readonly unreviewed: number;
  readonly reraised: number;
}

/** Unreviewed results read at a time, and the most events one run publishes. */
const PAGE = 500;
const RERAISE_LIMIT = 100;
/** While no doctor is available, an administrator is told again after this. */
const REMIND_AFTER_MS = 24 * 3_600_000;

@Injectable()
export class CriticalLabRoutingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly recipients: CriticalLabRecipientRepository,
    private readonly events: DomainEventRepository,
    private readonly permissions: PermissionResolver,
    private readonly audit: TransactionalAuditWriter,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  /**
   * The recipients of one event: none when its order no longer exists or, for
   * one raised again, when the result was reviewed in the meantime. Throws
   * when nobody is available and nobody is left to tell, or when the event
   * names no order.
   */
  async route(
    labOrderPublicId: string | null,
    reraised: boolean,
    now: Date = new Date(),
  ): Promise<CriticalLabRouting> {
    if (labOrderPublicId === null) throw new Error('A critical lab event names no order');
    const order = await this.recipients.order(labOrderPublicId);
    if (order === null || (reraised && order.reviewed)) {
      return { targets: [], record: () => Promise.resolve() };
    }

    const found = (await this.recipientsOfAll([order])).get(order.id) ?? NOBODY;
    const { doctors, available, administrators } = found;
    const missed = reraised ? missedBy(order, found, now) : new Set([...doctors, ...administrators]);
    const link = { patientId: order.patientId, labOrderId: order.id, appointmentId: null };
    const targets: CriticalLabTarget[] = [
      ...doctors.map((userId) => ({ userId, ...link })),
      ...administrators.map((userId) => ({
        userId,
        ...link,
        notice: { title: ESCALATION_TITLE, body: escalationBody(order.publicId) },
      })),
    ].filter(({ userId }) => missed.has(userId));
    if (targets.length === 0 && !reachable(found)) {
      throw new Error('No treating doctor or Hospital Admin of the order’s hospital can be alerted');
    }

    return {
      targets,
      record: async (tx) => {
        if (targets.length === 0) return;
        await this.audit.recordWithin(tx, {
          action: 'lab_result.critical_alert_sent',
          actor: { userId: null, role: null },
          entityType: 'lab_order',
          entityId: order.publicId,
          hospitalId: order.hospitalId,
          metadata: {
            orderingDoctorId: order.orderedBy,
            orderingDoctorUserId: order.ordererUserId,
            orderingDoctorTold: doctors.includes(order.ordererUserId),
            recipients: targets.map(({ userId }) => userId).join(','),
            doctorAvailable: available.length > 0,
            escalated: administrators.length > 0,
            reraised,
          },
        });
      },
    };
  }

  /**
   * Publishes the event again for every unreviewed critical result that one of
   * today's recipients was not told about, or that nobody is available for.
   * Only for one whose alert has arrived once or was lost: an event still
   * waiting does its work first, and an order that never raised one is not
   * for this job.
   *
   * At most `RERAISE_LIMIT` per run, so that a backlog never stands in front of
   * a result raised now: the drain takes the oldest event first. Page by page
   * for somebody who was not told; reminders and alarms have what is left.
   */
  async reraise(now: Date, signal?: AbortSignal): Promise<ReraiseResult> {
    const { pending, failed } = await this.recipients.awaitingAlert(CRITICAL_LAB_TOPIC);
    const later: Record<'reminder' | 'alarm', DueAlert[]> = { reminder: [], alarm: [] };
    let unreviewed = 0;
    let reraised = 0;
    let after: string | undefined;
    const publish = async (alerts: readonly DueAlert[]) => {
      for (const alert of alerts) {
        if (signal?.aborted === true || reraised >= RERAISE_LIMIT) return;
        await this.publish(alert);
        reraised += 1;
      }
    };

    while (signal?.aborted !== true && reraised < RERAISE_LIMIT) {
      const { orders, next } = await this.recipients.unreviewed(after, PAGE);
      unreviewed += orders.length;

      const routes = await this.recipientsOfAll(orders);
      const due = orders.flatMap((order): DueAlert[] => {
        if (pending.has(order.publicId)) return [];
        if (order.notices.length === 0 && !failed.has(order.publicId)) return [];
        const found = routes.get(order.id) ?? NOBODY;
        const missed = missedBy(order, found, now);
        if (reachable(found) && missed.size === 0) return [];
        const kind = missed.size === 0 ? 'alarm' : missedBy(order, found).size === 0 ? 'reminder' : 'first';
        return [{ order, kind, dedupeKey: keyOf(order, missed, now) }];
      });
      const published = await this.events.published(due.map(({ dedupeKey }) => dedupeKey));
      const open = due.filter(({ dedupeKey }) => !published.has(dedupeKey));
      await publish(open.filter(({ kind }) => kind === 'first'));
      for (const alert of open) if (alert.kind !== 'first') later[alert.kind].push(alert);
      if (next === undefined) break;
      after = next;
    }

    await publish([...later.reminder, ...later.alarm]);

    return { unreviewed, reraised };
  }

  private async publish({ order, dedupeKey }: DueAlert): Promise<void> {
    await this.prisma.$transaction((tx) =>
      this.outbox.publishWithin(tx, {
        topic: CRITICAL_LAB_TOPIC,
        payload: { labOrderId: order.publicId, patientId: order.patientPublicId, reraised: true },
        dedupeKey,
      }),
    );
  }

  private async recipientsOfAll(
    orders: readonly CriticalLabOrder[],
  ): Promise<ReadonlyMap<string, CriticalLabRecipients>> {
    const teams = await this.recipients.treatingDoctors(orders);
    const mayReview = await this.reviewers([...teams.values()].flat());
    const administrators = await this.recipients.hospitalAdministrators(orders);

    return new Map(
      orders.map((order) => {
        const team = (teams.get(order.id) ?? []).filter(({ userId }) => mayReview.has(userId));
        const available = team.filter((doctor) => doctor.available).map(({ userId }) => userId);
        return [
          order.id,
          {
            doctors: [...new Set(team.map(({ userId }) => userId))],
            available,
            administrators:
              order.hospitalId === null || available.length > 0
                ? []
                : (administrators.get(order.hospitalId) ?? []),
          },
        ];
      }),
    );
  }

  /** Those who hold `labs.review` today, the capability every order route asks for. */
  private async reviewers(doctors: readonly TreatingDoctor[]): Promise<ReadonlySet<string>> {
    const accounts = new Map(doctors.map(({ userId, authzVersion }) => [userId, authzVersion]));
    const allowed = new Set<string>();
    for (const [userId, authzVersion] of accounts) {
      const principal = { userId, roleCode: CARE_ROLE, authzVersion };
      if (await this.permissions.can(principal, 'labs.review')) allowed.add(userId);
    }

    return allowed;
  }
}

const NOBODY: CriticalLabRecipients = { doctors: [], available: [], administrators: [] };

/** An alert that is due again, and the key it is published under. */
interface DueAlert {
  readonly order: CriticalLabOrder;
  /** For somebody who was not told, for administrators who were, or for nobody: it only raises the alarm. */
  readonly kind: 'first' | 'reminder' | 'alarm';
  readonly dedupeKey: string;
}

/** Somebody can act on the result today. */
function reachable({ available, administrators }: CriticalLabRecipients): boolean {
  return available.length > 0 || administrators.length > 0;
}

/**
 * Today's recipients who were not told.
 *
 * A notice from before the newest critical value is not about it. From then
 * on the last notice decides whose turn it is. One to an administrator says
 * that no doctor is available, so a doctor who is available now, back from
 * vacation for example, has to hear it after that; and the administrator again
 * after the last one to a doctor, when that doctor is gone too.
 *
 * With `now`, an administrator's notice also counts for a day only, as long as
 * the result can be reviewed and still waits.
 */
function missedBy(
  order: CriticalLabOrder,
  { doctors, available, administrators }: CriticalLabRecipients,
  now?: Date,
): Set<string> {
  const value = order.criticalSince.getTime();
  const last = (escalation: boolean) =>
    Math.max(...order.notices.filter((notice) => notice.escalation === escalation).map(({ at }) => at.getTime()));
  const [lastEscalation, lastToDoctor] = [last(true), last(false)];
  const reminder = now !== undefined && order.reviewable ? now.getTime() - REMIND_AFTER_MS : value;
  const told = (userId: string, enough: (at: number) => boolean) =>
    order.notices.some(({ userId: id, at }) => id === userId && at.getTime() >= value && enough(at.getTime()));

  return new Set([
    ...doctors.filter((userId) => !told(userId, (at) => at > lastEscalation || !available.includes(userId))),
    ...administrators.filter((userId) => !told(userId, (at) => at >= lastToDoctor && at >= reminder)),
  ]);
}

/**
 * One key for one situation: the value, the last notice about it and the
 * people to tell. So two jobs at the same moment publish one event, and a
 * delivered one makes way for the next. One that failed is published again
 * the next hour, or the next day when there is nobody to tell.
 */
function keyOf(order: CriticalLabOrder, missed: ReadonlySet<string>, now: Date): string {
  const last = Math.max(order.criticalSince.getTime(), ...order.notices.map(({ at }) => at.getTime()));
  const situation = createHash('sha256')
    .update([String(last), ...[...missed].sort()].join(','))
    .digest('hex')
    .slice(0, 16);
  const again = now.toISOString().slice(0, missed.size > 0 ? 13 : 10);

  return `${CRITICAL_LAB_TOPIC}:${order.publicId}:reraised:${situation}:${again}`;
}
