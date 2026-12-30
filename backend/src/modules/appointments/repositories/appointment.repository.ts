/**
 * The appointment book (RM M11 — API §5).
 *
 * ## The doctor scope is a WHERE clause, never a check after the fetch
 *
 * Every doctor-facing query carries `doctorId` in its `where`. A filter
 * cannot be forgotten by a later caller, and a row that is not the
 * caller's is never loaded into memory — the same property
 * `PatientAppointmentRepository` documents for the patient side, for the
 * same reason. The administrator's oversight queries are the deliberate
 * exception and live in their own methods, reachable only from a
 * controller that requires an oversight capability.
 *
 * ## Transitions are compare-and-set
 *
 * `transition()` updates `WHERE id = ? AND status = ?` and reports the
 * row count. Two doctors approving the same request concurrently
 * produce one 200 and one 409 rather than two 200s and one lost event —
 * ADR-001's consequences name that test explicitly. Reading the row,
 * deciding, then writing would be the race; the predicate makes the
 * decision and the write the same statement.
 *
 * The status write and its `appointment_events` row are one
 * transaction. A history missing the transition that produced the
 * current state is worse than no history: it reads as though the row
 * changed itself.
 *
 * Soft deletes are handled globally by M4.2's client extension.
 *
 * ## Occupying a slot is serialised per doctor (BE-1)
 *
 * A compare-and-set predicate protects a row that already exists. It
 * cannot protect a slot, which is the *absence* of an overlapping row:
 * two bookings that each check "nothing overlaps" and then insert both
 * succeed under READ COMMITTED. So every write that gives a doctor a new
 * occupied interval — create, reschedule, reassign — runs inside
 * `withDoctorScheduleLock`, which takes the doctor's `doctors` row lock
 * as its first statement and holds it until commit. The slot check runs
 * inside the same transaction, after the lock, so it sees every booking
 * an earlier lock holder committed.
 *
 * The methods those writes use accept that transaction as an optional
 * last argument. Without one they behave exactly as before, which is
 * what every other caller still gets.
 */

import { Inject, Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';

import type {
  AppointmentAction,
  AppointmentPriority,
  AppointmentStatus,
  Gender,
  Weekday,
} from '../../../generated/prisma/enums';
import { hospitalStampFor, PrismaService, runAsSystem, withSystemScopeStatement } from '../../../shared/database';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import { isTransactionUnavailable, scheduleBusy } from '../services/booking-errors';
import { MAX_OPEN_FUTURE_APPOINTMENTS } from '../services/patient-appointment.policy';

import { transitionPendingRequests } from './reschedule-request-transition';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The input of `AppointmentRepository.transition`. */
export interface TransitionInput {
  readonly appointmentId: string;
  readonly from: AppointmentStatus;
  readonly to: AppointmentStatus;
  readonly action: AppointmentAction;
  readonly actorId: string;
  readonly actorName: string;
  readonly reason: string | null;
  readonly detail?: Readonly<Record<string, unknown>> | undefined;
  /** Set on a cancellation — the column the P4 CHECK requires. */
  readonly cancelledReason?: string | undefined;
  /** Set on a reschedule, which moves the slot as it changes status. */
  readonly startsAt?: Date | undefined;
  readonly durationMin?: number | undefined;
  readonly doctorId?: string | undefined;
  /**
   * Set on a reschedule (R-01): the published slot the appointment
   * now occupies, or `null` to release the one it held. Written in the
   * same statement as `startsAt`, so the phase-21 slot trigger sees the
   * new time and the new binding together.
   */
  readonly publishedSlotId?: string | null | undefined;
  /**
   * #71 / ADR-049: also expire pending proposals and supersede pending
   * patient reschedule requests, in this same transaction. Opt-in, for
   * the clinic-side moves that invalidate them.
   */
  readonly supersedePending?: boolean | undefined;
  /**
   * ADR-055: the `updated_at` the client's `If-Match` named. Part of the
   * compare-and-set's `WHERE`, so status and version are checked by the one
   * statement that writes; a stale version is `null`, like a lost status.
   */
  readonly expectedUpdatedAt?: Date | undefined;
  /**
   * The doctor acting on their own appointment. Part of the same `WHERE`: a
   * reassignment meanwhile is a lost race, as for a patient's cancellation.
   */
  readonly expectedDoctorId?: string | undefined;
}

/** The transaction `withDoctorScheduleLock` hands to its work. */
export type ScheduleTx = Prisma.TransactionClient;

/**
 * How long a booking waits for another booking for the same doctor
 * before giving up — `lock_timeout`, set for the transaction only.
 *
 * A holder keeps the lock for a few indexed reads and two inserts, so a
 * wait this long means something is wrong; the caller gets a retryable
 * 503 rather than a request that hangs.
 */
const SCHEDULE_LOCK_TIMEOUT_MS = 5_000;

/**
 * Prisma's interactive-transaction limits for a locked booking. The
 * default `timeout` (5 s) equals the lock timeout, so a request that
 * waited the full lock timeout would be killed by Prisma first with an
 * opaque error. `timeout` therefore leaves room for the wait plus the
 * work; `maxWait` is the time to obtain a pooled connection.
 */
const SCHEDULE_TX_OPTIONS = { maxWait: 5_000, timeout: 15_000 } as const;

/**
 * The statuses a live booking can be in.
 *
 * Used by the overlap check (ADR-005 §4 rule 4) and by the time-off
 * impact list: a cancelled or completed appointment occupies no slot
 * and disturbs nothing.
 */
export const LIVE_STATUSES: readonly AppointmentStatus[] = [
  'SCHEDULED',
  'CONFIRMED',
  'PENDING',
  'RESCHEDULED',
  'AWAITING_PATIENT',
];

/** The patient columns API §5.1's snapshot needs, and no more. */
const PATIENT_SELECT = {
  id: true,
  publicId: true,
  fullName: true,
  mrn: true,
  phone: true,
  dateOfBirth: true,
  gender: true,
} as const;

const BOOK_SELECT = {
  id: true,
  publicId: true,
  startsAt: true,
  durationMin: true,
  status: true,
  priority: true,
  reason: true,
  notes: true,
  isNewPatient: true,
  isFollowUp: true,
  createdAt: true,
  updatedAt: true,
  cancelledReason: true,
  // D8: the hospital whose timezone rules this appointment; null on a legacy row.
  hospitalId: true,
  patient: { select: PATIENT_SELECT },
  doctor: { select: { id: true, fullName: true, specialty: true } },
  department: { select: { name: true } },
  visitType: { select: { name: true } },
} as const;

export interface BookRow {
  readonly id: string;
  readonly publicId: string;
  readonly startsAt: Date;
  readonly durationMin: number;
  readonly status: AppointmentStatus;
  readonly priority: AppointmentPriority;
  readonly reason: string;
  readonly notes: string | null;
  readonly isNewPatient: boolean;
  readonly isFollowUp: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly cancelledReason: string | null;
  /** `appointments.hospital_id`; `null` on a legacy row (D8 falls back to the platform zone). */
  readonly hospitalId: string | null;
  readonly patient: {
    readonly id: string;
    readonly publicId: string;
    readonly fullName: string;
    readonly mrn: string;
    readonly phone: string;
    readonly dateOfBirth: Date;
    readonly gender: Gender;
  };
  readonly doctor: { readonly id: string; readonly fullName: string; readonly specialty: string };
  readonly department: { readonly name: string } | null;
  readonly visitType: { readonly name: string };
}

export interface EventRow {
  readonly id: string;
  readonly action: AppointmentAction;
  readonly fromStatus: AppointmentStatus | null;
  readonly toStatus: AppointmentStatus | null;
  readonly occurredAt: Date;
  readonly actorName: string | null;
  readonly reason: string | null;
  readonly detail: unknown;
}

export interface ProposalRow {
  readonly id: string;
  readonly status: string;
  readonly slot1: Date;
  readonly slot2: Date | null;
  readonly slot3: Date | null;
  readonly chosenSlot: number | null;
  readonly createdAt: Date;
}

export interface DetailRow extends BookRow {
  readonly events: readonly EventRow[];
  readonly proposals: readonly ProposalRow[];
}

export interface BookCriteria {
  readonly from?: Date | undefined;
  readonly to?: Date | undefined;
  readonly status?: readonly AppointmentStatus[] | undefined;
  readonly priority?: readonly AppointmentPriority[] | undefined;
  readonly visitType?: string | undefined;
  readonly department?: string | undefined;
  readonly q?: string | undefined;
  readonly sort: 'startsAt:asc' | 'startsAt:desc';
  readonly page: number;
  readonly pageSize: number;
  /** Calendar views return the whole window; only `list` paginates. */
  readonly paginate: boolean;
}

export interface SchedulingRow {
  readonly id: string;
  readonly defaultDurationMin: number;
  readonly bufferMin: number;
  readonly specialty: string;
  readonly availability: readonly {
    readonly weekday: Weekday;
    readonly startTime: Date;
    readonly endTime: Date;
    readonly isBreak: boolean;
  }[];
}

/** What a transition wrote, or `null` when the compare-and-set lost. */
export interface TransitionResult {
  readonly row: BookRow;
}

/**
 * An open employment that lets a doctor practise at `hospitalId` (F-07): the
 * hospital is active, the doctor verified and neither deleted nor suspended,
 * and their account can sign in.
 * `reassign`, its in-transaction recheck and the candidate list share it, so
 * the list cannot drift from what the move accepts.
 */
function practisingEmploymentAt(hospitalId: string): Prisma.DoctorEmploymentWhereInput {
  return {
    hospitalId,
    endedAt: null,
    hospital: { is: { status: 'ACTIVE', deletedAt: null } },
    doctor: {
      is: {
        deletedAt: null,
        verificationStatus: 'VERIFIED',
        practiceStatus: { in: ['ACTIVE', 'VACATION'] },
        // #408: a doctor who cannot sign in would never see the appointment.
        user: { is: { status: 'ACTIVE', emailVerifiedAt: { not: null }, deletedAt: null } },
      },
    },
  };
}

const CANDIDATE_SELECT = {
  doctorId: true,
  doctor: { select: { fullName: true, practiceStatus: true } },
  department: { select: { id: true, name: true, deletedAt: true } },
} satisfies Prisma.DoctorEmploymentSelect;

export type ReassignmentCandidateRow = Prisma.DoctorEmploymentGetPayload<{ select: typeof CANDIDATE_SELECT }>;

@Injectable()
export class AppointmentRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  /**
   * D1: under the doctor's lock the caller holds, takes the patient's
   * open-appointment lock and refuses at the cap (`OpenAppointmentLimitReached`).
   */
  assertUnderOpenCap(tx: ScheduleTx, patientId: string): Promise<void> {
    return assertUnderOpenAppointmentCap(tx, patientId, MAX_OPEN_FUTURE_APPOINTMENTS);
  }

  /** The caller's `doctors` row id, or null when they are not a doctor. */
  async doctorIdForUser(userId: string): Promise<string | null> {
    if (!UUID.test(userId)) return null;

    const doctor = await this.prisma.db.doctor.findUnique({
      where: { userId },
      select: { id: true },
    });

    return doctor?.id ?? null;
  }

  /**
   * Runs `work` in one transaction holding the row lock of every doctor
   * in `doctorIds` (BE-1 — see the header).
   *
   * `FOR NO KEY UPDATE` rather than `FOR UPDATE`: it conflicts with
   * itself, so two bookings for one doctor queue, but not with the
   * `FOR KEY SHARE` a foreign-key check takes — inserting a lab order or
   * a record that references the doctor is never blocked by a booking.
   *
   * Several doctors (a reassign) are locked in one statement in id
   * order, so two transactions locking the same pair cannot deadlock.
   * The lock is released by commit or rollback; there is nothing to
   * unlock on an error path.
   */
  async withDoctorScheduleLock<T>(
    doctorIds: readonly string[],
    work: (tx: ScheduleTx) => Promise<T>,
  ): Promise<T> {
    const ids = [...new Set(doctorIds)].sort();

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('lock_timeout', ${String(SCHEDULE_LOCK_TIMEOUT_MS)}, true)`;
      await tx.$queryRaw`
        SELECT id FROM doctors WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR NO KEY UPDATE`;

      return work(tx);
    }, SCHEDULE_TX_OPTIONS);
  }

  /**
   * The client a read runs on: the caller's transaction, or the base
   * client. Not `prisma.db` — a transaction client does not carry the
   * soft-delete extension, so the reads that take one spell out
   * `deletedAt: null` themselves and behave identically on either.
   */
  private client(tx?: ScheduleTx): ScheduleTx {
    return tx ?? this.prisma;
  }

  /**
   * One `system`-scoped read of the conflict check's occupancy (time off,
   * live appointments: times only, keyed to one doctor and window).
   *
   * #281: with `tx`, on the CALLER'S transaction (`withSystemScopeStatement`,
   * as D1's count): the caller holds the doctor's schedule lock, and the
   * bookings queued on that lock each hold a pooled connection. A read on a
   * second pooled connection then waits for one of them to give up
   * (`lock_timeout`) or fails with pool exhaustion — the lock holder starved
   * by its own waiters, so a burst could end with no booking. On the
   * transaction's own connection the holder needs nothing from the pool.
   *
   * Without `tx`, `runAsSystem` on a pooled connection, as before.
   */
  private systemRead<T>(tx: ScheduleTx | undefined, read: (client: ScheduleTx) => Promise<T>): Promise<T> {
    if (tx !== undefined) return withSystemScopeStatement(tx, () => read(tx));
    return runAsSystem(async () => await read(this.prisma));
  }

  /**
   * One transaction for a service-level unit of work (D-05, WS4-L3): the
   * transition, the proposal rows it settles and the outbox event that
   * announces it commit together or not at all.
   */
  atomically<T>(work: (tx: ScheduleTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(work);
  }

  /**
   * Runs `work` in the caller's transaction when there is one, otherwise
   * in a fresh one — so a multi-row write is atomic either way.
   */
  private inTransaction<T>(
    outer: ScheduleTx | undefined,
    work: (tx: ScheduleTx) => Promise<T>,
  ): Promise<T> {
    return outer === undefined ? this.prisma.$transaction(work) : work(outer);
  }

  /** The doctor's scheduling defaults and weekly grid (ADR-005 §2). */
  async schedulingFor(
    doctorId: string,
    tx?: ScheduleTx,
    options?: { readonly employmentId?: string },
  ): Promise<SchedulingRow | null> {
    if (!UUID.test(doctorId)) return null;

    return this.client(tx).doctor.findUnique({
      where: { id: doctorId },
      select: {
        id: true,
        defaultDurationMin: true,
        bufferMin: true,
        specialty: true,
        availability: {
          // D5: a publish reads the grid of the doctor's CURRENT employment
          // only (legacy rows with no employment, and a former employment's,
          // are not that hospital's working hours). Without the option every
          // row is read, as staff booking has always done.
          ...(options?.employmentId === undefined
            ? {}
            : { where: { doctorEmploymentId: options.employmentId } }),
          select: { weekday: true, startTime: true, endTime: true, isBreak: true },
          orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }],
        },
      },
    });
  }

  /**
   * ADR-005 §4 rule 3 — time off overlapping a candidate interval.
   *
   * Time off belongs to the doctor, not to one hospital, so it is read
   * under `system`, keyed to this doctor and interval, times only — the
   * caller's hospital scope would hide a block recorded at the doctor's
   * other hospital (review MEDIUM 1). Every writer of the doctor's
   * schedule holds the doctor lock the caller holds, so the committed rows
   * are the whole picture.
   *
   * With `tx` (the caller holds the doctor's lock) it is read on that
   * transaction's own connection (`systemRead`, #281); without one, on a
   * pooled connection as before.
   */
  timeOffOverlapping(
    doctorId: string,
    from: Date,
    to: Date,
    tx?: ScheduleTx,
  ): Promise<readonly { startsAt: Date; endsAt: Date }[]> {
    return this.systemRead(tx, (client) =>
      client.doctorTimeOff.findMany({
        where: { doctorId, startsAt: { lt: to }, endsAt: { gt: from } },
        select: { startsAt: true, endsAt: true },
      }),
    );
  }

  /**
   * ADR-005 §4 rule 4 — live bookings near a candidate interval.
   *
   * The window is widened by the caller's buffer before the query rather
   * than filtered afterwards, so the index on `(doctor_id, starts_at)`
   * does the work. `excludeId` is how a reschedule avoids conflicting
   * with the appointment it is moving.
   *
   * `deletedAt: null` is spelled out because a transaction client does
   * not carry the soft-delete extension; outside one it is exactly what
   * the extension would have added.
   */
  async bookedBetween(
    input: {
      readonly doctorId: string;
      readonly from: Date;
      readonly to: Date;
      readonly excludeId?: string | undefined;
    },
    tx?: ScheduleTx,
  ): Promise<readonly { publicId: string; startsAt: Date; durationMin: number }[]> {
    const where = {
      deletedAt: null,
      doctorId: input.doctorId,
      status: { in: [...LIVE_STATUSES] },
      startsAt: { gte: input.from, lt: input.to },
      ...(input.excludeId === undefined ? {} : { NOT: { id: input.excludeId } }),
    };

    // Review MEDIUM 1: the doctor's live appointments at every hospital
    // occupy the doctor, but the caller's scope shows only its own. The
    // occupancy is read under `system`, keyed to this doctor and window,
    // times only; the caller's own read supplies the references it may
    // see. A clash with an appointment it cannot see carries no reference
    // (an empty `publicId`), so the 409 discloses nothing about it.
    const visible = await this.client(tx).appointment.findMany({
      where,
      select: { id: true, publicId: true },
    });
    const all = await this.systemRead(tx, (client) =>
      client.appointment.findMany({
        where,
        select: { id: true, startsAt: true, durationMin: true },
        orderBy: { startsAt: 'asc' },
      }),
    );
    const references = new Map(visible.map((row) => [row.id, row.publicId]));

    return all.map((row) => ({
      publicId: references.get(row.id) ?? '',
      startsAt: row.startsAt,
      durationMin: row.durationMin,
    }));
  }

  /** API §5.1 — the doctor's book. */
  async list(
    doctorId: string,
    criteria: BookCriteria,
  ): Promise<{ rows: readonly BookRow[]; totalItems: number }> {
    const where = this.whereFor(doctorId, criteria);
    const orderBy = { startsAt: criteria.sort === 'startsAt:asc' ? 'asc' : 'desc' } as const;

    const [rows, totalItems] = await Promise.all([
      this.prisma.db.appointment.findMany({
        where,
        select: BOOK_SELECT,
        orderBy: [orderBy, { id: 'asc' }],
        // A calendar view draws every cell it has; a page-2 link on a
        // week means nothing. The cap on the window is the date range,
        // which the service always sets for those views.
        ...(criteria.paginate
          ? { skip: (criteria.page - 1) * criteria.pageSize, take: criteria.pageSize }
          : {}),
      }),
      this.prisma.db.appointment.count({ where }),
    ]);

    return { rows, totalItems };
  }

  /**
   * One appointment for a doctor, scoped in the WHERE.
   *
   * "Someone else's appointment" and "no such appointment" both produce
   * `null`, which the service turns into the identical 404.
   */
  findForDoctor(doctorId: string, publicId: string, tx?: ScheduleTx): Promise<DetailRow | null> {
    return this.client(tx).appointment.findFirst({
      where: { publicId, doctorId, deletedAt: null, ...CURRENT_EMPLOYMENT },
      select: this.detailSelect(),
    });
  }

  /**
   * One appointment with no doctor scope — the oversight detail — at the
   * overseer's hospital only (F-01, OD-07).
   */
  findAny(publicId: string, hospitalId: string, tx?: ScheduleTx): Promise<DetailRow | null> {
    return this.client(tx).appointment.findFirst({
      where: { publicId, hospitalId, deletedAt: null },
      select: this.detailSelect(),
    });
  }

  /** `visit_types.name` → id. Active rows only; a retired type is not bookable. */
  async visitTypeIdByName(name: string): Promise<string | null> {
    const row = await this.prisma.db.visitType.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, active: true },
      select: { id: true },
    });

    return row?.id ?? null;
  }

  /** `departments.name` → id. */
  async departmentIdByName(name: string): Promise<string | null> {
    const row = await this.prisma.db.department.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, status: 'ACTIVE' },
      select: { id: true },
    });

    return row?.id ?? null;
  }

  /** The doctor's own department, used when the body names none. */
  async defaultDepartmentId(doctorId: string): Promise<string | null> {
    const row = await this.prisma.db.doctor.findUnique({
      where: { id: doctorId },
      select: { departmentId: true },
    });

    return row?.departmentId ?? null;
  }

  async patientByPublicId(
    publicId: string,
  ): Promise<{ id: string; publicId: string } | null> {
    return this.prisma.db.patient.findFirst({
      where: { publicId },
      select: { id: true, publicId: true },
    });
  }

  /** The next `APT-…` reference. */
  async nextReference(tx?: ScheduleTx): Promise<string> {
    const rows = await (tx ?? this.prisma).$queryRaw<
      Array<{ value: bigint }>
    >`SELECT nextval('appointment_reference_seq') AS value`;

    return `APT-${String(rows[0]?.value ?? 3000)}`;
  }

  /**
   * API §5.3 — the booking and its `created` event, in one transaction.
   *
   * An appointment whose history does not begin with its creation reads
   * as though it appeared on its own, so the two rows land together or
   * neither does.
   */
  async create(
    input: {
      readonly publicId: string;
      readonly patientId: string;
      readonly doctorId: string;
      readonly departmentId: string | null;
      readonly visitTypeId: string;
      readonly startsAt: Date;
      readonly durationMin: number;
      readonly status: AppointmentStatus;
      readonly priority: AppointmentPriority;
      readonly reason: string;
      readonly notes: string | null;
      readonly isNewPatient: boolean;
      readonly isFollowUp: boolean;
      readonly actorId: string;
      readonly actorName: string;
    },
    outer?: ScheduleTx,
  ): Promise<BookRow> {
    return this.inTransaction(outer, async (tx) => {
      // F-06/F-07: the booking belongs to the doctor's hospital — its
      // employment there and the patient's record there — from the moment
      // it exists, and that ownership never moves (see `reassignTo`).
      const stamp = await hospitalStampFor(tx, input.doctorId, input.patientId);
      if (stamp === null) throw new AppointmentUnattributable();
      const created = await tx.appointment.create({
        data: {
          publicId: input.publicId,
          patientId: input.patientId,
          doctorId: input.doctorId,
          ...stamp,
          departmentId: input.departmentId,
          visitTypeId: input.visitTypeId,
          startsAt: input.startsAt,
          durationMin: input.durationMin,
          status: input.status,
          priority: input.priority,
          reason: input.reason,
          notes: input.notes,
          isNewPatient: input.isNewPatient,
          isFollowUp: input.isFollowUp,
          ...(UUID.test(input.actorId) ? { createdBy: input.actorId } : {}),
        },
        select: BOOK_SELECT,
      });

      await tx.appointmentEvent.create({
        data: {
          appointmentId: created.id,
          action: 'CREATED',
          toStatus: input.status,
          ...(UUID.test(input.actorId) ? { actorId: input.actorId } : {}),
          actorName: input.actorName,
        },
      });

      return created;
    });
  }

  /**
   * Compare-and-set the status and write the history row.
   *
   * Returns `null` when the row was not in `from` — either someone else
   * moved it first, or the caller is acting on a stale view. The service
   * turns that into the 409 that says so.
   */
  async transition(
    input: TransitionInput,
    outer?: ScheduleTx,
  ): Promise<TransitionResult | null> {
    // M1: a supersede writes the pending request after the appointment,
    // while approval locks the doctor, then the request, then the
    // appointment. Taking the appointment's doctor lock first here puts
    // both behind the same lock, so they queue instead of deadlocking. A
    // caller passing `outer` already runs under `withDoctorScheduleLock`.
    if (input.supersedePending === true && outer === undefined) {
      return this.underAppointmentDoctorLock(input.appointmentId, (tx) => this.transitionIn(input, tx));
    }
    return this.inTransaction(outer, (tx) => this.transitionIn(input, tx));
  }

  /**
   * One transaction holding the appointment's doctor schedule lock (M1),
   * for a service unit of work that runs a `supersedePending` transition
   * together with its outbox event (D-05): the transition alone would take
   * this lock itself, but a caller that passes its own transaction must
   * take it first so the supersede and an approval still queue rather than
   * deadlock.
   *
   * The doctor is read, locked, then re-read (L-a): a reassignment
   * committing meanwhile would leave this transaction holding the previous
   * doctor's lock, so a changed or missing doctor is a lost race — `null`,
   * and `work` does not run. A lock or pool timeout is 503 schedule_busy.
   */
  underAppointmentDoctorLock<T>(
    appointmentId: string,
    work: (tx: ScheduleTx) => Promise<T | null>,
  ): Promise<T | null> {
    return this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT set_config('lock_timeout', ${String(SCHEDULE_LOCK_TIMEOUT_MS)}, true)`;
        const doctorOf = async (): Promise<string | null> =>
          (
            await tx.$queryRaw<{ doctor_id: string }[]>`
              SELECT doctor_id::text AS doctor_id FROM appointments WHERE id = ${appointmentId}::uuid`
          )[0]?.doctor_id ?? null;
        const doctorId = await doctorOf();
        if (doctorId === null) return null;
        await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${doctorId}::uuid FOR NO KEY UPDATE`;
        if ((await doctorOf()) !== doctorId) return null;
        return work(tx);
      }, SCHEDULE_TX_OPTIONS)
      .catch((error: unknown) => {
        if (isTransactionUnavailable(error)) throw scheduleBusy();
        throw error;
      });
  }

  private async transitionIn(
    input: TransitionInput,
    tx: ScheduleTx,
  ): Promise<TransitionResult | null> {
    const updated = await tx.appointment.updateMany({
      where: {
        id: input.appointmentId,
        // #280: a removed appointment is a lost race (null), like an unknown id.
        deletedAt: null,
        status: input.from,
        ...(input.expectedUpdatedAt === undefined ? {} : { updatedAt: input.expectedUpdatedAt }),
        ...(input.expectedDoctorId === undefined ? {} : { doctorId: input.expectedDoctorId }),
      },
      data: {
        status: input.to,
        ...(input.cancelledReason === undefined
          ? {}
          : { cancelledReason: input.cancelledReason }),
        ...(input.startsAt === undefined ? {} : { startsAt: input.startsAt }),
        ...(input.durationMin === undefined ? {} : { durationMin: input.durationMin }),
        ...(input.publishedSlotId === undefined
          ? {}
          : { publishedSlotId: input.publishedSlotId }),
        ...(input.doctorId === undefined ? {} : { doctorId: input.doctorId }),
        ...(UUID.test(input.actorId) ? { updatedBy: input.actorId } : {}),
      },
    });

    // Lost the race. Nothing was written, and nothing is written now:
    // an event row for a transition that did not happen is a lie in
    // the history.
    if (updated.count === 0) return null;

    await tx.appointmentEvent.create({
      data: {
        appointmentId: input.appointmentId,
        action: input.action,
        fromStatus: input.from,
        toStatus: input.to,
        ...(UUID.test(input.actorId) ? { actorId: input.actorId } : {}),
        actorName: input.actorName,
        reason: input.reason,
        ...(input.detail === undefined ? {} : { detail: toJson(input.detail) }),
      },
    });

    if (input.supersedePending === true) await this.expireProposals(input.appointmentId, tx);

    const row = await tx.appointment.findUniqueOrThrow({
      where: { id: input.appointmentId },
      select: BOOK_SELECT,
    });

    return { row };
  }

  /**
   * R-01 — the hospital and employment an appointment is booked under,
   * which decide the published slots a move may land on. Read inside the
   * doctor's schedule lock: every writer that changes them (`reassignTo`)
   * or binds a slot (patient booking, request approval) holds that lock
   * too, so no row lock is taken here — the move's own compare-and-set
   * UPDATE locks the row.
   */
  slotBinding(
    appointmentId: string,
    tx: ScheduleTx,
  ): Promise<{ hospitalId: string | null; doctorEmploymentId: string | null } | null> {
    return tx.appointment.findUnique({
      where: { id: appointmentId },
      select: { hospitalId: true, doctorEmploymentId: true },
    });
  }

  /**
   * R-01 — the free published slot a doctor reschedule lands on exactly,
   * locked, or `null` when the new time is not a published slot.
   *
   * "Exactly" is the phase-21 trigger's own rule: same hospital, same
   * employment, same start, same duration, not withdrawn. "Free" means no
   * live booking other than the one being moved holds it — the predicate
   * of `appointments_one_live_booking_per_slot`, deliberately without
   * `deleted_at`, because the index does not look at it either. Every
   * writer that binds a slot holds the doctor's schedule lock, which the
   * caller holds too, so the answer cannot change before the update; the
   * unique index remains the backstop.
   */
  async freeSlotAt(
    input: {
      readonly hospitalId: string;
      readonly doctorEmploymentId: string;
      readonly startsAt: Date;
      readonly durationMin: number;
      readonly appointmentId: string;
    },
    tx: ScheduleTx,
  ): Promise<string | null> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT s.id::text AS id
        FROM published_slots s
       WHERE s.hospital_id = ${input.hospitalId}::uuid
         AND s.doctor_employment_id = ${input.doctorEmploymentId}::uuid
         AND s.starts_at = ${input.startsAt}
         AND s.duration_minutes = ${input.durationMin}
         AND s.withdrawn_at IS NULL
         AND NOT EXISTS (
               SELECT 1 FROM appointments a
                WHERE a.published_slot_id = s.id
                  AND a.id <> ${input.appointmentId}::uuid
                  AND a.status::text NOT IN ('cancelled', 'completed', 'no-show'))
       ORDER BY s.id
       LIMIT 1
       FOR UPDATE OF s`;

    return rows[0]?.id ?? null;
  }

  /**
   * An event with no status change — `nudged`, and nothing else today.
   *
   * Separate from `transition()` because it is genuinely a different
   * operation: the row does not move, so there is no predicate to
   * compare and set. A caller whose write depends on earlier events (the
   * nudge cooldown) reads them under `underAppointmentDoctorLock` first.
   */
  async recordEvent(
    input: {
      readonly appointmentId: string;
      readonly action: AppointmentAction;
      readonly actorId: string;
      readonly actorName: string;
      readonly reason: string | null;
      readonly detail?: Readonly<Record<string, unknown>> | undefined;
    },
    tx?: ScheduleTx,
  ): Promise<void> {
    await this.client(tx).appointmentEvent.create({
      data: {
        appointmentId: input.appointmentId,
        action: input.action,
        ...(UUID.test(input.actorId) ? { actorId: input.actorId } : {}),
        actorName: input.actorName,
        reason: input.reason,
        ...(input.detail === undefined ? {} : { detail: toJson(input.detail) }),
      },
    });
  }

  /** API §5.8 — the proposal row that accompanies `awaiting-patient`. */
  async createProposal(
    input: {
      readonly appointmentId: string;
      readonly proposedBy: string;
      readonly slots: readonly Date[];
    },
    tx?: ScheduleTx,
  ): Promise<ProposalRow> {
    const [slot1, slot2, slot3] = input.slots;

    return this.client(tx).appointmentRescheduleProposal.create({
      data: {
        appointmentId: input.appointmentId,
        ...(UUID.test(input.proposedBy) ? { proposedBy: input.proposedBy } : {}),
        // `slot1` is non-null in the schema and the Zod array has a
        // minimum of one, so this is total — the fallback exists to
        // satisfy `noUncheckedIndexedAccess`, not to cover a case.
        slot1: slot1 ?? new Date(),
        slot2: slot2 ?? null,
        slot3: slot3 ?? null,
      },
      select: {
        id: true,
        status: true,
        slot1: true,
        slot2: true,
        slot3: true,
        chosenSlot: true,
        createdAt: true,
      },
    });
  }

  /**
   * Supersedes any outstanding proposal when the appointment resolves —
   * and any patient reschedule request still pending (ADR-049: a request
   * is `superseded` when the appointment is cancelled, completed or moved
   * by the clinic while it waits).
   *
   * Takes the transition's transaction (WS4-L3): run after its commit, a
   * crash in between left a `pending` proposal or request on an
   * appointment that had already moved — and a request approval racing
   * the window could move the appointment a second time.
   */
  async expireProposals(appointmentId: string, tx?: ScheduleTx): Promise<void> {
    // In the caller's transaction when it passes one (#71): ADR-049 applies
    // the supersede in the same transaction as the move, so no approval can
    // land between the clinic's commit and the supersede.
    // Two typed calls rather than `tx ?? this.prisma.db`: the union of the
    // extended and the transaction client exceeds tsc's comparison depth
    // under `nest build` (TS2321).
    const proposals = { where: { appointmentId, status: 'pending' as const }, data: { status: 'expired' as const } };
    const supersede = (client: ScheduleTx): Promise<number> =>
      transitionPendingRequests(
        client,
        this.outbox,
        { appointmentId },
        { status: 'superseded', decidedAt: new Date() },
        'appointment.reschedule_request.superseded',
      );
    if (tx === undefined) {
      await this.prisma.$transaction(async (own) => {
        await own.appointmentRescheduleProposal.updateMany(proposals);
        await supersede(own);
      });
    } else {
      await tx.appointmentRescheduleProposal.updateMany(proposals);
      await supersede(tx);
    }
  }

  /** When the row last changed status — the oversight age-in-state anchor. */
  async lastTransitionAt(
    appointmentIds: readonly string[],
  ): Promise<Readonly<Record<string, Date>>> {
    if (appointmentIds.length === 0) return {};

    const rows = await this.prisma.db.appointmentEvent.findMany({
      where: { appointmentId: { in: [...appointmentIds] }, toStatus: { not: null } },
      select: { appointmentId: true, occurredAt: true },
      orderBy: { occurredAt: 'desc' },
    });

    const latest: Record<string, Date> = {};
    for (const row of rows) latest[row.appointmentId] ??= row.occurredAt;

    return latest;
  }

  /** Reschedule counts and last-nudge times, for the oversight flags. */
  async oversightSignals(
    appointmentIds: readonly string[],
    tx?: ScheduleTx,
  ): Promise<Readonly<Record<string, { reschedules: number; lastNudgedAt: Date | null }>>> {
    if (appointmentIds.length === 0) return {};

    const rows = await this.client(tx).appointmentEvent.findMany({
      where: {
        appointmentId: { in: [...appointmentIds] },
        action: { in: ['RESCHEDULE', 'NUDGED'] },
      },
      select: { appointmentId: true, action: true, occurredAt: true, detail: true },
      orderBy: { occurredAt: 'desc' },
    });

    const signals: Record<string, { reschedules: number; lastNudgedAt: Date | null }> = {};

    for (const row of rows) {
      const bucket = (signals[row.appointmentId] ??= { reschedules: 0, lastNudgedAt: null });
      if (row.action === 'RESCHEDULE') bucket.reschedules += 1;
      else if (!isHandover(row.detail)) bucket.lastNudgedAt ??= row.occurredAt;
    }

    return signals;
  }

  /** `users.display_name`, for the `actor_name` snapshot (ADR-003 §4). */
  /** The appointment is still this doctor's, in this status. */
  async isUnchanged(row: BookRow, tx: ScheduleTx): Promise<boolean> {
    const where = { id: row.id, doctorId: row.doctor.id, status: row.status, deletedAt: null };
    return (await tx.appointment.count({ where })) === 1;
  }

  /** Of these charts, the ones linked to an account that can receive a notice. */
  async patientsWithAccount(patientIds: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.prisma.db.patient.findMany({
      where: { id: { in: [...patientIds] }, userId: { not: null } },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Who may act on a handover of each appointment (#449): the reception
   * accounts of its hospital, before their permission is checked, and how many
   * Hospital Admins it has. The same rule as the notice itself
   * (`NotificationRecipientRepository`, a module this one may not import);
   * `test/handover-reception-notice.e2e-spec.ts` holds the two together.
   *
   * Read as `system`: a doctor may not list a hospital's accounts, and only
   * the answer "reception", "Hospital Admin" or "nobody" leaves the service.
   */
  async handoverDeskOf(
    appointmentIds: readonly string[],
  ): Promise<ReadonlyMap<string, { readonly receptionUserIds: readonly string[]; readonly admins: number }>> {
    return runAsSystem(async () => {
      const rows = await this.prisma.db.appointment.findMany({
        where: { id: { in: [...appointmentIds] }, deletedAt: null, hospitalId: { not: null } },
        select: { id: true, hospitalId: true, doctorEmploymentId: true },
      });
      const hospitalIds = [...new Set(rows.flatMap((row) => row.hospitalId ?? []))];
      const active = { is: { status: 'ACTIVE', deletedAt: null } } as const;
      const [employments, staff, admins] = await Promise.all([
        this.prisma.db.doctorEmployment.findMany({
          where: { id: { in: rows.flatMap((row) => row.doctorEmploymentId ?? []) }, endedAt: null },
          select: { id: true, hospitalId: true },
        }),
        this.prisma.db.hospitalStaffAffiliation.findMany({
          where: {
            hospitalId: { in: hospitalIds },
            endedAt: null,
            hospital: active,
            staff: {
              is: { deletedAt: null, user: { is: { status: 'ACTIVE', role: { code: 'reception' } } } },
            },
          },
          select: { hospitalId: true, staff: { select: { userId: true } } },
        }),
        this.prisma.db.hospitalRoleAssignment.findMany({
          where: {
            hospitalId: { in: hospitalIds },
            revokedAt: null,
            hospital: active,
            role: { is: { code: 'admin' } },
            user: { is: { status: 'ACTIVE', role: { code: 'admin' } } },
          },
          select: { hospitalId: true },
        }),
      ]);
      const employedAt = new Map(employments.map((row) => [row.id, row.hospitalId]));

      return new Map(
        rows.map((row) => {
          const employed =
            row.doctorEmploymentId !== null &&
            employedAt.get(row.doctorEmploymentId) === row.hospitalId;
          return [
            row.id,
            {
              receptionUserIds: employed
                ? staff
                    .filter((one) => one.hospitalId === row.hospitalId)
                    .flatMap((one) => one.staff.userId ?? [])
                : [],
              admins: admins.filter((one) => one.hospitalId === row.hospitalId).length,
            },
          ];
        }),
      );
    });
  }

  async displayNameForUser(userId: string): Promise<string | null> {
    if (!UUID.test(userId)) return null;

    const row = await this.prisma.db.user.findUnique({
      where: { id: userId },
      select: { displayName: true },
    });

    return row?.displayName ?? null;
  }

  /**
   * API §5.11 — the four cards above the book.
   *
   * Four `count`s rather than one grouped query and arithmetic in the
   * service: each card asks a different question over a different window,
   * and a `groupBy` would have to be post-filtered per card anyway. The
   * counts run concurrently, so the cost is one round trip.
   *
   * "Today" and "this week" are the **clinic's** days, resolved from the
   * civil date rather than from UTC — a card that said "3 today" to a
   * doctor whose evening clinic falls after UTC midnight would be
   * describing tomorrow.
   */
  async summaryFor(
    doctorId: string,
    bounds: {
      readonly todayStart: Date;
      readonly todayEnd: Date;
      readonly weekStart: Date;
      readonly now: Date;
    },
  ): Promise<{
    today: number;
    pending: number;
    upcoming: number;
    completedThisWeek: number;
  }> {
    const [today, pending, upcoming, completedThisWeek] = await Promise.all([
      this.prisma.db.appointment.count({
        where: {
          doctorId,
          ...CURRENT_EMPLOYMENT,
          startsAt: { gte: bounds.todayStart, lt: bounds.todayEnd },
          status: { in: [...LIVE_STATUSES, 'COMPLETED'] },
        },
      }),
      this.prisma.db.appointment.count({ where: { doctorId, ...CURRENT_EMPLOYMENT, status: 'PENDING' } }),
      this.prisma.db.appointment.count({
        where: {
          doctorId,
          ...CURRENT_EMPLOYMENT,
          startsAt: { gte: bounds.now },
          status: { in: ['SCHEDULED', 'CONFIRMED', 'RESCHEDULED'] },
        },
      }),
      this.prisma.db.appointment.count({
        where: {
          doctorId,
          ...CURRENT_EMPLOYMENT,
          status: 'COMPLETED',
          startsAt: { gte: bounds.weekStart, lt: bounds.todayEnd },
        },
      }),
    ]);

    return { today, pending, upcoming, completedThisWeek };
  }

  /**
   * The administrator's strip (API §5.11) — rates over the trailing week.
   *
   * The denominator is on the wire because a rate quoted from three
   * appointments is not a rate, and only a client that can see the
   * denominator can decline to draw it.
   */
  async adminSummary(
    bounds: { readonly weekStart: Date; readonly now: Date; readonly hospitalId: string },
  ): Promise<{
    pendingOverDay: number;
    cancelled7d: number;
    noShow7d: number;
    window7dTotal: number;
  }> {
    const dayAgo = new Date(bounds.now.getTime() - 86_400_000);

    const [pendingOverDay, cancelled7d, noShow7d, window7dTotal] = await Promise.all([
      this.prisma.db.appointment.count({
        where: { hospitalId: bounds.hospitalId, status: 'PENDING', createdAt: { lt: dayAgo } },
      }),
      this.prisma.db.appointment.count({
        where: { hospitalId: bounds.hospitalId, status: 'CANCELLED', startsAt: { gte: bounds.weekStart, lt: bounds.now } },
      }),
      this.prisma.db.appointment.count({
        where: { hospitalId: bounds.hospitalId, status: 'NO_SHOW', startsAt: { gte: bounds.weekStart, lt: bounds.now } },
      }),
      this.prisma.db.appointment.count({
        where: { hospitalId: bounds.hospitalId, startsAt: { gte: bounds.weekStart, lt: bounds.now } },
      }),
    ]);

    return { pendingOverDay, cancelled7d, noShow7d, window7dTotal };
  }

  /**
   * API §5.10 — the cross-doctor oversight list.
   *
   * Deliberately its own method rather than a nullable `doctorId` on
   * `list()`. An unscoped read of the appointment book is a different
   * authorization decision, and a parameter that widens a scope when it
   * happens to be null is one forgotten argument away from serving every
   * doctor's book to a caller who asked for their own.
   */
  async oversightList(criteria: {
    readonly hospitalId: string;
    readonly from?: Date | undefined;
    readonly to?: Date | undefined;
    readonly status?: readonly AppointmentStatus[] | undefined;
    readonly doctorId?: string | undefined;
    readonly department?: string | undefined;
    readonly q?: string | undefined;
    readonly sort: 'startsAt:asc' | 'startsAt:desc' | 'stateSince:asc';
    readonly page: number;
    readonly pageSize: number;
  }): Promise<{ rows: readonly BookRow[]; totalItems: number }> {
    const where = {
      // The overseer's hospital only (F-01, OD-07).
      hospitalId: criteria.hospitalId,
      ...(criteria.status === undefined || criteria.status.length === 0
        ? {}
        : { status: { in: [...criteria.status] } }),
      ...(criteria.doctorId === undefined ? {} : { doctorId: criteria.doctorId }),
      ...(criteria.from === undefined && criteria.to === undefined
        ? {}
        : {
            startsAt: {
              ...(criteria.from === undefined ? {} : { gte: criteria.from }),
              ...(criteria.to === undefined ? {} : { lt: criteria.to }),
            },
          }),
      ...(criteria.department === undefined
        ? {}
        : {
            department: {
              name: { equals: criteria.department, mode: 'insensitive' as const },
            },
          }),
      // Reference, doctor and department only — never the patient name
      // or MRN. A search box that resolved masked identifiers would hand
      // back exactly what the mask withholds.
      ...(criteria.q === undefined
        ? {}
        : {
            OR: [
              { publicId: { contains: criteria.q, mode: 'insensitive' as const } },
              {
                doctor: {
                  fullName: { contains: criteria.q, mode: 'insensitive' as const },
                },
              },
              {
                department: {
                  name: { contains: criteria.q, mode: 'insensitive' as const },
                },
              },
            ],
          }),
    };

    // `stateSince` is derived from the event trail, so it cannot be an
    // ORDER BY here; the service sorts that one after enriching. The
    // date orderings stay in the database, where the index is.
    const orderBy =
      criteria.sort === 'startsAt:desc'
        ? ({ startsAt: 'desc' } as const)
        : ({ startsAt: 'asc' } as const);

    const [rows, totalItems] = await Promise.all([
      this.prisma.db.appointment.findMany({
        where,
        select: BOOK_SELECT,
        orderBy: [orderBy, { id: 'asc' }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      }),
      this.prisma.db.appointment.count({ where }),
    ]);

    return { rows, totalItems };
  }

  /**
   * The same four cards as `summaryFor`, across every doctor.
   *
   * The administrator's strip sits above the platform's book, not above
   * one doctor's, so the numbers beside its rates have to be unscoped —
   * reusing `summaryFor` with a sentinel doctor id would be the kind of
   * "null widens the scope" parameter this repository avoids elsewhere.
   */
  async platformCounts(bounds: { readonly now: Date; readonly hospitalId: string }): Promise<{
    today: number;
    pending: number;
    upcoming: number;
    completedThisWeek: number;
  }> {
    const dayStart = new Date(
      Date.UTC(
        bounds.now.getUTCFullYear(),
        bounds.now.getUTCMonth(),
        bounds.now.getUTCDate(),
      ),
    );
    const dayEnd = new Date(dayStart.getTime() + 86_400_000);
    const weekStart = new Date(dayEnd.getTime() - 7 * 86_400_000);

    const [today, pending, upcoming, completedThisWeek] = await Promise.all([
      this.prisma.db.appointment.count({
        where: {
          hospitalId: bounds.hospitalId,
          startsAt: { gte: dayStart, lt: dayEnd },
          status: { in: [...LIVE_STATUSES, 'COMPLETED'] },
        },
      }),
      this.prisma.db.appointment.count({ where: { hospitalId: bounds.hospitalId, status: 'PENDING' } }),
      this.prisma.db.appointment.count({
        where: {
          hospitalId: bounds.hospitalId,
          startsAt: { gte: bounds.now },
          status: { in: ['SCHEDULED', 'CONFIRMED', 'RESCHEDULED'] },
        },
      }),
      this.prisma.db.appointment.count({
        where: { hospitalId: bounds.hospitalId, status: 'COMPLETED', startsAt: { gte: weekStart, lt: dayEnd } },
      }),
    ]);

    return { today, pending, upcoming, completedThisWeek };
  }

  /**
   * API §5.10 — move an appointment to another doctor.
   *
   * The status is untouched, so this is not a `transition()`: the
   * compare-and-set predicate is the **current doctor** rather than the
   * current status, which is the field this write is racing on. Two
   * administrators reassigning the same appointment concurrently produce
   * one 200 and one 409, for the same reason and by the same mechanism.
   *
   * `moveId` is the `REASSIGNED` history row this move wrote: one per move.
   */
  async reassignTo(
    input: {
      readonly appointmentId: string;
      readonly fromDoctorId: string;
      readonly toDoctorId: string;
      readonly actorId: string;
      readonly actorName: string;
      readonly reason: string;
    },
    outer?: ScheduleTx,
  ): Promise<{ readonly row: BookRow; readonly moveId: string } | null> {
    return this.inTransaction(outer, async (tx) => {
      // F-07: ownership is the hospital's and never moves. The new doctor
      // must practise at the appointment's own hospital now — an active
      // employment there, verified, in clinical standing — and the row
      // moves to that employment (the composite foreign key keeps doctor,
      // employment and hospital in agreement). A published slot belonged
      // to the previous doctor's schedule, so the link to it is dropped.
      const current = await tx.appointment.findFirst({
        where: { id: input.appointmentId, doctorId: input.fromDoctorId },
        select: { hospitalId: true },
      });
      if (current === null) return null;
      if (current.hospitalId === null) throw new CrossHospitalReassignment();
      const employment = await tx.doctorEmployment.findFirst({
        where: { AND: [{ doctorId: input.toDoctorId }, practisingEmploymentAt(current.hospitalId)] },
        select: { id: true },
      });
      if (employment === null) throw new CrossHospitalReassignment();

      const updated = await tx.appointment.updateMany({
        where: {
          id: input.appointmentId,
          deletedAt: null,
          doctorId: input.fromDoctorId,
          hospitalId: current.hospitalId,
        },
        data: {
          doctorId: input.toDoctorId,
          doctorEmploymentId: employment.id,
          publishedSlotId: null,
          ...(UUID.test(input.actorId) ? { updatedBy: input.actorId } : {}),
        },
      });

      if (updated.count === 0) return null;

      const move = await tx.appointmentEvent.create({
        data: {
          appointmentId: input.appointmentId,
          action: 'REASSIGNED',
          ...(UUID.test(input.actorId) ? { actorId: input.actorId } : {}),
          actorName: input.actorName,
          reason: input.reason,
          detail: { fromDoctorId: input.fromDoctorId, toDoctorId: input.toDoctorId },
        },
        select: { id: true },
      });

      // #71 / ADR-049: a pending patient request names a slot of the
      // previous doctor's employment and can no longer be approved; it and
      // any clinic proposal are superseded in this same transaction.
      await this.expireProposals(input.appointmentId, tx);

      const row = await tx.appointment.findUniqueOrThrow({
        where: { id: input.appointmentId },
        select: BOOK_SELECT,
      });

      return { row, moveId: move.id };
    });
  }

  /** Whether the doctor can take an appointment at `hospitalId`: `practisingEmploymentAt` (F-07, #408). */
  async practisesAt(doctorId: string, hospitalId: string): Promise<boolean> {
    if (!UUID.test(doctorId)) return false;
    const row = await this.prisma.db.doctorEmployment.findFirst({
      where: { AND: [{ doctorId }, practisingEmploymentAt(hospitalId)] },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * What the reassignment list needs of the appointment (#309): no patient
   * field is read. The hospital is in the WHERE because RLS alone also admits
   * another hospital's appointment under a controlled-access grant.
   */
  async reassignmentSubject(
    publicId: string,
    hospitalId: string,
  ): Promise<{ status: AppointmentStatus; doctor: { id: string; specialty: string } } | null> {
    return this.prisma.db.appointment.findFirst({
      where: { publicId, hospitalId, deletedAt: null },
      select: { status: true, doctor: { select: { id: true, specialty: true } } },
    });
  }

  /**
   * The doctors `reassign` would accept for an appointment held by `current`
   * (#309): practising at the hospital by the rule `reassign` itself applies,
   * of the same specialty, and not the doctor who already has it.
   * One open employment per doctor (partial unique index), so no duplicates.
   */
  async reassignmentCandidates(
    hospitalId: string,
    current: { readonly id: string; readonly specialty: string },
    page: { readonly skip: number; readonly take: number },
  ): Promise<{ rows: ReassignmentCandidateRow[]; totalItems: number }> {
    // `AND`, never a spread: both sides constrain `doctor`, and merging them
    // would drop the verification and practice conditions.
    const where: Prisma.DoctorEmploymentWhereInput = {
      AND: [
        practisingEmploymentAt(hospitalId),
        {
          doctorId: { not: current.id },
          doctor: { is: { specialty: current.specialty } },
        },
      ],
    };
    const [rows, totalItems] = await Promise.all([
      this.prisma.db.doctorEmployment.findMany({
        where,
        orderBy: [{ doctor: { fullName: 'asc' } }, { doctorId: 'asc' }],
        skip: page.skip,
        take: page.take,
        select: CANDIDATE_SELECT,
      }),
      this.prisma.db.doctorEmployment.count({ where }),
    ]);
    return { rows, totalItems };
  }

  /** A doctor's id and specialty, for the reassign same-specialty rule. */
  async doctorSummary(
    doctorId: string,
  ): Promise<{ id: string; specialty: string; fullName: string } | null> {
    if (!UUID.test(doctorId)) return null;

    return this.prisma.db.doctor.findUnique({
      where: { id: doctorId },
      select: { id: true, specialty: true, fullName: true },
    });
  }

  /** One of the caller's own time-off blocks, for the M11.5 resolution. */
  async timeOffFor(
    doctorId: string,
    timeOffId: string,
  ): Promise<{ id: string; startsAt: Date; endsAt: Date } | null> {
    if (!UUID.test(timeOffId)) return null;

    return this.prisma.db.doctorTimeOff.findFirst({
      where: { id: timeOffId, doctorId },
      select: { id: true, startsAt: true, endsAt: true },
    });
  }

  /**
   * Live appointments a time-off block disturbs (ADR-005 §7).
   *
   * Deliberately the same predicate `AvailabilityRepository` uses for the
   * impact list M9.4 returns, because the two numbers must agree: the
   * doctor confirms a count taken from one and this acts on the other,
   * and `confirmedCount` is only a safety property if they are the same
   * query.
   */
  impactedByTimeOff(doctorId: string, from: Date, to: Date): Promise<readonly BookRow[]> {
    return this.prisma.db.appointment.findMany({
      where: { doctorId, startsAt: { gte: from, lt: to }, status: { in: [...LIVE_STATUSES] } },
      select: BOOK_SELECT,
      orderBy: { startsAt: 'asc' },
    });
  }

  private detailSelect() {
    return {
      ...BOOK_SELECT,
      events: {
        select: {
          id: true,
          action: true,
          fromStatus: true,
          toStatus: true,
          occurredAt: true,
          actorName: true,
          reason: true,
          detail: true,
        },
        orderBy: { occurredAt: 'desc' },
      },
      proposals: {
        select: {
          id: true,
          status: true,
          slot1: true,
          slot2: true,
          slot3: true,
          chosenSlot: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
      },
    } as const;
  }

  private whereFor(doctorId: string, criteria: BookCriteria) {
    return {
      doctorId,
      ...CURRENT_EMPLOYMENT,
      ...(criteria.status === undefined || criteria.status.length === 0
        ? {}
        : { status: { in: [...criteria.status] } }),
      ...(criteria.priority === undefined || criteria.priority.length === 0
        ? {}
        : { priority: { in: [...criteria.priority] } }),
      ...(criteria.from === undefined && criteria.to === undefined
        ? {}
        : {
            startsAt: {
              ...(criteria.from === undefined ? {} : { gte: criteria.from }),
              ...(criteria.to === undefined ? {} : { lt: criteria.to }),
            },
          }),
      ...(criteria.visitType === undefined
        ? {}
        : { visitType: { name: { equals: criteria.visitType, mode: 'insensitive' as const } } }),
      ...(criteria.department === undefined
        ? {}
        : { department: { name: { equals: criteria.department, mode: 'insensitive' as const } } }),
      ...(criteria.q === undefined ? {} : { patient: patientMatch(criteria.q) }),
    };
  }
}

/**
 * An event `detail` as Prisma's JSON input type.
 *
 * The callers build plain objects of strings, numbers and arrays — the
 * `jsonb` column exists because the shape varies by action — and Prisma's
 * `InputJsonValue` is structurally that. The assertion is confined to
 * this one function rather than repeated at each call site, so there is
 * a single place to look when the column's contents are in question.
 */
function toJson(detail: Readonly<Record<string, unknown>>): Prisma.InputJsonValue {
  return detail as Prisma.InputJsonValue;
}

/**
 * `?q=` matches the patient's name, `PT-…` handle or MRN.
 *
 * API §5.1 says "`q` (patient)". Three fields rather than one because a
 * clinician searching the book types whichever identifier is in front of
 * them, and a search that only matched one of the three would look
 * broken for the other two.
 */
function patientMatch(q: string) {
  const mode = 'insensitive' as const;

  return {
    OR: [
      { fullName: { contains: q, mode } },
      { publicId: { contains: q, mode } },
      { mrn: { contains: q, mode } },
    ],
  };
}

/**
 * Resource-level DR-05 for a doctor's own book (audit F-01): appointments
 * booked under an employment that is still active. After a transfer or a
 * termination the former hospital's bookings leave the doctor's book (they
 * stay that hospital's, for its administrators to reassign); unstamped
 * legacy rows are outside every book, as under RLS. Conflict detection
 * (`bookedBetween`) is deliberately not scoped: a doctor's time is one.
 */
const CURRENT_EMPLOYMENT = { doctorEmployment: { is: { endedAt: null } } } as const;

/** A booking with no hospital to belong to: the doctor or the patient's record is missing there. */
export class AppointmentUnattributable extends Error {
  constructor() {
    super('The appointment has no hospital to belong to');
  }
}

/**
 * The target doctor does not practise at the appointment's hospital (F-07).
 * Ownership never crosses hospitals by reassignment: the booking is
 * cancelled and the patient rebooked at the other hospital instead.
 */
export class CrossHospitalReassignment extends Error {
  constructor() {
    super('The doctor does not practise at this appointment’s hospital');
  }
}

/**
 * D1: the patient already holds `MAX_OPEN_FUTURE_APPOINTMENTS` open future
 * appointments (any hospital). Surfaces as `409 appointment_limit_reached`.
 */
export class OpenAppointmentLimitReached extends Error {
  constructor() {
    super('The patient already holds the maximum number of open future appointments');
  }
}

/**
 * D1: serialises everything that gives one patient a NEW appointment. A
 * transaction-scoped advisory lock keyed by the patient (`patients.id`), so
 * it spans hospitals and bypasses RLS. Taken AFTER the doctor's schedule
 * lock (order: doctor → patient) by the only two creators, patient
 * self-booking and the doctor's own `create`. A lock-wait timeout surfaces
 * as the usual `isTransactionUnavailable` 503; no flow takes the two locks
 * in the other order, so it cannot deadlock.
 */
export async function lockPatientAppointments(tx: ScheduleTx, patientId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(hashtextextended('medora:patient-open-appts:' || ${patientId}::text, 0))::text AS locked`;
}

/**
 * D1: the patient's open future appointments across every hospital —
 * not soft-deleted, live status, starting after `now`. Read under `system`
 * ON THE CALLER'S TRANSACTION (one connection, issue #100 item 3): the
 * transaction's own scope sees one hospital, so the scope is swapped to
 * `system` for this one statement only and restored straight after
 * (`withSystemScopeStatement`). Keyed to the patient, a number only: every
 * writer holds `lockPatientAppointments`, so with that lock held the
 * committed rows are the whole picture.
 */
export function countOpenFutureAppointments(
  tx: ScheduleTx,
  patientId: string,
  now: Date = new Date(),
): Promise<number> {
  return withSystemScopeStatement(
    tx,
    async () =>
      await tx.appointment.count({
        where: { patientId, deletedAt: null, status: { in: [...LIVE_STATUSES] }, startsAt: { gt: now } },
      }),
  );
}

/** A doctor's time-off handover is filed as `NUDGED` too, but nobody was reminded. */
function isHandover(detail: unknown): boolean {
  return (detail as { resolution?: unknown } | null)?.resolution === 'handover';
}

/** Takes the patient lock, then refuses the booking at the cap (D1). */
export async function assertUnderOpenAppointmentCap(
  tx: ScheduleTx,
  patientId: string,
  max: number,
): Promise<void> {
  await lockPatientAppointments(tx, patientId);
  if ((await countOpenFutureAppointments(tx, patientId)) >= max) throw new OpenAppointmentLimitReached();
}
