/**
 * Fan-out: domain events become notifications (RM M19.2).
 *
 * ## Where this sits between M19.1 and M30.1
 *
 * M19.1 made the *write* transactional — an event row and the fact it
 * announces share one commit. This is the read side: claim pending
 * events, apply `NOTIFICATION_RULES`, write the notification and its
 * per-channel delivery rows. M30.1 adds the schedule, the retry policy
 * and the dead-letter queue around it; what it does not add is the
 * fan-out, which is M19's own goal line ("event fan-out + feed +
 * preferences").
 *
 * `drain()` runs from the job registry (`notifications.event-drain`, every
 * minute, `notification.jobs.ts`) — not from a timer here: a `setInterval`
 * in a request-serving process is precisely the ad-hoc periodic behaviour
 * M30's exit gate forbids ("all periodic behavior runs from the registry,
 * none ad hoc").
 *
 * ## One event becomes one notification per recipient, at least once
 *
 * (#270.) The fan-out of an event — every notification, every delivery row
 * — and the event's `delivered` flip are **one transaction**, opened after
 * the row is locked `FOR UPDATE SKIP LOCKED` and re-checked `pending`. So:
 *
 * · a crash, deploy or job timeout part-way through rolls everything back
 *   and the event is retried by a later run (at-least-once);
 * · because the notifications and the flip commit together, a retried
 *   event never finds half its recipients already notified (no partial
 *   fan-out, no duplicate per recipient);
 * · two drains (two replicas) cannot both commit a fan-out: only the lock
 *   holder writes, and the other skips the locked row or finds it no longer
 *   `pending`. The guarantee is the database's, not process memory's;
 * · a unique index on (source event, recipient) holds the same rule on the
 *   rows themselves (#335), so an event put back to `pending` after it was
 *   delivered notifies nobody a second time.
 *
 * Attempts are counted before the fan-out (`DomainEventRepository.
 * claimNext`), so even a failure that never reaches a `catch` is bounded;
 * the last allowed failure dead-letters the event (`failed`, masked
 * `last_error`, an error log). Recipients and preferences are read before
 * the transaction opens, to keep it short; the badge cache is invalidated
 * only after it commits. See `backend/docs/NOTIFICATION_OUTBOX.md`.
 */

import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { PermissionResolver } from '../../../shared/authz';
import { BADGE_COUNTS, CacheService } from '../../../shared/cache';
import type { Prisma } from '../../../generated/prisma/client';
import { NotificationPriority } from '../../../generated/prisma/enums';
import { PrismaService } from '../../../shared/database';
import { DomainEventRepository, OUTBOX_MAX_ATTEMPTS, type ClaimedEvent } from '../repositories/domain-event.repository';
import {
  NEEDS_A_DOCTOR_TITLE,
  NotificationRecipientRepository,
} from '../repositories/notification-recipient.repository';
import { DEFAULT_PREFERENCES, selectChannels, type ChannelPreferences } from './channel-selection';
import { CRITICAL_LAB_TOPIC, CriticalLabRoutingService } from './critical-lab-routing.service';
import { DoctorDepartureService } from './doctor-departure.service';
import { HospitalEscalationService, SUMMARY_TOPIC } from './hospital-escalation.service';
import { type Audience, isPinned, NOTIFICATION_RULES, type NotificationRule } from './notification-rules';
import type { Routing, Target } from './routing';

/** What one drain run did, for the job outcome, the operator log and tests. */
export interface DrainResult {
  /** Attempts granted this run (dead-lettered-on-claim rows excluded). */
  readonly claimed: number;
  readonly notificationsCreated: number;
  readonly skippedNoRule: number;
  /** Fan-outs that failed this run (retried later or dead-lettered). */
  readonly failed: number;
  /** Failed and left `pending` for a later run. */
  readonly retried: number;
  /** Moved to `failed` this run: on a last failed attempt, or attempts exhausted. */
  readonly deadLettered: number;
  /** Of `deadLettered`, the critical ones (see `isCriticalEvent`). */
  readonly criticalDeadLettered: number;
}

/** A target with the channel decisions taken for it, before the transaction. */
interface PlannedWrite {
  readonly target: Target;
  readonly channels: ReturnType<typeof selectChannels>;
}

const BATCH = 100;

/**
 * One event's fan-out transaction. Generous for a handful of inserts; well
 * inside the job's 60 s timeout, so a stuck event cannot hold its lock (and
 * the run) for the whole window.
 */
const FAN_OUT_TX = { maxWait: 5_000, timeout: 20_000 } as const;

/**
 * Critical for alerting on a dead letter: a critical-priority rule (a
 * clinician's critical lab result) or a topic that announces a critical
 * release. Only the loudness of the log depends on it, never delivery.
 */
export function isCriticalEvent(topic: string, rule: NotificationRule | undefined): boolean {
  return rule?.priority === NotificationPriority.CRITICAL || topic.includes('critical');
}

@Injectable()
export class NotificationDispatchService {
  private readonly logger = new Logger('NotificationDispatch');

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DomainEventRepository,
    private readonly recipients: NotificationRecipientRepository,
    private readonly cache: CacheService,
    private readonly permissions: PermissionResolver,
    private readonly criticalLabs: CriticalLabRoutingService,
    private readonly escalations: HospitalEscalationService,
    private readonly departures: DoctorDepartureService,
  ) {}

  /**
   * Attempts up to `limit` pending events, each at most once in this run.
   *
   * Stops early, without failing anything, when `signal` is aborted (the job
   * timed out): the event in hand rolls back and keeps its attempt count.
   */
  async drain(limit: number = BATCH, signal?: AbortSignal): Promise<DrainResult> {
    const tried: string[] = [];
    let claimed = 0;
    let created = 0;
    let noRule = 0;
    let failed = 0;
    let retried = 0;
    let deadLettered = 0;
    let criticalDeadLettered = 0;

    while (tried.length < limit && !isAborted(signal)) {
      const event = await this.events.claimNext(tried, OUTBOX_MAX_ATTEMPTS, {
        first: CRITICAL_LAB_TOPIC,
        last: SUMMARY_TOPIC,
      });
      if (event === null) break;
      tried.push(event.id);

      const rule = NOTIFICATION_RULES[event.topic];

      if (event.exhausted) {
        deadLettered += 1;
        if (this.reportDeadLetter(event, rule, 'attempts-exhausted')) criticalDeadLettered += 1;
        continue;
      }
      claimed += 1;

      // An event nobody asked to be notified about is not an error. The
      // publisher's decision to record it and the product's decision to
      // page someone are different decisions (see `UNSOURCED_TOPICS`).
      if (rule === undefined) {
        noRule += 1;
        await this.events.markDeliveredWithoutFanOut(event.id);
        continue;
      }

      try {
        created += await this.fanOut(event, rule);
      } catch (error) {
        // Re-raised rather than recorded once the run was abandoned: every
        // statement is refused then (F-14), and the attempt is already
        // counted, so the event is safely retried by the next run.
        if (isAborted(signal)) throw error;
        const message = error instanceof Error ? error.message : String(error);
        const outcome = await this.events.recordAttemptFailure(event.id, event.attempts, message);
        // `superseded`: the row is no longer `pending` — its COMMIT landed
        // although the client saw an error, or another drain delivered it.
        // Nothing failed, so it is not counted (`failed` = retried + dead-lettered).
        if (outcome !== 'superseded') failed += 1;
        if (outcome === 'retry') {
          retried += 1;
          this.logger.warn(
            { topic: event.topic, eventId: event.id, attempt: event.attempts },
            'Fan-out failed; the event stays pending and is retried by a later run',
          );
        } else if (outcome === 'dead-lettered') {
          deadLettered += 1;
          if (this.reportDeadLetter(event, rule, 'last-attempt-failed')) criticalDeadLettered += 1;
        }
      }
    }

    return {
      claimed,
      notificationsCreated: created,
      skippedNoRule: noRule,
      failed,
      retried,
      deadLettered,
      criticalDeadLettered,
    };
  }

  /**
   * The dead-letter signal: an error log carrying the topic, the event's
   * row id and the attempt count — never the payload, whose identifiers are
   * a patient's (#55). A critical event's line says so, for alert routing.
   * Returns whether the event was critical.
   */
  private reportDeadLetter(
    event: ClaimedEvent,
    rule: NotificationRule | undefined,
    reason: 'attempts-exhausted' | 'last-attempt-failed',
  ): boolean {
    const critical = isCriticalEvent(event.topic, rule);
    this.logger.error(
      {
        topic: event.topic,
        eventId: event.id,
        attempts: event.attempts,
        // Not `reason`: the redaction list masks that name (free text elsewhere).
        failureReason: reason,
        critical,
        alert: critical ? 'notification-outbox-critical-dead-letter' : 'notification-outbox-dead-letter',
      },
      critical
        ? 'CRITICAL notification event dead-lettered: a critical alert was NOT delivered'
        : 'Notification event dead-lettered after its maximum attempts',
    );

    return critical;
  }

  /**
   * Resolves the audience and the channel decisions first — reads only, on
   * any connection — then writes every notification and flips the event to
   * `delivered` in one transaction that holds the event's row lock.
   *
   * Returns the notifications written; zero when the event turned out to be
   * held or already delivered by another drain. A recipient who already has
   * this event's notification is not counted.
   */
  private async fanOut(event: ClaimedEvent, rule: NotificationRule): Promise<number> {
    const routing = await this.routed(event, rule);
    const targets = routing === null ? await this.resolve(event, rule) : routing.targets;
    const now = new Date();
    const planned: PlannedWrite[] = [];
    // One order or appointment for all of them, but not always one hospital.
    const zones = new Map<string | undefined, string>();

    for (const target of targets) {
      const timeZone = zones.get(target.hospitalId) ?? (await this.recipients.quietHoursZone(target));
      zones.set(target.hospitalId, timeZone);
      const prefs = await this.preferences(target.userId);
      planned.push({
        target,
        channels: selectChannels({
          prefs,
          category: rule.category,
          priority: rule.priority,
          safetyCritical: rule.safetyCritical === true,
          now,
          timeZone,
        }),
      });
    }

    const written = await this.prisma.$transaction(async (tx) => {
      if (!(await this.events.lockPending(tx, event.id))) return null;

      let count = 0;
      for (const write of planned) {
        if (await this.write(tx, write, event, rule)) count += 1;
      }
      await routing?.record(tx);
      await this.events.markDelivered(tx, event.id);

      return count;
    }, FAN_OUT_TX);

    if (written === null) return 0;

    // After the commit (RM M31.1): the recipients' next badge read counts
    // the notifications just written. `invalidate` never throws; a failure
    // leaves a badge stale for the cache's TTL, never an event undelivered.
    await this.cache.invalidate(
      BADGE_COUNTS,
      planned.map((write) => write.target.userId),
    );

    return written;
  }

  /** ADR-065: the audiences that decide for themselves, and refuse when nobody can be told who must be. */
  private routed({ payload }: ClaimedEvent, { audiences }: NotificationRule): Promise<Routing | null> {
    if (audiences.includes('treating-doctors')) {
      return this.criticalLabs.route(str(payload['labOrderId']), payload['reraised'] === true);
    }
    if (audiences.includes('hospital-administrators')) {
      return this.escalations.summary(str(payload['hospitalId']), str(payload['day']));
    }
    if (audiences.includes('departure-desk')) return this.departures.route(str(payload['employmentId']));
    if (audiences.includes('platform-administrators')) return this.escalations.staffing(str(payload['hospitalId']));
    return Promise.resolve(null);
  }

  /**
   * One recipient's notification and its five delivery rows, inside the
   * event's transaction.
   *
   * A notification with no delivery rows would read as "never
   * attempted" on every channel, which is the ambiguity the `skipped`
   * status exists to remove — so the two writes share the transaction.
   *
   * Returns false, writing nothing, when this recipient already has a
   * notification from this event (#335).
   */
  private async write(
    tx: Prisma.TransactionClient,
    { target, channels }: PlannedWrite,
    event: ClaimedEvent,
    rule: NotificationRule,
  ): Promise<boolean> {
    // A notification about a lab order or an appointment inherits that
    // row's hospital stamp (§2.7; a Phase 22 trigger requires the pointer
    // and its target to share a scope).
    const scope =
      target.labOrderId !== null
        ? await tx.labOrder.findUnique({
            where: { id: target.labOrderId },
            select: { hospitalId: true, hospitalMedicalRecordId: true },
          })
        : target.appointmentId !== null
          ? await tx.appointment.findUnique({
              where: { id: target.appointmentId },
              select: { hospitalId: true, hospitalMedicalRecordId: true },
            })
          : { hospitalId: target.hospitalId, hospitalMedicalRecordId: null };
    // Inserted without RETURNING, with the id chosen here: the request
    // writing a notification for someone else may not read it back under
    // Row-Level Security (the recipient alone reads it).
    const notification = { id: randomUUID() };
    const { count } = await tx.notification.createMany({
      // The unique index decides, not a read before the write.
      skipDuplicates: true,
      data: {
        id: notification.id,
        sourceEventId: event.id,
        ...(scope?.hospitalId == null ? {} : { hospitalId: scope.hospitalId }),
        ...(scope?.hospitalMedicalRecordId == null
          ? {}
          : { hospitalMedicalRecordId: scope.hospitalMedicalRecordId }),
        recipientId: target.userId,
        title: target.notice?.title ?? rule.title,
        // The body names the entity by its public id and nothing else.
        // A notification is a pointer, not a record: the client follows
        // the id to a route that enforces its own authorization, and
        // ADR-031 (patient-readable clinical data) is not decided here.
        body: target.notice?.body ?? bodyFor(event),
        category: rule.category,
        priority: rule.priority,
        kind: rule.kind,
        sender: 'Medora',
        pinned: isPinned(rule),
        ...(target.patientId === null ? {} : { patientId: target.patientId }),
        ...(target.labOrderId === null ? {} : { labOrderId: target.labOrderId }),
        ...(target.appointmentId === null ? {} : { appointmentId: target.appointmentId }),
      },
    });
    if (count === 0) return false;

    await tx.notificationDelivery.createMany({
      data: channels.map((decision) => ({
        notificationId: notification.id,
        channel: decision.channel,
        status: decision.status,
        ...(decision.reason === null ? {} : { error: decision.reason }),
      })),
    });
    return true;
  }

  /** The row, or the column defaults for a user who never saved any. */
  private async preferences(userId: string): Promise<ChannelPreferences> {
    const row = await this.prisma.db.notificationPreference.findUnique({ where: { userId } });

    return row ?? DEFAULT_PREFERENCES;
  }

  /**
   * Audience roles become accounts.
   *
   * Duplicates are collapsed by `userId`: a doctor who is somehow also
   * the patient on an appointment gets one notification, not two.
   */
  private async resolve(event: ClaimedEvent, rule: NotificationRule): Promise<readonly Target[]> {
    const byUser = new Map<string, Target>();
    const payload = event.payload;

    for (const audience of audiencesOf(event, rule)) {
      for (const target of await this.forAudience(audience, event.topic, payload)) {
        if (!byUser.has(target.userId)) byUser.set(target.userId, target);
      }
    }

    return [...byUser.values()];
  }

  private async forAudience(
    audience: NotificationRule['audiences'][number],
    topic: string,
    payload: Record<string, unknown>,
  ): Promise<readonly Target[]> {
    const labOrderPublicId = str(payload['labOrderId']);
    const appointmentPublicId = str(payload['appointmentId']);
    const patientPublicId = str(payload['patientId']);
    // A reassignment names two doctors; its doctor is the one receiving it (#416).
    const doctorId = str(payload['doctorId'] ?? payload['toDoctorId']);

    // A lab event names its order, and the order is the authority on whose
    // test it is. A critical result has its own routing (`fanOut`), so the
    // patient is the only audience left.
    if (labOrderPublicId !== null) {
      const order =
        audience === 'patient' ? await this.recipients.labOrderTarget(labOrderPublicId) : null;

      // ADR-050: a patient is told only that a test changed status — the
      // rule's title is fixed and the body carries the order handle alone.
      return order === null || order.patientUserId === null
        ? []
        : [
            {
              userId: order.patientUserId,
              patientId: order.patientId,
              labOrderId: order.labOrderId,
              appointmentId: null,
            },
          ];
    }

    const patientRowId =
      patientPublicId === null ? null : await this.recipients.patientRowId(patientPublicId);
    const appointmentRowId =
      appointmentPublicId === null
        ? null
        : await this.recipients.appointmentRowId(appointmentPublicId);

    const base = {
      patientId: patientRowId,
      labOrderId: null,
      appointmentId: appointmentRowId,
    };

    if (audience === 'patient') {
      if (patientPublicId === null) return [];
      const userId = await this.recipients.patientUser(patientPublicId);

      // ADR-030 links a patient record to an account where one exists;
      // a record without one is ordinary, and silence is correct.
      return userId === null ? [] : [{ userId, ...base }];
    }

    if (audience === 'doctor' && appointmentPublicId !== null) {
      const doctor = await this.recipients.appointmentDoctor(appointmentPublicId);
      if (doctor === null) return [];
      // Handed to somebody else since: that reassignment tells the next doctor.
      if (payload['recipient'] === 'receiving-doctor' && doctorId !== doctor.doctorId) return [];
      if (doctor.inOffice) return [{ userId: doctor.userId, ...base }];
      if (!NEEDS_A_DOCTOR.has(topic)) return [];

      // The doctor has left: nobody would answer. The people who can assign
      // another one hear of it instead, and it is never silent.
      const desk = await this.forAudience('handover-desk', topic, payload);
      if (desk.length === 0) throw new Error('The appointment’s doctor has left, and nobody can assign another one');
      return desk.map((target) => ({
        ...target,
        notice: { title: NEEDS_A_DOCTOR_TITLE, body: needsADoctorBody(appointmentPublicId) },
      }));
    }

    if (audience === 'doctor') {
      if (doctorId === null) return [];
      const userId = await this.recipients.doctorUser(doctorId);

      return userId === null ? [] : [{ userId, ...base }];
    }

    // D7: the reception staff who may answer a reschedule request — their
    // hospital's, with the capability in force today. The appointment row is
    // the authority; the payload only names it.
    if (audience === 'reception') {
      if (appointmentPublicId === null) return [];
      const userIds = await this.recipients.receptionCandidatesFor(appointmentPublicId);
      const allowed: Target[] = [];
      for (const userId of userIds) {
        if (await this.permissions.can({ userId, roleCode: 'reception' }, 'appointments.manageOwn')) {
          allowed.push({ userId, ...base });
        }
      }
      return allowed;
    }

    // #449: whoever can assign another doctor. The answer to the doctor uses
    // the same rule: `AppointmentRepository.handoverDeskOf`.
    if (audience === 'handover-desk') {
      if (appointmentPublicId === null) return [];
      const reception: string[] = [];
      for (const userId of await this.recipients.receptionCandidatesFor(appointmentPublicId, { doctorLeft: true })) {
        if (await this.permissions.can({ userId, roleCode: 'reception' }, 'appointments.reassign')) {
          reception.push(userId);
        }
      }
      const desk =
        reception.length > 0
          ? reception
          : await this.recipients.hospitalAdministratorsFor(appointmentPublicId);
      return desk.map((userId) => ({ userId, ...base }));
    }

    // An event about a medical record (`medical_record.issue_reported`)
    // belongs to that record's hospital: only its Hospital Admin(s) and the
    // Platform Admins hear of it (OD-07, #56). An event with no hospital
    // anchor keeps the platform-wide administrator audience.
    const recordPublicId = str(payload['recordId']);
    if (recordPublicId === null) {
      return (await this.recipients.administrators()).map((userId) => ({ userId, ...base }));
    }

    // A notice of a hospital is its recipient's while they work there
    // (ADR-065). A Platform Admin works at none, so theirs names none: with
    // the hospital on it they could not read it.
    const hospitalId = await this.recipients.recordHospital(recordPublicId);
    const platform = new Set(await this.recipients.administratorsFor(null));
    return (await this.recipients.administratorsFor(hospitalId)).map((userId) => ({
      userId,
      ...base,
      ...(hospitalId === null || platform.has(userId) ? {} : { hospitalId }),
    }));
  }
}

/** What is left undone when the appointment's doctor is not there to do it. */
const NEEDS_A_DOCTOR: ReadonlySet<string> = new Set([
  'appointment.created',
  'appointment.reassigned',
  'appointment.reschedule_request.created',
]);

const needsADoctorBody = (appointment: string): string =>
  `Appointment ${appointment} · Its doctor no longer works at your hospital. Assign another doctor.`;

/** The party an event may name, as an audience of its rule. */
const PARTY: ReadonlyMap<string, Audience> = new Map([
  ['patient', 'patient'],
  ['doctor', 'doctor'],
  ['receiving-doctor', 'doctor'],
]);

/**
 * The rule's audiences, narrowed to the one party the event names (#416).
 *
 * An administrative cancellation or reassignment publishes one event per
 * party, so a failure to reach one is visible on its own. Each event is for
 * that party alone; without this, each reached everyone the rule lists.
 * A name that is not one of the rule's audiences narrows nothing: a repeated
 * notice is better than a lost one.
 */
function audiencesOf(event: ClaimedEvent, rule: NotificationRule): readonly Audience[] {
  const party = PARTY.get(str(event.payload['recipient']) ?? '');

  return party !== undefined && rule.audiences.includes(party) ? [party] : rule.audiences;
}

/**
 * The body is built from identifiers the payload already carries.
 *
 * `OutboxPayload` is scalar-only and carries no clinical content, so
 * there is nothing here that could leak a value — which is why the body
 * can be assembled without re-reading the record.
 */
function bodyFor(event: ClaimedEvent): string {
  const parts: string[] = [];
  const order = str(event.payload['labOrderId']);
  const appointment = str(event.payload['appointmentId']);
  const analytes = str(event.payload['analytes']);
  const startsAt = str(event.payload['startsAt']);
  // M30.2's licence warning. A date, which is neither clinical nor
  // identifying — and without it the body would be the generic fallback
  // on the one notification whose whole content is *when*.
  const expiresOn = str(event.payload['expiresOn']);

  // `medical_record.issue_reported` — the record's `MR-…` reference, so
  // the administrator can find the queue item without the body carrying
  // what the clinician wrote.
  const record = str(event.payload['recordId']);

  if (order !== null) parts.push(`Order ${order}`);
  if (record !== null) parts.push(`Record ${record}`);
  if (appointment !== null) parts.push(`Appointment ${appointment}`);
  if (analytes !== null) parts.push(`Analytes: ${analytes}`);
  if (startsAt !== null) parts.push(`Scheduled for ${formatLocal(startsAt, str(event.payload['timezone']))}`);
  if (expiresOn !== null) parts.push(`Expires on ${expiresOn}`);

  return parts.length === 0 ? 'Open Medora for details.' : parts.join(' · ');
}

/**
 * A start time for a person to read (issue #77, R-07): `2031-06-01 15:00
 * Asia/Tokyo`, in the hospital's zone when the publisher carries one, else
 * labelled `UTC`. A value that is not a date, or a zone this runtime cannot
 * format, is passed through / read as UTC rather than failing the fan-out.
 */
export function formatLocal(iso: string, timezone: string | null): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  let zone = 'UTC';
  if (timezone !== null) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: timezone });
      zone = timezone;
    } catch {
      zone = 'UTC';
    }
  }
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${p['year']}-${p['month']}-${p['day']} ${p['hour']}:${p['minute']} ${zone}`;
}

/** Read through a call so the compiler does not narrow it across awaits. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}
