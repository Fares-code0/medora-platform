/**
 * Emergency time-off resolution (RM M11.5 — API §5.9, ADR-005 §7).
 *
 * ## The two phases, and why the split is the safety property
 *
 * `POST /me/time-off` (M9.4) creates the block and **returns** the
 * appointments it would disturb. It sends nothing. This endpoint is the
 * second phase: the doctor has seen the list, chosen what to do, and
 * echoes back the count they were shown.
 *
 * `confirmedCount` is the whole mechanism. If the server's current
 * impact count differs from the number the doctor confirmed, the list
 * changed under them — a patient booked into the window while the
 * confirmation dialog was open — and acting would notify people the
 * doctor never saw. So it is a 409 and **nothing is sent**. RM M11.5's
 * verify step tests exactly that: "nothing sent before confirmation
 * (outbox empty)".
 *
 * ## Three resolutions, one of which deliberately does nothing to the row
 *
 *  - `cancel-apology` — cancels each appointment with the block's reason
 *    and notifies the patient. Destructive and audited.
 *  - `reschedule-proposal` — moves each to `awaiting-patient`, which is
 *    what "propose another time" means when it is issued in bulk: the
 *    patient is told their slot is gone and asked to pick again. The
 *    per-appointment slot list is API §5.8's endpoint, one at a time, by
 *    choice — three slots that suit one patient do not suit thirty.
 *
 *    **This reaches fewer appointments than it appears to, and the gap
 *    is deliberate.** ADR-001 permits `awaiting-patient` only from
 *    `pending`; RA-001.1 records that no source enumerates the wider
 *    origin set and instructs the conservative reading until product
 *    confirms it, and the M5.10 trigger encodes the same restriction. So
 *    a `scheduled` or `confirmed` appointment inside an emergency block
 *    is reported in `skipped`, naming the transition that was refused,
 *    rather than forced through a matrix two accepted decisions and a
 *    database trigger all refuse. Widening it is a one-line change to
 *    the machine's table and a migration — see RA-001.1 and RM M11.5's
 *    residual note. Until then the doctor's route for those rows is
 *    `cancel-apology`, or §5.8 per appointment.
 *  - `handover` — tells the clinic without changing status. The appointment
 *    stays as it is until an administrator reassigns it through §5.10,
 *    because choosing the receiving doctor is a clinical judgement this
 *    endpoint has no basis to make.
 *
 * ## Who is told (#449)
 *
 * Only `cancel-apology` reaches the patient; the response names every
 * appointment whose patient is not told. `handover` tells the hospital's
 * reception, or its Hospital Admin when no reception account can act (owner
 * decision N1), and `clinicNotice` says which, or `nobody`. The doctor's
 * written reason stays in the appointment's history and never travels with
 * the event (N4). `reschedule-proposal` has no rule: nobody hears of it.
 *
 * ## Partial failure is reported, not swallowed
 *
 * Each appointment is resolved in its own transaction, and the response
 * carries `resolved` and `skipped` separately. One appointment that lost
 * a compare-and-set must not roll back the other twenty-nine, and must
 * not be silently counted as done.
 */

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { ACTIVITY_RECORDER, type ActivityRecorder } from '../../../shared/activity';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { PermissionResolver } from '../../../shared/authz';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import type { AppointmentStatus } from '../../../generated/prisma/enums';
import { appointmentStatusToWire } from '../dto/appointment-enums';
import type { ResolveTimeOffInput } from '../dto/appointment.schema';
import {
  AppointmentRepository,
  type BookRow,
  type ScheduleTx,
} from '../repositories/appointment.repository';

import { appointmentStatusMachine } from './appointment-status.machine';

export interface TimeOffResolutionResult {
  readonly action: string;
  /** References that moved, in the order they were processed. */
  readonly resolved: readonly string[];
  /** References that did not, each with the reason it was left alone. */
  readonly skipped: readonly { readonly id: string; readonly reason: string }[];
  /**
   * Of `resolved`, how many had a patient notice **queued**. Not created yet,
   * not delivered, not read: this request cannot know any of those (#449).
   */
  readonly notified: number;
  /** Of `resolved`, the ones whose patient is told nothing: contact them. */
  readonly withoutNotice: readonly string[];
  /**
   * For a `handover`, who at the clinic each resolved appointment's notice was
   * queued for; `nobody` means the doctor has to contact the clinic. Empty for
   * the other actions, which tell the clinic nothing.
   */
  readonly clinicNotice: readonly { readonly id: string; readonly to: ClinicRecipient }[];
}

export type ClinicRecipient = 'reception' | 'hospital-admin' | 'nobody';

/**
 * The event each action publishes. Only a topic whose rule in
 * `notification-rules.ts` addresses the patient tells the patient;
 * `test/time-off-notices.e2e-spec.ts` holds `NOTIFIES_PATIENT` to those rules.
 */
export const RESOLUTION_TOPICS: Readonly<Record<ResolveTimeOffInput['action'], string>> = {
  'cancel-apology': 'appointment.cancelled',
  'reschedule-proposal': 'appointment.slots_requested',
  handover: 'appointment.handover_requested',
};
export const NOTIFIES_PATIENT: Readonly<Record<ResolveTimeOffInput['action'], boolean>> = {
  'cancel-apology': true,
  'reschedule-proposal': false,
  handover: false,
};

const CHANGED_MEANWHILE = 'changed while the resolution was in flight';

@Injectable()
export class TimeOffResolutionService {
  constructor(
    private readonly appointments: AppointmentRepository,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    @Inject(ACTIVITY_RECORDER) private readonly activity: ActivityRecorder,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
    private readonly permissions: PermissionResolver,
  ) {}

  async resolve(
    user: AuthenticatedUser,
    timeOffId: string,
    input: ResolveTimeOffInput,
  ): Promise<TimeOffResolutionResult> {
    const doctorId = await this.appointments.doctorIdForUser(user.id);
    if (doctorId === null) throw AppException.notFound('No doctor profile for this account');

    const block = await this.appointments.timeOffFor(doctorId, timeOffId);
    // Another doctor's block and a non-existent one answer the same 404.
    if (block === null) throw AppException.notFound('Time off not found');

    const impacted = await this.appointments.impactedByTimeOff(
      doctorId,
      block.startsAt,
      block.endsAt,
    );

    // The blast-radius gate, before a single message is built.
    if (impacted.length !== input.confirmedCount) {
      throw AppException.conflict(
        `The impact list changed: ${String(impacted.length)} appointment(s) are affected, ` +
          `not ${String(input.confirmedCount)}. Reload and confirm again.`,
        'blast_radius_changed',
      );
    }

    const selected =
      input.appointmentIds === undefined || input.appointmentIds.length === 0
        ? impacted
        : impacted.filter((row) => input.appointmentIds?.includes(row.publicId) === true);

    const actorName = (await this.appointments.displayNameForUser(user.id)) ?? user.publicId;
    const reason = input.reason ?? 'The doctor is unavailable at this time';

    const resolved: string[] = [];
    const skipped: { id: string; reason: string }[] = [];

    for (const row of selected) {
      // M-c: a schedule-lock timeout on one appointment is reported for
      // that row, never thrown — the rows already resolved stay audited.
      const outcome = await this.applyTo({
        row,
        action: input.action,
        actorId: user.id,
        actorName,
        reason,
      }).catch((error: unknown) => {
        if (error instanceof AppException && error.code === 'service_unavailable') {
          return "the doctor's schedule was busy; try this appointment again";
        }
        throw error;
      });

      if (outcome === null) resolved.push(row.publicId);
      else skipped.push({ id: row.publicId, reason: outcome });
    }

    // A notice needs an event that addresses the patient and an account to
    // receive it; a chart without one is ordinary (ADR-030).
    const reachable = NOTIFIES_PATIENT[input.action]
      ? await this.appointments.patientsWithAccount(selected.map((row) => row.patient.id))
      : new Set<string>();
    const patientOf = new Map(selected.map((row) => [row.publicId, row.patient.id]));
    const withoutNotice = resolved.filter((id) => !reachable.has(patientOf.get(id) ?? ''));

    const clinicNotice =
      input.action === 'handover'
        ? await this.clinicNoticeFor(selected.filter((row) => resolved.includes(row.publicId)))
        : [];

    await this.audit.record({
      action: 'appointment.time_off_resolve',
      actor: { userId: user.id, role: user.role },
      entityType: 'doctor_time_off',
      entityId: timeOffId,
      metadata: {
        resolution: input.action,
        confirmedCount: input.confirmedCount,
        resolved: resolved.length,
        skipped: skipped.length,
        withoutNotice: withoutNotice.length,
        ...(input.action === 'handover'
          ? { clinicNotTold: clinicNotice.filter((one) => one.to === 'nobody').length }
          : {}),
      },
    });

    await this.activity.record({
      userId: user.id,
      kind: 'profile',
      summary: 'Resolved the impact of a time-off block',
      detail: `${String(resolved.length)} appointment(s) ${input.action}`,
    });

    return {
      action: input.action,
      resolved,
      skipped,
      notified: resolved.length - withoutNotice.length,
      withoutNotice,
      clinicNotice,
    };
  }

  /** Who the queued handover notices are for, by the rule the fan-out applies. */
  private async clinicNoticeFor(
    rows: readonly BookRow[],
  ): Promise<TimeOffResolutionResult['clinicNotice']> {
    const desks = await this.appointments.handoverDeskOf(rows.map((row) => row.id));
    const canAct = new Map<string, boolean>();
    for (const userId of new Set([...desks.values()].flatMap((desk) => desk.receptionUserIds))) {
      canAct.set(
        userId,
        await this.permissions.can({ userId, roleCode: 'reception' }, 'appointments.reassign'),
      );
    }

    return rows.map((row) => {
      const desk = desks.get(row.id);
      if (desk?.receptionUserIds.some((userId) => canAct.get(userId) === true) === true) {
        return { id: row.publicId, to: 'reception' };
      }
      return { id: row.publicId, to: (desk?.admins ?? 0) > 0 ? 'hospital-admin' : 'nobody' };
    });
  }

  /** `null` on success, or the reason this appointment was left alone. */
  private async applyTo(input: {
    readonly row: BookRow;
    readonly action: ResolveTimeOffInput['action'];
    readonly actorId: string;
    readonly actorName: string;
    readonly reason: string;
  }): Promise<string | null> {
    const { row } = input;

    // `handover` changes nothing about the row — it announces that the
    // slot needs another doctor. The event is still written, so the
    // history says the doctor acted rather than leaving a silent gap.
    if (input.action === 'handover') {
      // D-05: the event and its announcement, one commit; under the lock, and
      // only while the appointment is as the doctor confirmed it (#449).
      const announced = await this.appointments.underAppointmentDoctorLock(row.id, async (tx) => {
        if (!(await this.appointments.isUnchanged(row, tx))) return null;
        await this.appointments.recordEvent(
          {
            appointmentId: row.id,
            action: 'NUDGED',
            actorId: input.actorId,
            actorName: input.actorName,
            reason: input.reason,
            detail: { resolution: 'handover' },
          },
          tx,
        );

        await this.publishWithin(tx, row, input.action);

        return true;
      });

      return announced === null ? CHANGED_MEANWHILE : null;
    }

    const target: AppointmentStatus =
      input.action === 'cancel-apology' ? 'CANCELLED' : 'AWAITING_PATIENT';

    if (!appointmentStatusMachine.can(row.status, target)) {
      // Reported, never forced. See the header: this is ADR-001
      // RA-001.1's open question surfacing, not a defect in the caller's
      // request, and the reason names the transition so the doctor can
      // see which rows need a different resolution.
      return (
        `${appointmentStatusToWire(row.status)} cannot become ` +
        `${appointmentStatusToWire(target)}`
      );
    }

    // D-05: the compare-and-set and its event, one commit. The
    // transaction holds the appointment's doctor schedule lock first (M1),
    // as a supersedePending transition without an outer transaction would.
    const result = await this.appointments.underAppointmentDoctorLock(row.id, async (tx) => {
      const moved = await this.appointments.transition(
        {
          appointmentId: row.id,
          from: row.status,
          to: target,
          action: target === 'CANCELLED' ? 'CANCEL' : 'RESCHEDULE',
          actorId: input.actorId,
          actorName: input.actorName,
          reason: input.reason,
          detail: { resolution: input.action },
          ...(target === 'CANCELLED' ? { cancelledReason: input.reason } : {}),
          // #71 / ADR-049: either target takes the appointment out of the
          // patient-reschedulable statuses, so a pending patient request (and
          // any clinic proposal) is superseded in this same transaction.
          supersedePending: true,
          // Reassigned since the list was read: it is another doctor's now.
          expectedDoctorId: row.doctor.id,
        },
        tx,
      );
      if (moved === null) return null;

      await this.publishWithin(tx, moved.row, input.action);

      return moved;
    });

    // Lost the compare-and-set: someone moved this row between the
    // impact list and the write. Reported, never retried — the doctor
    // confirmed a list that no longer describes this appointment.
    if (result === null) return CHANGED_MEANWHILE;

    return null;
  }

  private async publishWithin(
    tx: ScheduleTx,
    row: BookRow,
    resolution: ResolveTimeOffInput['action'],
  ): Promise<void> {
    const topic = RESOLUTION_TOPICS[resolution];
    await this.outbox.publishWithin(tx, {
      topic,
      payload: {
        appointmentId: row.publicId,
        patientId: row.patient.publicId,
        doctorId: row.doctor.id,
        resolution,
      },
      dedupeKey: `${topic}:${row.publicId}:${row.updatedAt.toISOString()}`,
    });
  }
}
