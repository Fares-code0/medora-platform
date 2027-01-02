/**
 * Patient booking, cancellation and reschedule requests (ADR-049).
 *
 * ## Which tenant context each operation runs under
 *
 * A patient request runs under the `patient` RLS scope: its own rows only.
 * That is enough for reading and cancelling its own appointments and for
 * filing or withdrawing a reschedule request (the new table's policies
 * follow the parent appointment). Two things are not:
 *
 *  - **Published slots** are organisational rows of a hospital, invisible
 *    to a patient scope. The slot reads here are trusted server-side
 *    lookups — filtered in their WHERE to the doctor and slot the caller
 *    named — and run under `system`, exactly as the patient doctor
 *    directory does (`PatientDoctorRepository`).
 *  - **The booking transaction** writes into one hospital's book: it locks
 *    that hospital's slot and the doctor's employment (the phase-21 trigger
 *    reads both `FOR UPDATE`), opens the patient's Hospital Medical Record
 *    there, and inserts the appointment. It runs under the `hospital` scope
 *    of **the slot's own hospital** — the narrowest scope in which those
 *    statements are visible — never `system`, and every statement in it is
 *    keyed to the slot and the caller's own patient row.
 *
 * ## Capacity one, enforced by the database
 *
 * The slot row is locked first, then checked for a live holder; the
 * insert is then guarded by `appointments_one_live_booking_per_slot` (and
 * the older `…_one_active_booking_per_slot`). N concurrent bookings of one
 * slot therefore produce one appointment, and every other request either
 * sees the holder after the lock or loses on the unique index.
 */

import { Inject, Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import type { AppointmentStatus, Gender } from '../../../generated/prisma/enums';
import { PrismaService, runAsSystem, runWithTenantContext, withSystemScopeStatement } from '../../../shared/database';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';

import { HospitalTimezoneResolver, type ResolvedTimezone } from '../services/hospital-timezone';
import {
  MAX_OPEN_FUTURE_APPOINTMENTS,
  PATIENT_RESCHEDULABLE,
  RESCHEDULE_REQUEST_EXPIRED_REASON,
  RESCHEDULE_REQUEST_TTL_HOURS,
  rescheduleRequestCutoff,
  type RescheduleRequestStatus,
} from '../services/patient-appointment.policy';
import { findOccupancyConflict } from '../services/slot-conflict';

import { assertUnderOpenAppointmentCap, LIVE_STATUSES } from './appointment.repository';
import { transitionPendingRequests } from './reschedule-request-transition';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The statuses that hold a published slot (mirrors the ADR-049 index). */
export const SLOT_HOLDING_STATUSES: readonly AppointmentStatus[] = [
  'PENDING',
  'SCHEDULED',
  'CONFIRMED',
  'RESCHEDULED',
  'AWAITING_PATIENT',
];

type Tx = Prisma.TransactionClient;

/** How far back an existing booking can reach into a slot: a civil day (see `SlotConflictChecker`). */
const LOOKBACK_MS = 24 * 60 * 60_000;

export interface SlotRow {
  readonly id: string;
  readonly hospitalId: string;
  readonly hospitalName: string;
  readonly doctorEmploymentId: string;
  readonly doctorId: string;
  readonly doctorDepartmentId: string | null;
  readonly startsAt: Date;
  readonly durationMin: number;
  readonly withdrawn: boolean;
  /** Doctor patient-visible, employment active, hospital active. */
  readonly bookable: boolean;
}

export interface ActionAppointmentRow {
  readonly id: string;
  readonly publicId: string;
  readonly patientId: string;
  readonly doctorId: string;
  readonly status: AppointmentStatus;
  readonly startsAt: Date;
  readonly durationMin: number;
  readonly hospitalId: string | null;
  readonly doctorEmploymentId: string | null;
  readonly publishedSlotId: string | null;
  readonly updatedAt: Date;
  readonly patient: { readonly publicId: string };
}

export interface RequestRow {
  readonly id: string;
  readonly appointmentId: string;
  readonly appointmentPublicId: string;
  /** `doctors.id` of the appointment's doctor as read (D6: the approval locks it). */
  readonly appointmentDoctorId: string;
  readonly hospitalId: string;
  readonly doctorEmploymentId: string;
  readonly requestedSlotId: string;
  readonly status: RescheduleRequestStatus;
  readonly note: string | null;
  readonly decisionReason: string | null;
  readonly createdAt: Date;
  readonly decidedAt: Date | null;
  /** The row's version — the `ETag` of ADR-055. */
  readonly updatedAt: Date;
}

export interface SlotTiming {
  readonly id: string;
  readonly startsAt: Date;
  readonly durationMin: number;
}

/** Why a booking or a move could not take the slot. */
export class SlotUnavailable extends Error {
  constructor(readonly reason: 'taken' | 'withdrawn' | 'started' | 'unbookable') {
    super(`slot ${reason}`);
  }
}

const ACTION_SELECT = {
  id: true,
  publicId: true,
  patientId: true,
  doctorId: true,
  status: true,
  startsAt: true,
  durationMin: true,
  hospitalId: true,
  doctorEmploymentId: true,
  publishedSlotId: true,
  updatedAt: true,
  patient: { select: { publicId: true } },
} as const;

const REQUEST_SELECT = {
  id: true,
  appointmentId: true,
  hospitalId: true,
  doctorEmploymentId: true,
  requestedSlotId: true,
  status: true,
  note: true,
  decisionReason: true,
  createdAt: true,
  decidedAt: true,
  updatedAt: true,
  appointment: { select: { publicId: true, doctorId: true } },
} as const;

/** The staff queue's row: a request plus the appointment it would move. */
export interface StaffRequestRow extends RequestRow {
  readonly appointment: {
    readonly startsAt: Date;
    readonly durationMin: number;
    readonly status: AppointmentStatus;
    readonly patient: {
      readonly publicId: string;
      readonly fullName: string;
      readonly mrn: string;
      readonly phone: string;
      readonly dateOfBirth: Date;
      readonly gender: Gender;
    };
    readonly doctor: { readonly id: string; readonly fullName: string };
  };
}

const STAFF_REQUEST_SELECT = {
  ...REQUEST_SELECT,
  appointment: {
    select: {
      publicId: true,
      doctorId: true,
      startsAt: true,
      durationMin: true,
      status: true,
      updatedAt: true,
      patient: {
        select: {
          publicId: true,
          fullName: true,
          mrn: true,
          phone: true,
          dateOfBirth: true,
          gender: true,
        },
      },
      doctor: { select: { id: true, fullName: true } },
    },
  },
} as const;

type RawRequest = Omit<RequestRow, 'appointmentPublicId' | 'appointmentDoctorId' | 'status'> & {
  readonly status: string;
  readonly appointment: { readonly publicId: string; readonly doctorId: string };
};

function toRequestRow(row: RawRequest): RequestRow {
  return {
    id: row.id,
    appointmentId: row.appointmentId,
    appointmentPublicId: row.appointment.publicId,
    appointmentDoctorId: row.appointment.doctorId,
    hospitalId: row.hospitalId,
    doctorEmploymentId: row.doctorEmploymentId,
    requestedSlotId: row.requestedSlotId,
    status: row.status as RescheduleRequestStatus,
    note: row.note,
    decisionReason: row.decisionReason,
    createdAt: row.createdAt,
    decidedAt: row.decidedAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Whose queue a staff caller reads (D6): a doctor's own book, or a hospital
 * desk (reception) — every request of that hospital whose appointment still
 * sits in a CURRENT employment at that hospital. Hospital admins have neither.
 */
export type StaffScope =
  | { readonly kind: 'doctor'; readonly doctorId: string }
  | { readonly kind: 'desk'; readonly hospitalId: string };

/** The WHERE every staff read, write and CAS shares, so no path is scoped differently. */
function staffRequestWhere(scope: StaffScope): Prisma.AppointmentRescheduleRequestWhereInput {
  return scope.kind === 'doctor'
    ? { appointment: { doctorId: scope.doctorId, deletedAt: null, doctorEmployment: { is: { endedAt: null } } } }
    : {
        hospitalId: scope.hospitalId,
        appointment: {
          hospitalId: scope.hospitalId,
          deletedAt: null,
          doctorEmployment: { is: { endedAt: null, hospitalId: scope.hospitalId } },
        },
      };
}

/** What a lapsed pending request becomes: superseded, reason `expired` (no `expired` status, no migration). */
function expiredData(now: Date): Prisma.AppointmentRescheduleRequestUpdateManyMutationInput {
  return { status: 'superseded', decisionReason: RESCHEDULE_REQUEST_EXPIRED_REASON, decidedAt: now };
}

interface DeadSlot {
  readonly startsAt: Date;
  readonly withdrawnAt: Date | null;
}

/**
 * #83: what the sweep WOULD store for a pending request, derived at read
 * time so no GET writes. `null` when the request is still answerable.
 * `decidedAt` is the instant it became unanswerable, not the time of the read.
 */
export function staleOutcome(
  row: { readonly status: string; readonly createdAt: Date },
  appointment: { readonly startsAt: Date; readonly status: AppointmentStatus; readonly updatedAt: Date },
  slot: DeadSlot | undefined,
  now: Date,
): { readonly decisionReason: string | null; readonly decidedAt: Date } | null {
  if (row.status !== 'pending') return null;
  const lapsed = row.createdAt.getTime() <= rescheduleRequestCutoff(now).getTime();
  const started = appointment.startsAt.getTime() <= now.getTime();
  const movable = PATIENT_RESCHEDULABLE.includes(appointment.status);
  if (!lapsed && slot === undefined && !started && movable) return null;
  if (lapsed) {
    return {
      decisionReason: RESCHEDULE_REQUEST_EXPIRED_REASON,
      decidedAt: new Date(row.createdAt.getTime() + RESCHEDULE_REQUEST_TTL_HOURS * 3_600_000),
    };
  }
  const instants = [
    slot?.withdrawnAt ?? null,
    slot === undefined ? null : slot.startsAt,
    started ? appointment.startsAt : null,
    movable ? null : appointment.updatedAt,
  ].filter((at): at is Date => at !== null);
  return { decisionReason: null, decidedAt: new Date(Math.min(...instants.map((at) => at.getTime()))) };
}

/** The sweep's per-run bound on each of its two passes. */
const SWEEP_BATCH = 500;

@Injectable()
export class PatientBookingRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly zones: HospitalTimezoneResolver,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  /**
   * #75 / ADR-061 §2 item 4: pending → expired / superseded, with the
   * patient's in-app notice in the same transaction, once per request.
   */
  private retirePending(
    tx: Tx,
    where: Prisma.AppointmentRescheduleRequestWhereInput,
    kind: 'expired' | 'superseded',
    now: Date,
  ): Promise<number> {
    return transitionPendingRequests(
      tx,
      this.outbox,
      where,
      kind === 'expired' ? expiredData(now) : { status: 'superseded', decidedAt: now },
      `appointment.reschedule_request.${kind}`,
    );
  }

  // ── Lookups that decide, under `system` (see header) ─────────────────

  /** One published slot with everything bookability depends on. */
  async slot(slotId: string): Promise<SlotRow | null> {
    if (!UUID.test(slotId)) return null;

    const row = await runAsSystem(
      async () =>
        await this.prisma.publishedSlot.findUnique({
          where: { id: slotId },
          select: {
            id: true,
            hospitalId: true,
            doctorEmploymentId: true,
            startsAt: true,
            durationMinutes: true,
            withdrawnAt: true,
            hospital: { select: { name: true, status: true, deletedAt: true } },
            employment: {
              select: {
                doctorId: true,
                endedAt: true,
                doctor: {
                  select: {
                    departmentId: true,
                    verificationStatus: true,
                    practiceStatus: true,
                    deletedAt: true,
                  },
                },
              },
            },
          },
        }),
    );
    if (row === null) return null;

    const doctor = row.employment.doctor;
    return {
      id: row.id,
      hospitalId: row.hospitalId,
      hospitalName: row.hospital.name,
      doctorEmploymentId: row.doctorEmploymentId,
      doctorId: row.employment.doctorId,
      doctorDepartmentId: doctor.departmentId,
      startsAt: row.startsAt,
      durationMin: row.durationMinutes,
      withdrawn: row.withdrawnAt !== null,
      bookable:
        row.employment.endedAt === null &&
        row.hospital.status === 'ACTIVE' &&
        row.hospital.deletedAt === null &&
        doctor.deletedAt === null &&
        doctor.verificationStatus === 'VERIFIED' &&
        doctor.practiceStatus === 'ACTIVE',
    };
  }

  /**
   * A doctor's bookable slots in a window: published, not withdrawn, in
   * the future, not held by a live booking, under an active employment at
   * an active hospital, for a patient-visible doctor — and (#76) clear of
   * the doctor's time off and of every other live appointment of the
   * doctor (an off-grid booking not attached to the slot), widened by the
   * doctor's `bufferMin` (ADR-005 §4 rule 4). Those two use the scheduling
   * code's own rule (`findOccupancyConflict`, which slot publishing runs)
   * over the data `SlotConflictChecker.findOccupancy` reads, as the
   * discovery `nextSlots` does; only times are read, never an appointment's
   * identity beyond the rule's input. Booking applies the same buffer
   * (`assertSlotFree`), so the listing offers exactly what booking accepts.
   */
  async bookableSlots(
    doctorId: string,
    from: Date,
    to: Date,
  ): Promise<readonly { id: string; startsAt: Date; durationMin: number; hospital: { id: string; name: string; timezone: string } }[]> {
    if (!UUID.test(doctorId)) return [];

    const rows = await runAsSystem(
      async () =>
        await this.prisma.publishedSlot.findMany({
          where: {
            withdrawnAt: null,
            startsAt: { gte: from, lte: to },
            hospital: { is: { status: 'ACTIVE', deletedAt: null } },
            employment: {
              is: {
                doctorId,
                endedAt: null,
                doctor: {
                  is: { deletedAt: null, verificationStatus: 'VERIFIED', practiceStatus: 'ACTIVE' },
                },
              },
            },
            appointments: { none: { status: { in: [...SLOT_HOLDING_STATUSES] } } },
          },
          select: {
            id: true,
            startsAt: true,
            durationMinutes: true,
            hospital: { select: { id: true, name: true, timezone: true } },
            employment: { select: { doctor: { select: { bufferMin: true } } } },
          },
          orderBy: { startsAt: 'asc' },
          take: 500,
        }),
    );
    if (rows.length === 0) return [];

    const bufferMin = Math.max(0, ...rows.map((row) => row.employment.doctor.bufferMin));
    const first = Math.min(...rows.map((row) => row.startsAt.getTime()));
    const last = Math.max(...rows.map((row) => row.startsAt.getTime() + row.durationMinutes * 60_000));
    const windowFrom = new Date(first - bufferMin * 60_000 - LOOKBACK_MS);
    const windowTo = new Date(last + bufferMin * 60_000);

    const [timeOff, booked] = await runAsSystem(
      async () =>
        await Promise.all([
          this.prisma.doctorTimeOff.findMany({
            where: { doctorId, startsAt: { lt: windowTo }, endsAt: { gt: windowFrom } },
            select: { startsAt: true, endsAt: true },
          }),
          this.prisma.appointment.findMany({
            where: {
              deletedAt: null,
              doctorId,
              status: { in: [...LIVE_STATUSES] },
              startsAt: { gte: windowFrom, lt: windowTo },
            },
            select: { publicId: true, startsAt: true, durationMin: true },
          }),
        ]),
    );

    // D8: the zone rules and payloads agree on is the resolver's; an unusable
    // stored zone is its platform fallback here too (and never throws Intl).
    const zones = await this.zones.forHospitals(rows.map((row) => row.hospital.id));
    const zoneOf = (hospitalId: string): string => (zones.get(hospitalId) as ResolvedTimezone).timeZone;

    const free = rows.filter((row) => {
      const conflict = findOccupancyConflict({
        candidate: { startsAt: row.startsAt, durationMin: row.durationMinutes },
        timeZone: zoneOf(row.hospital.id),
        bufferMin: row.employment.doctor.bufferMin,
        timeOff,
        booked,
      });
      // Only the occupancy rules decide, as in discovery's `nextSlots`.
      return conflict?.rule !== 'inside-time-off' && conflict?.rule !== 'overlapping-appointment';
    });

    return free.map((row) => ({
      id: row.id,
      startsAt: row.startsAt,
      durationMin: row.durationMinutes,
      hospital: {
        id: row.hospital.id,
        name: row.hospital.name,
        timezone: zoneOf(row.hospital.id),
      },
    }));
  }

  /** The timing of several slots, for request views. */
  async slotTimings(slotIds: readonly string[]): Promise<ReadonlyMap<string, SlotTiming>> {
    if (slotIds.length === 0) return new Map();
    const rows = await runAsSystem(
      async () =>
        await this.prisma.publishedSlot.findMany({
          where: { id: { in: [...new Set(slotIds)] } },
          select: { id: true, startsAt: true, durationMinutes: true },
        }),
    );
    return new Map(rows.map((row) => [row.id, { id: row.id, startsAt: row.startsAt, durationMin: row.durationMinutes }]));
  }

  /** Whether a slot is held by a live booking other than `exceptAppointmentId`. */
  async slotHeld(slotId: string, exceptAppointmentId?: string): Promise<boolean> {
    const holder = await runAsSystem(
      async () =>
        await this.prisma.appointment.findFirst({
          where: {
            publishedSlotId: slotId,
            status: { in: [...SLOT_HOLDING_STATUSES] },
            ...(exceptAppointmentId === undefined ? {} : { NOT: { id: exceptAppointmentId } }),
          },
          select: { id: true },
        }),
    );
    return holder !== null;
  }

  /** Active visit types, in catalogue order. */
  async visitTypes(): Promise<readonly { id: string; name: string; defaultDurationMin: number | null }[]> {
    return this.prisma.db.visitType.findMany({
      where: { active: true },
      select: { id: true, name: true, defaultDurationMin: true },
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
    });
  }

  /** An active visit type by id, or the catalogue's default (`CONSULT`). */
  async visitTypeId(id: string | undefined): Promise<string | null> {
    const row = await this.prisma.db.visitType.findFirst({
      where: id === undefined ? { code: 'CONSULT', active: true } : { id, active: true },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  /** The patient's row id behind a `PT-…` handle, and the account's display name. */
  async patient(publicId: string, userId: string): Promise<{ id: string; actorName: string } | null> {
    const [patient, user] = await Promise.all([
      this.prisma.db.patient.findFirst({ where: { publicId }, select: { id: true } }),
      UUID.test(userId)
        ? this.prisma.db.user.findUnique({ where: { id: userId }, select: { displayName: true, publicId: true } })
        : Promise.resolve(null),
    ]);
    if (patient === null) return null;
    return { id: patient.id, actorName: user?.displayName ?? user?.publicId ?? 'Patient' };
  }

  /**
   * OD-14: an insured patient (an active, unexpired `patient_insurance`)
   * may book only where the hospital covers that provider today. Returns
   * `null` for an uninsured patient (no check), else whether it is covered.
   */
  async insuranceCovered(patientId: string, hospitalId: string, today: Date): Promise<boolean | null> {
    return runAsSystem(async () => {
      const insurance = await this.prisma.patientInsurance.findFirst({
        where: {
          patientId,
          isActive: true,
          deletedAt: null,
          OR: [{ validUntil: null }, { validUntil: { gte: today } }],
        },
        select: { providerId: true },
      });
      if (insurance === null) return null;

      const coverage = await this.prisma.hospitalInsuranceCoverage.findFirst({
        where: {
          hospitalId,
          providerId: insurance.providerId,
          active: true,
          AND: [
            { OR: [{ startsOn: null }, { startsOn: { lte: today } }] },
            { OR: [{ endsOn: null }, { endsOn: { gte: today } }] },
          ],
        },
        select: { id: true },
      });
      return coverage !== null;
    });
  }

  // ── Booking ──────────────────────────────────────────────────────────

  /**
   * Books `slot` for the patient: one transaction under the slot hospital's
   * scope (see header). Throws `SlotUnavailable` when the slot cannot be
   * taken; a lost race on the unique index surfaces as Prisma's P2002.
   */
  async book(
    input: {
      readonly slot: SlotRow;
      readonly patientId: string;
      readonly userId: string;
      readonly actorName: string;
      readonly visitTypeId: string;
      readonly reason: string;
      readonly notes: string | null;
    },
    /**
     * D-05 / D-06: work that must commit with the booking — the outbox
     * event and the Idempotency-Key marker — run last, inside it.
     */
    within?: (tx: Tx, booked: { appointmentId: string; publicId: string }) => Promise<void>,
  ): Promise<{ appointmentId: string; publicId: string; hospitalCreated: boolean }> {
    const { slot } = input;

    return runWithTenantContext(
      { scope: 'hospital', hospitalId: slot.hospitalId, userId: input.userId, patientId: input.patientId },
      async () =>
        await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT set_config('lock_timeout', '5000', true)`;
            // BE-1's per-doctor lock, taken first, so a doctor-side booking
            // and this one serialise on the same row.
            await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${slot.doctorId}::uuid FOR NO KEY UPDATE`;
            // D1: then the patient's lock (doctor → patient), and the cap.
            await assertUnderOpenAppointmentCap(tx, input.patientId, MAX_OPEN_FUTURE_APPOINTMENTS);
            await this.lockSlot(tx, slot.id, slot.doctorEmploymentId);
            await this.assertSlotFree(tx, slot);
            await this.assertNoTimeOff(tx, slot);

            // The patient's record at this hospital: a new one, or the one
            // the hospital had removed, opened again (DR-03). A record that is
            // open is left as it is and comes back from the read below.
            const opened = await tx.$queryRaw<{ id: string; isNew: boolean }[]>`
              INSERT INTO hospital_medical_records AS h (patient_id, hospital_id, updated_at)
              VALUES (${input.patientId}::uuid, ${slot.hospitalId}::uuid, now())
              ON CONFLICT (patient_id, hospital_id) DO UPDATE SET deleted_at = NULL, updated_at = now()
                WHERE h.deleted_at IS NOT NULL
              RETURNING h.id::text AS id, (h.xmax = 0) AS "isNew"`;
            const hospitalCreated = opened[0]?.isNew === true;
            if (opened[0]?.isNew === false) {
              // `DISCHARGED` was the removal's. The hospital's own risk level
              // stays, and no doctor gets the patient back without an act.
              await tx.hospitalPatientState.updateMany({
                where: { patientId: input.patientId, hospitalId: slot.hospitalId, status: 'DISCHARGED' },
                data: { status: 'ACTIVE' },
              });
            }
            const record =
              opened[0] ??
              (await tx.hospitalMedicalRecord.findUniqueOrThrow({
                where: { patientId_hospitalId: { patientId: input.patientId, hospitalId: slot.hospitalId } },
                select: { id: true },
              }));

            const sequence = await tx.$queryRaw<{ value: bigint }[]>`
              SELECT nextval('appointment_reference_seq') AS value`;
            const publicId = `APT-${String(sequence[0]?.value ?? 3000)}`;

            const created = await tx.appointment.create({
              data: {
                publicId,
                patientId: input.patientId,
                doctorId: slot.doctorId,
                departmentId: slot.doctorDepartmentId,
                visitTypeId: input.visitTypeId,
                startsAt: slot.startsAt,
                durationMin: slot.durationMin,
                status: 'PENDING',
                reason: input.reason,
                notes: input.notes,
                isNewPatient: hospitalCreated,
                hospitalId: slot.hospitalId,
                hospitalMedicalRecordId: record.id,
                doctorEmploymentId: slot.doctorEmploymentId,
                publishedSlotId: slot.id,
                ...(UUID.test(input.userId) ? { createdBy: input.userId } : {}),
              },
              select: { id: true, publicId: true },
            });

            await tx.appointmentEvent.create({
              data: {
                appointmentId: created.id,
                action: 'CREATED',
                toStatus: 'PENDING',
                ...(UUID.test(input.userId) ? { actorId: input.userId } : {}),
                actorName: input.actorName,
              },
            });

            if (within !== undefined) await within(tx, { appointmentId: created.id, publicId: created.publicId });

            return { appointmentId: created.id, publicId: created.publicId, hospitalCreated };
          },
          { maxWait: 5_000, timeout: 15_000 },
        ),
    );
  }

  /** Locks the slot row and re-reads it; refuses a withdrawn or started slot. */
  private async lockSlot(tx: Tx, slotId: string, employmentId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ withdrawn: boolean; started: boolean }[]>`
      SELECT withdrawn_at IS NOT NULL AS withdrawn, starts_at <= now() AS started
        FROM published_slots
       WHERE id = ${slotId}::uuid AND doctor_employment_id = ${employmentId}::uuid
       FOR UPDATE`;
    const row = rows[0];
    if (row === undefined) throw new SlotUnavailable('unbookable');
    if (row.withdrawn) throw new SlotUnavailable('withdrawn');
    if (row.started) throw new SlotUnavailable('started');
  }

  /**
   * Under the doctor and slot locks: no live booking holds the slot, and no
   * live booking of the doctor (a doctor-side booking made outside the
   * published grid included) comes within the doctor's `bufferMin` of its
   * interval — ADR-005 §4 rule 4, as `findOccupancyConflict` reads it: the
   * existing booking is widened on both sides, so a zero buffer is a plain
   * overlap and touching the widened edge is no conflict.
   *
   * The buffer is the doctor's configured value, read here under the
   * doctor's lock, so a booking or approval cannot race a concurrent one on
   * a stale value. Booking and approval both come through here. The rule is
   * `findOccupancyConflict`'s rule 4, the same one listing and discovery
   * apply.
   */
  private async assertSlotFree(tx: Tx, slot: SlotRow, exceptAppointmentId?: string): Promise<void> {
    const except = exceptAppointmentId ?? '00000000-0000-0000-0000-000000000000';

    // The slot itself: held by a live booking (any hospital's slot is its
    // own hospital's, so the transaction's scope sees its holder).
    const holders = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM appointments
       WHERE id <> ${except}::uuid
         AND deleted_at IS NULL
         AND status::text IN ('pending', 'scheduled', 'confirmed', 'rescheduled', 'awaiting-patient')
         AND published_slot_id = ${slot.id}::uuid
       LIMIT 1`;
    if (holders.length > 0) throw new SlotUnavailable('taken');

    // The doctor's buffer, under the doctor lock this transaction holds.
    const doctor = await tx.doctor.findUnique({
      where: { id: slot.doctorId },
      select: { bufferMin: true },
    });
    const bufferMs = Math.max(0, doctor?.bufferMin ?? 0) * 60_000;
    const start = slot.startsAt.getTime();
    const end = start + slot.durationMin * 60_000;

    // Every live appointment of the doctor near the slot — at every hospital
    // (review MEDIUM 1: the booking's hospital scope would hide the doctor's
    // appointments elsewhere). Read under `system`, keyed to this doctor and
    // window, times only: every writer of the doctor's schedule holds the
    // doctor lock this transaction holds, so the committed rows are the whole
    // picture. On this transaction's own connection (#281): a second pooled
    // connection would wait on the bookings queued behind this lock.
    const nearby = await withSystemScopeStatement(tx, () =>
      tx.appointment.findMany({
        where: {
          deletedAt: null,
          doctorId: slot.doctorId,
          status: { in: [...LIVE_STATUSES] },
          startsAt: { gte: new Date(start - bufferMs - LOOKBACK_MS), lt: new Date(end + bufferMs) },
          ...(exceptAppointmentId === undefined ? {} : { NOT: { id: exceptAppointmentId } }),
        },
        select: { startsAt: true, durationMin: true },
      }),
    );
    const clash = nearby.some((other) => {
      const otherStart = other.startsAt.getTime() - bufferMs;
      const otherEnd = other.startsAt.getTime() + other.durationMin * 60_000 + bufferMs;
      return start < otherEnd && otherStart < end;
    });
    if (clash) throw new SlotUnavailable('taken');
  }

  /**
   * #76: the slot does not intersect the doctor's time off (ADR-005 §4
   * rule 3, as `findOccupancyConflict` reads it: no buffer for time off).
   *
   * Called under the doctor's lock, after the slot lock. Time off belongs
   * to the doctor, not to one hospital, so it is read under `system` —
   * keyed to this doctor and interval, answering only yes or no — rather
   * than in the booking transaction's hospital scope, which would hide a
   * block recorded at the doctor's other hospital. On the booking
   * transaction's own connection, as `assertSlotFree`'s read (#281).
   */
  private async assertNoTimeOff(tx: Tx, slot: SlotRow): Promise<void> {
    const end = new Date(slot.startsAt.getTime() + slot.durationMin * 60_000);
    const block = await withSystemScopeStatement(tx, () =>
      tx.doctorTimeOff.findFirst({
        where: { doctorId: slot.doctorId, startsAt: { lt: end }, endsAt: { gt: slot.startsAt } },
        select: { id: true },
      }),
    );
    if (block !== null) throw new SlotUnavailable('taken');
  }

  // ── The caller's own appointment ──────────────────────────────────────

  /** One appointment, scoped to its owner in the WHERE. */
  ownAppointment(patientPublicId: string, appointmentPublicId: string): Promise<ActionAppointmentRow | null> {
    return this.prisma.db.appointment.findFirst({
      where: { publicId: appointmentPublicId, patient: { publicId: patientPublicId } },
      select: ACTION_SELECT,
    });
  }

  /**
   * Patient cancellation: compare-and-set the status, write the event, and
   * supersede a pending reschedule request — one transaction.
   */
  async cancel(
    input: {
      readonly appointment: ActionAppointmentRow;
      readonly userId: string;
      readonly actorName: string;
      readonly cancelledReason: string;
      readonly reasonCode: string;
    },
    /** D-05: the outbox event, in the cancellation's commit. */
    within?: (tx: Tx) => Promise<void>,
  ): Promise<boolean> {
    const { appointment } = input;
    return this.prisma.$transaction(async (tx) => {
      // H1: the doctor's schedule lock first, as approval takes it before
      // the request and the appointment. This cancel writes the appointment
      // and then the request; without the lock the two could deadlock.
      await tx.$queryRaw`SELECT set_config('lock_timeout', '5000', true)`;
      await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${appointment.doctorId}::uuid FOR NO KEY UPDATE`;
      const updated = await tx.appointment.updateMany({
        where: {
          id: appointment.id,
          deletedAt: null,
          status: appointment.status,
          // Still this doctor's: a reassignment meanwhile is a lost race.
          doctorId: appointment.doctorId,
          startsAt: { gt: new Date() },
        },
        data: {
          status: 'CANCELLED',
          cancelledReason: input.cancelledReason,
          ...(UUID.test(input.userId) ? { updatedBy: input.userId } : {}),
        },
      });
      if (updated.count === 0) return false;

      await tx.appointmentEvent.create({
        data: {
          appointmentId: appointment.id,
          action: 'CANCEL',
          fromStatus: appointment.status,
          toStatus: 'CANCELLED',
          ...(UUID.test(input.userId) ? { actorId: input.userId } : {}),
          actorName: input.actorName,
          reason: input.cancelledReason,
          detail: { by: 'patient', reasonCode: input.reasonCode },
        },
      });

      await this.retirePending(tx, { appointmentId: appointment.id }, 'superseded', new Date());
      // The clinic's outstanding proposal, if any, is moot as well.
      await tx.appointmentRescheduleProposal.updateMany({
        where: { appointmentId: appointment.id, status: 'pending' },
        data: { status: 'expired' },
      });
      if (within !== undefined) await within(tx);
      return true;
    }, { maxWait: 5_000, timeout: 15_000 });
  }

  // ── Reschedule requests ───────────────────────────────────────────────

  async hasPendingRequest(appointmentId: string): Promise<boolean> {
    const row = await this.prisma.db.appointmentRescheduleRequest.findFirst({
      where: { appointmentId, status: 'pending' },
      select: { id: true },
    });
    return row !== null;
  }

  /** Files a request; a second pending one loses on the partial unique index (P2002). */
  async createRequest(
    input: {
      readonly appointmentId: string;
      readonly hospitalId: string;
      readonly doctorEmploymentId: string;
      readonly slotId: string;
      readonly userId: string;
      readonly note: string | null;
    },
    /** D-05 / D-06: the outbox event and the Idempotency-Key result, in the insert's commit. */
    within?: (tx: Tx, created: RequestRow) => Promise<void>,
  ): Promise<RequestRow> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      // D7: a lapsed pending row for this appointment is expired first, in
      // the same transaction, so the one-pending index never blocks a new
      // request behind a request nobody can answer any more.
      await this.retirePending(
        tx,
        { appointmentId: input.appointmentId, createdAt: { lte: rescheduleRequestCutoff(now) } },
        'expired',
        now,
      );
      const row = toRequestRow(
        await tx.appointmentRescheduleRequest.create({
          data: {
            appointmentId: input.appointmentId,
            hospitalId: input.hospitalId,
            doctorEmploymentId: input.doctorEmploymentId,
            requestedSlotId: input.slotId,
            note: input.note,
            ...(UUID.test(input.userId) ? { requestedBy: input.userId } : {}),
          },
          select: REQUEST_SELECT,
        }),
      );
      if (within !== undefined) await within(tx, row);
      return row;
    });
  }

  /**
   * Retires pending requests that can no longer be answered — lazily, before
   * they are read, and (via `sweepRequests`) on a schedule:
   *
   *  - D7: filed 48 hours ago or more → `superseded`, reason `expired`;
   *  - their appointment has started or left the reschedulable statuses, or
   *    (#74) their requested slot has started or been withdrawn → `superseded`.
   *
   * Always scoped: the caller's own appointments or — for the schedule only —
   * everything under `system`, in a bounded batch. The staff queue's GET
   * never calls this (#83): it reads staleness (`staffRequestsPage`) and the
   * sweep does the write. Every row it retires is announced to the patient
   * once, in the same transaction (#75).
   * Idempotent (compare-and-set on `status = 'pending'`). Returns how many
   * rows it retired. Correctness never depends on this being called: the
   * approve / reject / create paths check the same facts transactionally.
   */
  async supersedeStale(
    where:
      | { readonly appointmentIds: readonly string[] }
      | { readonly all: true; readonly limit?: number; readonly requestIds?: readonly string[] },
  ): Promise<{ readonly expired: number; readonly superseded: number }> {
    if ('all' in where) {
      return runAsSystem(
        async () =>
          await this.retire(
            { status: 'pending', ...(where.requestIds === undefined ? {} : { id: { in: [...where.requestIds] } }) },
            where.limit ?? SWEEP_BATCH,
          ),
      );
    }
    if (where.appointmentIds.length === 0) return { expired: 0, superseded: 0 };
    return this.retire({ status: 'pending', appointmentId: { in: [...where.appointmentIds] } }, null);
  }

  /** `supersedeStale` over one scope; `limit` bounds the rows touched (the sweep). */
  private async retire(
    scope: Prisma.AppointmentRescheduleRequestWhereInput,
    limit: number | null,
  ): Promise<{ readonly expired: number; readonly superseded: number }> {
    const now = new Date();
    const requests = this.prisma.db.appointmentRescheduleRequest;

    // Bounded runs read their candidates first; unbounded (own-scope) runs
    // keep the scope itself as the WHERE. Candidates are chosen by the
    // staleness predicate itself (not "the oldest N pending"), so live young
    // requests can never crowd out a stale row behind them.
    let bound = scope;
    if (limit !== null) {
      const ids = await requests.findMany({
        where: {
          AND: [
            scope,
            {
              OR: [
                { createdAt: { lte: rescheduleRequestCutoff(now) } },
                { requestedSlot: { OR: [{ startsAt: { lte: now } }, { withdrawnAt: { not: null } }] } },
                {
                  appointment: {
                    OR: [{ startsAt: { lte: now } }, { status: { notIn: [...PATIENT_RESCHEDULABLE] } }],
                  },
                },
              ],
            },
          ],
        },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
      if (ids.length === 0) return { expired: 0, superseded: 0 };
      bound = { id: { in: ids.map((row) => row.id) }, status: 'pending' };
    }

    // #75: each pass is one transaction that locks the rows it retires and
    // writes the patient's notice with them, so a row is announced once.
    const expired = await this.prisma.$transaction(
      (tx) =>
        this.retirePending(tx, { AND: [bound, { createdAt: { lte: rescheduleRequestCutoff(now) } }] }, 'expired', now),
      { maxWait: 5_000, timeout: 15_000 },
    );

    const pending = await requests.findMany({ where: { AND: [bound, { status: 'pending' }] }, select: { requestedSlotId: true } });
    if (pending.length === 0) return { expired, superseded: 0 };

    const deadSlots = await this.deadSlots(
      pending.map((row) => row.requestedSlotId),
      now,
    );

    const superseded = await this.prisma.$transaction(
      (tx) =>
      this.retirePending(
        tx,
        {
          AND: [
            bound,
            {
              OR: [
                ...(deadSlots.size === 0 ? [] : [{ requestedSlotId: { in: [...deadSlots.keys()] } }]),
                {
                  appointment: {
                    OR: [{ startsAt: { lte: now } }, { status: { notIn: [...PATIENT_RESCHEDULABLE] } }],
                  },
                },
              ],
            },
          ],
        },
        'superseded',
        now,
      ),
  { maxWait: 5_000, timeout: 15_000 },
    );
    return { expired, superseded };
  }

  /** Among `slotIds`, the slots that started or were withdrawn (a `system` lookup: staff and patients cannot all read slots). */
  private async deadSlots(
    slotIds: readonly string[],
    now: Date,
  ): Promise<ReadonlyMap<string, DeadSlot>> {
    const ids = [...new Set(slotIds)];
    if (ids.length === 0) return new Map();
    const rows = await runAsSystem(
      async () =>
        await this.prisma.publishedSlot.findMany({
          where: { id: { in: ids }, OR: [{ startsAt: { lte: now } }, { withdrawnAt: { not: null } }] },
          select: { id: true, startsAt: true, withdrawnAt: true },
        }),
    );
    return new Map(rows.map((row) => [row.id, { startsAt: row.startsAt, withdrawnAt: row.withdrawnAt }]));
  }

  /**
   * The schedule's entry (D7): every pending request that lapsed or can no
   * longer move, across hospitals, in a bounded batch. Idempotent; a second
   * run finds nothing the first retired.
   */
  sweepRequests(
    limit: number = SWEEP_BATCH,
    /** Restricts the sweep to these requests; the job never passes it (tests that share a database do). */
    only?: readonly string[],
  ): Promise<{ readonly expired: number; readonly superseded: number }> {
    return this.supersedeStale({ all: true, limit, ...(only === undefined ? {} : { requestIds: only }) });
  }

  /** pending → superseded (`expired`), only if it has lapsed; whether it did. */
  async expireIfLapsed(requestId: string, now: Date = new Date()): Promise<boolean> {
    const count = await this.prisma.$transaction(
      (tx) => this.retirePending(tx, { id: requestId, createdAt: { lte: rescheduleRequestCutoff(now) } }, 'expired', now),
      { maxWait: 5_000, timeout: 15_000 },
    );
    return count > 0;
  }

  /**
   * #83: the appointment's requests as the sweep will store them — a pure
   * read. A stale pending row is presented `superseded` (see `staleOutcome`).
   */
  async requestsFor(appointmentId: string): Promise<readonly RequestRow[]> {
    const rows = await this.prisma.db.appointmentRescheduleRequest.findMany({
      where: { appointmentId },
      select: REQUEST_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return this.presentStale(rows.map(toRequestRow));
  }

  /** Applies `staleOutcome` to the pending rows among `rows` (reads only). */
  private async presentStale(rows: readonly RequestRow[]): Promise<RequestRow[]> {
    const pending = rows.filter((row) => row.status === 'pending');
    if (pending.length === 0) return [...rows];
    const now = new Date();
    const appointments = await this.prisma.db.appointment.findMany({
      where: { id: { in: [...new Set(pending.map((row) => row.appointmentId))] } },
      select: { id: true, startsAt: true, status: true, updatedAt: true },
    });
    const byId = new Map(appointments.map((appointment) => [appointment.id, appointment]));
    const dead = await this.deadSlots(
      pending.map((row) => row.requestedSlotId),
      now,
    );
    return rows.map((row) => {
      const appointment = byId.get(row.appointmentId);
      const stale =
        appointment === undefined ? null : staleOutcome(row, appointment, dead.get(row.requestedSlotId), now);
      return stale === null ? row : { ...row, status: 'superseded' as const, ...stale };
    });
  }

  /** The answerable pending request of an appointment: `null` when none, or when it is stale. A pure read. */
  async openRequestFor(appointmentId: string): Promise<RequestRow | null> {
    const row = await this.pendingRequestFor(appointmentId);
    if (row === null) return null;
    const [presented] = await this.presentStale([row]);
    return presented?.status === 'pending' ? presented : null;
  }

  async pendingRequestFor(appointmentId: string): Promise<RequestRow | null> {
    const row = await this.prisma.db.appointmentRescheduleRequest.findFirst({
      where: { appointmentId, status: 'pending' },
      select: REQUEST_SELECT,
    });
    return row === null ? null : toRequestRow(row);
  }

  /** A request of the caller's own, scoped in the WHERE. */
  async ownRequest(patientPublicId: string, requestId: string): Promise<RequestRow | null> {
    if (!UUID.test(requestId)) return null;
    const row = await this.prisma.db.appointmentRescheduleRequest.findFirst({
      where: { id: requestId, appointment: { patient: { publicId: patientPublicId } } },
      select: REQUEST_SELECT,
    });
    return row === null ? null : toRequestRow(row);
  }

  /** pending → withdrawn, compare-and-set. */
  async withdraw(requestId: string): Promise<RequestRow | null> {
    const updated = await this.prisma.db.appointmentRescheduleRequest.updateMany({
      // D7: a lapsed request is expired, not withdrawable.
      where: { id: requestId, status: 'pending', createdAt: { gt: rescheduleRequestCutoff(new Date()) } },
      data: { status: 'withdrawn', decidedAt: new Date() },
    });
    if (updated.count === 0) return null;
    const row = await this.prisma.db.appointmentRescheduleRequest.findUniqueOrThrow({
      where: { id: requestId },
      select: REQUEST_SELECT,
    });
    return toRequestRow(row);
  }

  // ── Staff side ────────────────────────────────────────────────────────

  /**
   * The staff queue (D6): requests in the caller's scope — a doctor's own
   * book, or a hospital desk — by status, newest first, one page. Carries the
   * appointment, its patient and doctor so the queue needs no second lookup
   * per row. The scope is the same WHERE as `requestForScope`, so a request
   * outside it is simply absent.
   */
  async staffRequestsPage(
    scope: StaffScope,
    status: RescheduleRequestStatus,
    page: number,
    pageSize: number,
  ): Promise<{ readonly rows: readonly StaffRequestRow[]; readonly totalItems: number }> {
    const now = new Date();
    const scoped = staffRequestWhere(scope);
    // #83: a pure read. A pending request the sweep has not retired yet is
    // listed as the sweep will store it (`superseded`; reason `expired` once
    // 48 hours old), never written here. Staleness is the same predicate
    // `retire` applies; the slot facts come from a `system` lookup because a
    // desk cannot read every doctor's slots.
    let where: Prisma.AppointmentRescheduleRequestWhereInput = { status, ...scoped };
    let deadSlots: ReadonlyMap<string, DeadSlot> = new Map();
    if (status === 'pending' || status === 'superseded') {
      // Only requests younger than the 48h cutoff need the slot lookup: a
      // lapsed one is stale by age alone (`createdAt <= cutoff` is the first
      // branch of `stale` below) and `staleOutcome` reports `expired` before
      // it ever reads the slot. Excluding them (`createdAt > cutoff`, the
      // exact complement) changes no result and bounds the read to the
      // live, un-swept window instead of every pending row in scope.
      const pending = await this.prisma.db.appointmentRescheduleRequest.findMany({
        where: { status: 'pending', ...scoped, createdAt: { gt: rescheduleRequestCutoff(now) } },
        select: { requestedSlotId: true },
      });
      deadSlots = await this.deadSlots(
        pending.map((row) => row.requestedSlotId),
        now,
      );
      const stale: Prisma.AppointmentRescheduleRequestWhereInput = {
        OR: [
          { createdAt: { lte: rescheduleRequestCutoff(now) } },
          ...(deadSlots.size === 0 ? [] : [{ requestedSlotId: { in: [...deadSlots.keys()] } }]),
          { appointment: { OR: [{ startsAt: { lte: now } }, { status: { notIn: [...PATIENT_RESCHEDULABLE] } }] } },
        ],
      };
      where =
        status === 'pending'
          ? { status: 'pending', ...scoped, NOT: stale }
          : { ...scoped, OR: [{ status: 'superseded' }, { AND: [{ status: 'pending' }, stale] }] };
    }
    const [rows, totalItems] = await Promise.all([
      this.prisma.db.appointmentRescheduleRequest.findMany({
        where,
        select: STAFF_REQUEST_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.appointmentRescheduleRequest.count({ where }),
    ]);
    return {
      rows: rows.map((row) => {
        const base = toRequestRow(row);
        const stale = staleOutcome(row, row.appointment, deadSlots.get(row.requestedSlotId), now);
        return {
          ...(stale === null ? base : { ...base, status: 'superseded' as const, ...stale }),
          appointment: {
            startsAt: row.appointment.startsAt,
            durationMin: row.appointment.durationMin,
            status: row.appointment.status,
            patient: row.appointment.patient,
            doctor: row.appointment.doctor,
          },
        };
      }),
      totalItems,
    };
  }

  /** One request in the caller's scope, or null (→ 404). */
  async requestForScope(scope: StaffScope, requestId: string): Promise<RequestRow | null> {
    if (!UUID.test(requestId)) return null;
    const row = await this.prisma.db.appointmentRescheduleRequest.findFirst({
      where: { id: requestId, ...staffRequestWhere(scope) },
      select: REQUEST_SELECT,
    });
    return row === null ? null : toRequestRow(row);
  }

  /**
   * Approval: one transaction. Locks the doctor, the request (still
   * pending), the appointment and the requested slot; re-checks the slot is
   * free; moves the SAME appointment row onto it with status `rescheduled`;
   * writes the event; marks the request approved.
   *
   * Returns `'not_pending'` / `'stale'` for the caller to translate, and
   * throws `SlotUnavailable` (the request stays pending: the transaction
   * rolls back).
   */
  async approve(input: {
    readonly requestId: string;
    /** The appointment's doctor (D6: a desk actor passes the one read from the request row). */
    readonly doctorId: string;
    /** D6: a desk actor's hospital — the request and the appointment must belong to it. */
    readonly hospitalId?: string;
    readonly slot: SlotRow;
    readonly assertMovable: (appointment: ActionAppointmentRow) => void;
    readonly userId: string;
    readonly actorName: string;
    /** D-05: the outbox event, in the approval's commit. */
    readonly within?: (tx: Tx, moved: ActionAppointmentRow) => Promise<void>;
    /** ADR-055: the request's `updated_at` the client's `If-Match` named, compared under the row lock. */
    readonly expectedUpdatedAt?: Date;
  }): Promise<
    | { kind: 'approved'; appointment: ActionAppointmentRow; previousStartsAt: Date }
    | { kind: 'precondition_failed' }
    | { kind: 'not_pending' }
    | { kind: 'expired' }
    | { kind: 'stale' }
  > {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('lock_timeout', '5000', true)`;
        await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${input.doctorId}::uuid FOR NO KEY UPDATE`;
        const now = new Date();
        const locked = await tx.$queryRaw<
          { status: string; appointment_id: string; hospital_id: string; lapsed: boolean; updated_at: Date }[]
        >`
          SELECT status, appointment_id::text AS appointment_id, hospital_id::text AS hospital_id,
                 updated_at,
                 created_at <= ${rescheduleRequestCutoff(now)}::timestamptz AS lapsed
            FROM appointment_reschedule_requests
           WHERE id = ${input.requestId}::uuid FOR UPDATE`;
        const request = locked[0];
        if (request === undefined) return { kind: 'not_pending' as const };
        // ADR-055: a client holding a version that is no longer current is
        // told so (412) even when the request has since been decided — that
        // decision is exactly the change its tag no longer names. Without an
        // `If-Match` the request is `not_pending` (409), as before.
        if (
          input.expectedUpdatedAt !== undefined &&
          request.updated_at.getTime() !== input.expectedUpdatedAt.getTime()
        ) {
          return { kind: 'precondition_failed' as const };
        }
        if (request.status !== 'pending') return { kind: 'not_pending' as const };
        // D7: past its 48 hours the request is expired — recorded as such
        // (the row is locked; this commits) and never approved.
        if (request.lapsed) {
          await this.retirePending(tx, { id: input.requestId }, 'expired', now);
          return { kind: 'expired' as const };
        }
        if (input.hospitalId !== undefined && request.hospital_id !== input.hospitalId) {
          return { kind: 'stale' as const };
        }
        await tx.$queryRaw`SELECT id FROM appointments WHERE id = ${request.appointment_id}::uuid FOR UPDATE`;
        const appointment = await tx.appointment.findUniqueOrThrow({
          where: { id: request.appointment_id },
          select: ACTION_SELECT,
        });
        // The doctor locked above is the one the request was read under; an
        // appointment reassigned since is a lost race, not this doctor's to move.
        if (appointment.doctorId !== input.doctorId) return { kind: 'stale' as const };
        if (input.hospitalId !== undefined && appointment.hospitalId !== input.hospitalId) {
          return { kind: 'stale' as const };
        }
        // A past→future move cannot happen here: the caller's `assertMovable`
        // refuses an appointment that has started (startsAt <= now), so an
        // approval only moves a future appointment, which the D1 open-cap
        // already counts. No cap check is needed (cf. `AppointmentService.reschedule`).
        input.assertMovable(appointment);
        // The lock taken above is the appointment's doctor's; the occupancy check
        // below reads the slot's doctor. They are the same doctor by
        // construction (the slot is on the appointment's employment, the
        // request is the caller's) — made explicit, as the check relies on it.
        if (input.slot.doctorId !== input.doctorId) throw new SlotUnavailable('taken');

        await this.lockSlot(tx, input.slot.id, input.slot.doctorEmploymentId);
        await this.assertSlotFree(tx, input.slot, appointment.id);
        await this.assertNoTimeOff(tx, input.slot);

        const updated = await tx.appointment.updateMany({
          where: { id: appointment.id, deletedAt: null, status: appointment.status },
          data: {
            status: 'RESCHEDULED',
            publishedSlotId: input.slot.id,
            startsAt: input.slot.startsAt,
            durationMin: input.slot.durationMin,
            ...(UUID.test(input.userId) ? { updatedBy: input.userId } : {}),
          },
        });
        if (updated.count === 0) return { kind: 'stale' as const };

        await tx.appointmentEvent.create({
          data: {
            appointmentId: appointment.id,
            action: 'RESCHEDULE',
            fromStatus: appointment.status,
            toStatus: 'RESCHEDULED',
            ...(UUID.test(input.userId) ? { actorId: input.userId } : {}),
            actorName: input.actorName,
            reason: 'Patient reschedule request approved',
            detail: {
              rescheduleRequestId: input.requestId,
              previousStartsAt: appointment.startsAt.toISOString(),
              startsAt: input.slot.startsAt.toISOString(),
              durationMin: input.slot.durationMin,
            },
          },
        });

        await tx.appointmentRescheduleRequest.update({
          where: { id: input.requestId },
          data: {
            status: 'approved',
            decidedAt: new Date(),
            ...(UUID.test(input.userId) ? { decidedBy: input.userId } : {}),
          },
        });
        await tx.appointmentRescheduleProposal.updateMany({
          where: { appointmentId: appointment.id, status: 'pending' },
          data: { status: 'expired' },
        });

        const moved = await tx.appointment.findUniqueOrThrow({ where: { id: appointment.id }, select: ACTION_SELECT });
        if (input.within !== undefined) await input.within(tx, moved);
        return { kind: 'approved' as const, appointment: moved, previousStartsAt: appointment.startsAt };
      },
      { maxWait: 5_000, timeout: 15_000 },
    );
  }

  /** The appointment a request belongs to (already scoped by the request). */
  requestAppointment(appointmentId: string): Promise<ActionAppointmentRow | null> {
    return this.prisma.db.appointment.findUnique({ where: { id: appointmentId }, select: ACTION_SELECT });
  }

  /** pending → superseded (the appointment can no longer move). */
  async supersede(requestId: string): Promise<void> {
    await this.prisma.$transaction((tx) => this.retirePending(tx, { id: requestId }, 'superseded', new Date()), { maxWait: 5_000, timeout: 15_000 });
  }

  /**
   * pending → rejected with its reason, compare-and-set — and (#74) only
   * while the appointment can still move (reschedulable and not started).
   * `null` when nothing was written; the caller tells the two apart.
   */
  async reject(
    scope: StaffScope,
    requestId: string,
    userId: string,
    reason: string,
    /** D-05: the outbox event, in the rejection's commit. */
    within?: (tx: Tx, rejected: RequestRow) => Promise<void>,
    /** ADR-055: part of the compare-and-set's `WHERE`. */
    expectedUpdatedAt?: Date,
  ): Promise<RequestRow | null> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.appointmentRescheduleRequest.updateMany({
        where: {
          id: requestId,
          status: 'pending',
          ...(expectedUpdatedAt === undefined ? {} : { updatedAt: expectedUpdatedAt }),
          // D7: not past its 48 hours; D6: still in the caller's scope.
          createdAt: { gt: rescheduleRequestCutoff(now) },
          ...staffRequestWhere(scope),
          appointment: {
            ...(staffRequestWhere(scope).appointment as Prisma.AppointmentWhereInput),
            status: { in: [...PATIENT_RESCHEDULABLE] },
            startsAt: { gt: now },
          },
        },
        data: {
          status: 'rejected',
          decisionReason: reason,
          decidedAt: new Date(),
          ...(UUID.test(userId) ? { decidedBy: userId } : {}),
        },
      });
      if (updated.count === 0) return null;
      const row = toRequestRow(
        await tx.appointmentRescheduleRequest.findUniqueOrThrow({
          where: { id: requestId },
          select: REQUEST_SELECT,
        }),
      );
      if (within !== undefined) await within(tx, row);
      return row;
    });
  }

  /** The appointment a request belongs to, read inside the caller's transaction. */
  requestAppointmentWithin(tx: Tx, appointmentId: string): Promise<ActionAppointmentRow | null> {
    return tx.appointment.findUnique({ where: { id: appointmentId }, select: ACTION_SELECT });
  }

  /**
   * #74: the employments among `ids` that are still current. A patient
   * scope cannot read `doctor_employments`, so this is a `system` lookup
   * keyed to the caller's own appointments' employment ids; it answers
   * only which are open.
   */
  async currentEmployments(ids: readonly (string | null)[]): Promise<ReadonlySet<string>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Set();
    const rows = await runAsSystem(
      async () =>
        await this.prisma.doctorEmployment.findMany({
          where: { id: { in: wanted }, endedAt: null },
          select: { id: true },
        }),
    );
    return new Set(rows.map((row) => row.id));
  }

  /** Hospital name and served timezone by id, for the patient payloads. */
  async hospitalViews(
    ids: readonly (string | null)[],
  ): Promise<ReadonlyMap<string, { readonly name: string; readonly timezone: string }>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0) return new Map();
    const rows = await this.prisma.db.hospital.findMany({
      where: { id: { in: wanted } },
      select: { id: true, name: true, timezone: true },
    });
    // D8: the same resolved zone the rules and notifications use.
    const zones = await this.zones.forHospitals(rows.map((row) => row.id));
    return new Map(
      rows.map((row) => [row.id, { name: row.name, timezone: (zones.get(row.id) as ResolvedTimezone).timeZone }]),
    );
  }

  /**
   * The IANA zone an outbox payload carries for a hospital (#77). Read
   * after the write has committed, so it never throws. A null or unreadable
   * hospital takes the resolver's explicit platform fallback (D8); only a
   * failure to read even that yields `'UTC'`, rather than turning a committed
   * write into a 500 with no notification (review L4).
   */
  async notificationTimezone(hospitalId: string | null): Promise<string> {
    try {
      // D8: the appointment's hospital zone; a missing hospital or zone is
      // the resolver's explicit, logged platform fallback — never the server.
      return (await this.zones.forHospital(hospitalId)).timeZone;
    } catch {
      // The platform setting itself could not be read: UTC is the last
      // resort so a committed write never answers 500 (review L4).
      return 'UTC';
    }
  }

  /** {@link notificationTimezone} for an appointment (`appointments.id`). */
  async notificationTimezoneForAppointment(appointmentId: string): Promise<string> {
    try {
      const row = await this.prisma.db.appointment.findUnique({
        where: { id: appointmentId },
        select: { hospitalId: true },
      });
      return await this.notificationTimezone(row?.hospitalId ?? null);
    } catch {
      return 'UTC';
    }
  }

  /** Which of these appointments have a pending request. */
  async pendingAmong(appointmentIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (appointmentIds.length === 0) return new Set();
    const rows = await this.prisma.db.appointmentRescheduleRequest.findMany({
      where: { appointmentId: { in: [...appointmentIds] }, status: 'pending' },
      select: REQUEST_SELECT,
    });
    // A pure read (#83): a stale pending row does not count.
    const open = (await this.presentStale(rows.map(toRequestRow))).filter((row) => row.status === 'pending');
    return new Set(open.map((row) => row.appointmentId));
  }

  /** The doctor (`doctors.id`) behind a staff account, or null. */
  async doctorIdForUser(userId: string): Promise<string | null> {
    if (!UUID.test(userId)) return null;
    const row = await this.prisma.db.doctor.findUnique({ where: { userId }, select: { id: true } });
    return row?.id ?? null;
  }

  async displayName(userId: string): Promise<string | null> {
    if (!UUID.test(userId)) return null;
    const row = await this.prisma.db.user.findUnique({ where: { id: userId }, select: { displayName: true } });
    return row?.displayName ?? null;
  }
}
