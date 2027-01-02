/**
 * What the administrators hear about a hospital's critical results as a whole
 * (ADR-065, owner decisions D-065-03 and D-065-04).
 *
 * ## One summary a day for the hospital's administrators
 *
 * A Hospital Admin is asked once to find a doctor for a result, by
 * `CriticalLabRoutingService`, and not again for the same result every day.
 * Instead each hospital gets one summary a day of everything that is still
 * open. It is due from 08:00 on the hospital's clock, for the values that were
 * there by then, and its numbers are those of the moment it is sent. It has
 * numbers only: no patient, no order, no value.
 *
 * It changes nothing for a treating doctor, whose alerts stay immediate.
 *
 * ## The platform's administrators, when a hospital has nobody
 *
 * With no available treating doctor and no Hospital Admin the alert fails and
 * operations are told (`CriticalLabRoutingService`). The Platform Admins, who
 * can appoint somebody, are told as well: which hospital, and that it has
 * nobody. They have no access to its patients, and the notice gives them none:
 * it names and links to nothing else.
 */

import { Inject, Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { TransactionalAuditWriter } from '../../../shared/audit';
import { PrismaService } from '../../../shared/database';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import { CriticalLabRecipientRepository } from '../repositories/critical-lab-recipient.repository';
import { DomainEventRepository } from '../repositories/domain-event.repository';
import { NotificationRecipientRepository } from '../repositories/notification-recipient.repository';
import { usableTimeZone } from './channel-selection';
import { CriticalLabRoutingService } from './critical-lab-routing.service';
import { keysOf, keyToPublish } from './daily-tries';
import { NOBODY_TO_TELL, type Routing } from './routing';

export const SUMMARY_TOPIC = 'hospital.lab_review_summary';

/** On the hospital's clock. A technical default, not a clinical deadline. */
const SUMMARY_FROM = '08:00';

/** Unreviewed results read at a time. */
const PAGE = 500;

interface OpenResults {
  readonly waiting: number;
  /** Of `waiting`: no treating doctor is available, for a patient the hospital still has. */
  readonly withoutDoctor: number;
  /** Of `waiting`: the hospital has removed the patient, so nobody treats them; any doctor there can review it. */
  readonly removed: number;
  /** Of `waiting`: no doctor can record a review today (ADR-065 §5). */
  readonly blocked: number;
}

@Injectable()
export class HospitalEscalationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly results: CriticalLabRecipientRepository,
    private readonly recipients: NotificationRecipientRepository,
    private readonly labs: CriticalLabRoutingService,
    private readonly events: DomainEventRepository,
    private readonly audit: TransactionalAuditWriter,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  /**
   * Publishes today's summary for every hospital that is due one and has an
   * administrator to read it. The key is the hospital and its calendar day, so
   * a second run, or a second replica, publishes nothing. Only when that event
   * has ended and told nobody (the database failed, or the administrator left
   * before it was sent) does the day get another (`daily-tries.ts`).
   */
  async publishSummaries(now: Date, signal?: AbortSignal): Promise<{ readonly published: number }> {
    const due = (await this.results.hospitalsWaiting()).flatMap(({ hospitalId, timeZone, since }) => {
      const zone = usableTimeZone(timeZone);
      const day = localMinute(now, zone).slice(0, 10);
      const from = `${day} ${SUMMARY_FROM}`;
      return localMinute(now, zone) < from || localMinute(since, zone) >= from
        ? []
        : [{ hospitalId, day, dedupeKey: summaryKey(hospitalId, day) }];
    });
    const administrators = await this.results.hospitalAdministrators(due.map(({ hospitalId }) => hospitalId));
    const earlier = await this.events.published(due.flatMap(({ dedupeKey }) => keysOf(dedupeKey)));

    let published = 0;
    for (const { hospitalId, day, dedupeKey } of due) {
      if (signal?.aborted === true) break;
      if ((administrators.get(hospitalId) ?? []).length === 0) continue;
      const next = keyToPublish(dedupeKey, earlier);
      if (next === undefined) continue;
      await this.prisma.$transaction((tx) =>
        this.outbox.publishWithin(tx, { topic: SUMMARY_TOPIC, payload: { hospitalId, day }, dedupeKey: next }),
      );
      published += 1;
    }

    return { published };
  }

  /**
   * The summary for those who administer the hospital now. For nobody once
   * nothing waits, once the day is over (the next one has its own), or when
   * the day's summary has arrived already: operations can requeue a failed one
   * after another try of the day went out.
   */
  async summary(hospitalId: string | null, day: string | null, now: Date = new Date()): Promise<Routing> {
    const hospital = await this.hospital(hospitalId);
    if (day === null || day < localMinute(now, usableTimeZone(hospital.timeZone)).slice(0, 10)) return NOBODY_TO_TELL;
    const tries = await this.events.published(keysOf(summaryKey(hospital.id, day)));
    if ([...tries.values()].some(({ told }) => told)) return NOBODY_TO_TELL;
    const administrators = (await this.results.hospitalAdministrators([hospital.id])).get(hospital.id) ?? [];
    if (administrators.length === 0) return NOBODY_TO_TELL;
    const open = await this.openResults(hospital.id);
    if (open.waiting === 0) return NOBODY_TO_TELL;

    return {
      targets: administrators.map((userId) => ({
        userId,
        patientId: null,
        labOrderId: null,
        appointmentId: null,
        // So that it goes with the work there, like every notice of a hospital.
        hospitalId: hospital.id,
        notice: { body: summaryBody(open) },
      })),
      record: (tx) =>
        this.record(tx, 'lab_result.critical_summary_sent', hospital, {
          day,
          ...open,
          recipients: administrators.join(','),
        }),
    };
  }

  /**
   * The Platform Admins, in words about the hospital only. Throws when there is
   * none. Nobody when it is no longer true: the hospital has an administrator by
   * now, or is not in service, where nobody works and nobody is missing.
   */
  async staffing(hospitalId: string | null): Promise<Routing> {
    const hospital = await this.hospital(hospitalId);
    if (!hospital.inService || (await this.results.hospitalAdministrators([hospital.id])).has(hospital.id)) {
      return NOBODY_TO_TELL;
    }
    const administrators = await this.recipients.administratorsFor(null);
    if (administrators.length === 0) throw new Error('No Platform Admin can be told that a hospital has nobody');

    return {
      targets: administrators.map((userId) => ({
        userId,
        patientId: null,
        labOrderId: null,
        appointmentId: null,
        notice: {
          body: `${hospital.name} · No treating doctor is available and there is no Hospital Admin. Appoint a Hospital Admin now.`,
        },
      })),
      record: (tx) =>
        this.record(tx, 'hospital.staffing_escalated', hospital, {
          problem: 'no_available_doctor_and_no_hospital_admin',
          recipients: administrators.join(','),
        }),
    };
  }

  private async hospital(id: string | null) {
    const hospital = id === null ? null : await this.results.hospital(id);
    if (hospital === null) throw new Error('The event names no hospital');
    return hospital;
  }

  private async openResults(hospitalId: string): Promise<OpenResults> {
    let [waiting, withoutDoctor, removed, blocked] = [0, 0, 0, 0];
    for (let after: string | undefined; ; ) {
      const { orders, next } = await this.results.unreviewed(after, PAGE, hospitalId);
      const open = orders.filter(({ reviewed }) => !reviewed);
      const routes = await this.labs.recipientsOfAll(open);
      waiting += open.length;
      withoutDoctor += open.filter(
        ({ id, patientRemoved }) => !patientRemoved && (routes.get(id)?.available ?? []).length === 0,
      ).length;
      removed += open.filter(({ patientRemoved, reviewable }) => patientRemoved && reviewable).length;
      blocked += open.filter(({ reviewable }) => !reviewable).length;
      if (next === undefined) return { waiting, withoutDoctor, removed, blocked };
      after = next;
    }
  }

  private record(
    tx: Prisma.TransactionClient,
    action: string,
    hospital: { readonly id: string; readonly publicId: string },
    metadata: Record<string, string | number | null>,
  ): Promise<void> {
    return this.audit.recordWithin(tx, {
      action,
      actor: { userId: null, role: null },
      entityType: 'hospital',
      entityId: hospital.publicId,
      hospitalId: hospital.id,
      metadata,
    });
  }
}

function summaryKey(hospitalId: string, day: string): string {
  return `${SUMMARY_TOPIC}:${hospitalId}:${day}`;
}

function summaryBody({ waiting, withoutDoctor, removed, blocked }: OpenResults): string {
  const of = (count: number, one: string, many: string) => `${String(count)} ${count === 1 ? one : many}`;
  return [
    `${of(waiting, 'critical lab result at your hospital waits', 'critical lab results at your hospital wait')} for a doctor’s review.`,
    ...(withoutDoctor === 0 ? [] : [`${of(withoutDoctor, 'has', 'have')} no available treating doctor. Assign one now.`]),
    ...(removed === 0
      ? []
      : [`${of(removed, 'is of a patient', 'are of patients')} your hospital removed: any doctor at your hospital can review it in the laboratory list.`]),
    ...(blocked === 0 ? [] : [`${String(blocked)} cannot be marked as reviewed: the value came after a review.`]),
  ].join(' ');
}

/** `2026-12-31 08:00` on the wall clock of `timeZone`; two of them compare as text. */
function localMinute(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at);
}
