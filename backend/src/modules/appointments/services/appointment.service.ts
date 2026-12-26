/**
 * The doctor's appointment book (RM M11.1–M11.4 — API §5).
 *
 * ## Three rules this module is built around
 *
 * **1. The doctor scope is in the query, the care scope is asserted.**
 * Reads are scoped by `doctorId` in the WHERE clause, so an appointment
 * that is not the caller's answers 404 without ever being loaded.
 * Booking additionally goes through `PatientScopeService.assertCanReach`
 * — RM M7.2's standing obligation on every clinical route — because
 * creating an appointment is a write against a patient's chart, and
 * holding `appointments.manageOwn` is not a care relationship.
 *
 * **2. Every transition is compare-and-set, and every one writes an
 * event.** The repository does both in one statement and one
 * transaction. This service's job is to decide *whether* the transition
 * is legal (the ADR-001 machine), *whether* the clock permits it
 * (`assertSlotDateArrived`), and what the history row should say.
 *
 * **3. The outbox event commits with the write it announces (D-05).**
 * API §5 is explicit: "notifications only after commit (outbox)". The
 * outbox *is* that mechanism: every event here is recorded with
 * `publishWithin` inside the transaction it describes, and the relay
 * delivers it only once that transaction has committed — so a
 * rolled-back approval cannot send a patient a confirmation, and a
 * crash after the commit cannot lose one. Audit and activity rows are
 * still written after the commit (RA-M28.2).
 *
 * ## Whose timezone, and why it is resolved once per request
 *
 * D8: the timezone of the hospital an appointment belongs to is the
 * source of truth for every wall-clock rule on it — `slotDateHasArrived`,
 * the weekly grid, the midnight limit, "today" on the summary. A row with
 * no hospital (legacy) falls back to the platform zone, flagged as
 * `timezoneSource: 'platform_fallback'` (see `hospital-timezone.ts`).
 * It is resolved once at the top of each handler and threaded down, so a
 * single request applies one definition of "today" to one decision.
 */

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import {
  type IfMatch,
  resolveIfMatch,
  lostRace,
  staleOrPrecondition,
  withVersion,
} from '../../../common/http/optimistic-concurrency';
import { ACTIVITY_RECORDER, type ActivityRecorder } from '../../../shared/activity';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { PatientScopeService, principalOf } from '../../../shared/authz';
import { isExclusionViolation, isPoolExhausted, isUniqueViolation } from '../../../shared/database';
import { commitIdempotencyWithin } from '../../../shared/idempotency';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import type { AppointmentPriority, AppointmentStatus } from '../../../generated/prisma/enums';
import {
  appointmentPriorityToWire,
  appointmentStatusToWire,
  PRIORITY_FROM_WIRE,
  STATUS_FROM_WIRE,
} from '../dto/appointment-enums';
import type {
  AppointmentDetailView,
  AppointmentSummaryView,
  AppointmentView,
} from '../dto/appointment.dto';
import type { RescheduleRequestView } from '../dto/patient-appointment.dto';
import type {
  AppointmentListQuery,
  CancelAppointmentInput,
  CreateAppointmentInput,
  ProposeSlotsInput,
  RejectAppointmentInput,
  RescheduleAppointmentInput,
} from '../dto/appointment.schema';
import {
  AppointmentRepository,
  AppointmentUnattributable,
  OpenAppointmentLimitReached,
  type BookRow,
  type ScheduleTx,
  type TransitionResult,
} from '../repositories/appointment.repository';
import { PatientBookingRepository } from '../repositories/patient-booking.repository';

import { assertSlotDateArrived, appointmentStatusMachine } from './appointment-status.machine';
import { addCivilDays, clinicDayBounds, startOfCivilDate } from './civil-day';
import { civilDate } from './clinic-calendar';
import { HospitalTimezoneResolver, type ResolvedTimezone } from './hospital-timezone';
import { toDetailView, toView } from './appointment-projection';
import { toRequestView } from './reschedule-request.projection';
import { isDoctorOverlapViolation, scheduleBusy } from './booking-errors';
import { appointmentLimitReached, isSlotTriggerRefusal } from './patient-booking.service';
import { SlotConflictChecker } from './slot-conflict.checker';

export interface PaginatedAppointments {
  readonly items: readonly AppointmentView[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

@Injectable()
export class AppointmentService {
  constructor(
    private readonly appointments: AppointmentRepository,
    private readonly bookings: PatientBookingRepository,
    private readonly conflicts: SlotConflictChecker,
    private readonly scope: PatientScopeService,
    private readonly zones: HospitalTimezoneResolver,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    @Inject(ACTIVITY_RECORDER) private readonly activity: ActivityRecorder,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
  ) {}

  /** API §5.1 — the book, in list or calendar form. */
  async list(user: AuthenticatedUser, query: AppointmentListQuery): Promise<PaginatedAppointments> {
    const doctorId = await this.requireDoctor(user);
    // D8: day / week / month windows are civil days in the doctor's current
    // hospital zone (the book being viewed), not UTC days.
    const window =
      query.view === 'list'
        ? calendarWindow(query, 'UTC')
        : calendarWindow(query, (await this.zones.forDoctor(doctorId)).timeZone);

    const { rows, totalItems } = await this.appointments.list(doctorId, {
      from: window.from,
      to: window.to,
      status: query.status?.map((value) => STATUS_FROM_WIRE[value] as AppointmentStatus),
      priority: query.priority?.map((value) => PRIORITY_FROM_WIRE[value] as AppointmentPriority),
      visitType: query.visitType,
      department: query.department,
      q: query.q,
      sort: query.sort,
      page: query.page,
      pageSize: query.pageSize,
      paginate: query.view === 'list',
    });

    const now = new Date();

    // D8: each row's day gates are read in its own hospital's zone, resolved
    // once for the page.
    const zones = await this.zones.forHospitals(rows.map((row) => row.hospitalId));

    return {
      items: rows.map((row) => toView(row, zones.get(row.hospitalId) as ResolvedTimezone, now)),
      page: query.view === 'list' ? query.page : 1,
      pageSize: query.view === 'list' ? query.pageSize : rows.length,
      totalItems,
      totalPages:
        query.view === 'list' ? Math.ceil(totalItems / query.pageSize) : rows.length === 0 ? 0 : 1,
    };
  }

  /** API §5.2 — one appointment with its full history. */
  async detail(user: AuthenticatedUser, publicId: string): Promise<AppointmentDetailView> {
    const doctorId = await this.requireDoctor(user);
    const row = await this.appointments.findForDoctor(doctorId, publicId);
    if (row === null) throw notFound();

    return withVersion(
      toDetailView(
        row,
        await this.zones.forHospital(row.hospitalId),
        new Date(),
        await this.pendingRequest(row.id),
      ),
      row.updatedAt,
    );
  }

  /**
   * The open reschedule request on an appointment the caller has already
   * been shown by `findForDoctor` — the doctor scope is that lookup's, so
   * this adds no wider read. A read only: staleness is settled by the
   * sweep, never from a detail GET.
   */
  private async pendingRequest(appointmentId: string): Promise<RescheduleRequestView | null> {
    const request = await this.bookings.openRequestFor(appointmentId);
    if (request === null) return null;

    return toRequestView(request, await this.bookings.slotTimings([request.requestedSlotId]));
  }

  /**
   * API §5.3 — book an appointment.
   *
   * Status `scheduled`, per the contract. A doctor booking into their
   * own book is not requesting anything of themselves, so `pending` —
   * which means "awaiting the doctor's answer" — would be the wrong
   * initial state and would put the row in the action queue of the
   * person who just created it.
   */
  async create(user: AuthenticatedUser, input: CreateAppointmentInput): Promise<AppointmentView> {
    const phase = { locked: false };
    try {
      return await this.book(user, input, phase);
    } catch (error) {
      // The reads before the schedule lock run on pooled connections that
      // the bookings already waiting on the lock hold. One that cannot get a
      // connection in DATABASE_CONNECTION_TIMEOUT_MS has written nothing, so
      // it is the same retryable 503 as a lock wait that gave up, never a
      // 500. Only before the lock: under it `underScheduleLock` maps it
      // already, and after the commit the booking exists, so a failure there
      // must not be answered as "nothing was written".
      if (!phase.locked && isPoolExhausted(error)) throw scheduleBusy();
      throw error;
    }
  }

  private async book(
    user: AuthenticatedUser,
    input: CreateAppointmentInput,
    phase: { locked: boolean },
  ): Promise<AppointmentView> {
    const doctorId = await this.requireDoctor(user);

    // DR-05, before anything is resolved or written: the patient holds a
    // record at the doctor's hospital, which the booking is stamped with.
    await this.scope.reachAt(principalOf(user), input.patientId);

    const patient = await this.appointments.patientByPublicId(input.patientId);
    // Unreachable in practice — `assertCanReach` already 404s for a
    // patient that does not exist — but the compiler does not know that
    // and neither should a later reader.
    if (patient === null) throw notFound('Patient not found');

    const scheduling = await this.appointments.schedulingFor(doctorId);
    if (scheduling === null) throw notADoctor();

    const visitTypeId = await this.appointments.visitTypeIdByName(input.visitType);
    if (visitTypeId === null) {
      throw AppException.validation(
        { visitType: ['Unknown visit type'] },
        'The visit type is not one this clinic offers',
      );
    }

    const departmentId =
      input.department === undefined
        ? await this.appointments.defaultDepartmentId(doctorId)
        : await this.resolveDepartment(input.department);

    const durationMin = input.durationMin ?? scheduling.defaultDurationMin;
    // D8: the booking is stamped with the doctor's current employment
    // hospital, so that hospital's zone decides the grid and the midnight limit.
    const zone = await this.zones.forDoctor(doctorId);
    const timeZone = zone.timeZone;
    const actorName = await this.actorName(user);

    // BE-1: the check and the insert hold the doctor's schedule lock
    // together, so a concurrent booking for this doctor either committed
    // before the check (and is seen by it) or waits until this commits.
    phase.locked = true;
    const created = await this.conflicts.underScheduleLock([doctorId], async (tx) => {
      // D1: the patient's own lock (doctor → patient) and the cap on open
      // future appointments, across hospitals — before anything is written.
      // Only a future appointment becomes an open one: a staff back-entry of a
      // past appointment is not counted by the cap, so it is not refused by it
      // (the same `dateTime > now` guard `reschedule` applies).
      if (input.dateTime > new Date()) {
        await this.appointments.assertUnderOpenCap(tx, patient.id);
      }
      const current = (await this.appointments.schedulingFor(doctorId, tx)) ?? scheduling;

      await this.conflicts.assertBookable({
        doctorId,
        scheduling: current,
        timeZone,
        candidate: { startsAt: input.dateTime, durationMin },
        tx,
      });

      const row = await this.appointments.create(
        {
          publicId: await this.appointments.nextReference(tx),
          patientId: patient.id,
          doctorId,
          departmentId,
          visitTypeId,
          startsAt: input.dateTime,
          durationMin,
          status: 'SCHEDULED',
          priority: PRIORITY_FROM_WIRE[input.priority] ?? 'NORMAL',
          reason: input.reason,
          notes: input.notes ?? null,
          isNewPatient: input.isNewPatient,
          isFollowUp: input.isFollowUp,
          actorId: user.id,
          actorName,
        },
        tx,
      );

      // D-05 / D-06: the event and the Idempotency-Key result commit with
      // the booking, under the same lock.
      await this.publishWithin(tx, 'appointment.created', row, zone);
      await commitIdempotencyWithin(tx, toView(row, zone, new Date()));

      return row;
    }).catch((error: unknown) => {
      if (error instanceof OpenAppointmentLimitReached) throw appointmentLimitReached();
      // L2: `reachAt` above proved the stamp existed; it is gone only if the
      // doctor's standing or the patient's record changed in between (an
      // employment ended, a second one began). A client error that says
      // the booking was not made — never a 500, and never an unattributed
      // appointment.
      if (error instanceof AppointmentUnattributable) {
        throw AppException.conflict(
          'The appointment cannot be booked: the doctor has no clinical hospital holding this patient’s record',
          'conflict',
        );
      }
      // The database's doctor-overlap exclusion (`appointments_no_overlap`,
      // WS4-L2): the time clashes with one of the doctor's appointments this
      // caller cannot see (another hospital's), or a writer outside the lock.
      // A 409, never a 500.
      if (isExclusionViolation(error, 'appointments_no_overlap') || isDoctorOverlapViolation(error)) {
        throw AppException.conflict('The doctor is already booked at that time', 'slot_conflict');
      }
      throw error;
    });

    await this.afterCommit({
      user,
      row: created,
      action: 'appointment.create',
      summary: 'Booked an appointment',
    });

    return toView(created, zone, new Date());
  }

  /** API §5.4 — approve a pending request. */
  approve(
    user: AuthenticatedUser,
    publicId: string,
    precondition?: IfMatch,
  ): Promise<AppointmentView> {
    return this.move({
      precondition,
      user,
      publicId,
      to: 'CONFIRMED',
      action: 'APPROVE',
      auditAction: 'appointment.approve',
      topic: 'appointment.confirmed',
      summary: 'Approved an appointment request',
      reason: null,
    });
  }

  /** API §5.5 — reject a pending request. P4: category required. */
  reject(
    user: AuthenticatedUser,
    publicId: string,
    input: RejectAppointmentInput,
    precondition?: IfMatch,
  ): Promise<AppointmentView> {
    const reason = input.reason ?? categoryLabel(input.reasonCategory);

    return this.move({
      precondition,
      user,
      publicId,
      to: 'CANCELLED',
      action: 'REJECT',
      auditAction: 'appointment.reject',
      topic: 'appointment.rejected',
      summary: 'Rejected an appointment request',
      reason,
      cancelledReason: reason,
      detail: { reasonCategory: input.reasonCategory },
      metadata: { reasonCategory: input.reasonCategory },
    });
  }

  /** API §5.7 — cancel. P4: the reason is mandatory. */
  cancel(
    user: AuthenticatedUser,
    publicId: string,
    input: CancelAppointmentInput,
    precondition?: IfMatch,
  ): Promise<AppointmentView> {
    return this.move({
      precondition,
      user,
      publicId,
      to: 'CANCELLED',
      action: 'CANCEL',
      auditAction: 'appointment.cancel',
      topic: 'appointment.cancelled',
      summary: 'Cancelled an appointment',
      reason: input.reason,
      cancelledReason: input.reason,
    });
  }

  /** API §5.7 — mark completed. Only once the slot date has arrived. */
  complete(
    user: AuthenticatedUser,
    publicId: string,
    precondition?: IfMatch,
  ): Promise<AppointmentView> {
    return this.move({
      precondition,
      user,
      publicId,
      to: 'COMPLETED',
      action: 'COMPLETE',
      auditAction: 'appointment.complete',
      topic: 'appointment.completed',
      summary: 'Completed an appointment',
      reason: null,
    });
  }

  /** API §5.7 — mark no-show. Same clock gate as completion. */
  noShow(
    user: AuthenticatedUser,
    publicId: string,
    precondition?: IfMatch,
  ): Promise<AppointmentView> {
    return this.move({
      precondition,
      user,
      publicId,
      to: 'NO_SHOW',
      action: 'NO_SHOW',
      auditAction: 'appointment.no_show',
      topic: 'appointment.no_show',
      summary: 'Marked an appointment as a no-show',
      reason: null,
    });
  }

  /**
   * API §5.6 — move an appointment to a new slot.
   *
   * The new slot is conflict-checked against the doctor's grid exactly
   * as a fresh booking is, excluding the appointment being moved — a
   * reschedule that landed on top of another patient would be a double
   * booking created by the very endpoint meant to resolve one.
   */
  async reschedule(
    user: AuthenticatedUser,
    publicId: string,
    input: RescheduleAppointmentInput,
    precondition?: IfMatch,
  ): Promise<AppointmentView> {
    const doctorId = await this.requireDoctor(user);
    const current = await this.appointments.findForDoctor(doctorId, publicId);
    if (current === null) throw notFound();

    // ADR-055: the version the client edited from, checked here early and
    // again under the doctor's lock and in the move's own UPDATE.
    const expected = resolveIfMatch(precondition, current.updatedAt, 'appointment.reschedule');

    const scheduling = await this.appointments.schedulingFor(doctorId);
    if (scheduling === null) throw notADoctor();

    // D8: the appointment's own hospital.
    const zone = await this.zones.forHospital(current.hospitalId);
    const timeZone = zone.timeZone;

    appointmentStatusMachine.assert(current.status, 'RESCHEDULED');

    const actorName = await this.actorName(user);

    // BE-1: check and move under the doctor's schedule lock. The row is
    // read again inside it, so the status the compare-and-set expects and
    // the slot being vacated are the ones that are true now — not as of
    // the read above, which another request may have overtaken.
    const { result, previous } = await this.conflicts.underScheduleLock([doctorId], async (tx) => {
      const locked = await this.appointments.findForDoctor(doctorId, publicId, tx);
      if (locked === null) throw notFound();
      appointmentStatusMachine.assert(locked.status, 'RESCHEDULED');

      // D-04 / WS4-L4: the row this request validated must be the row it
      // moves. Two reschedules of one appointment serialise on the
      // doctor's lock, and both used to "win" — the second silently
      // replacing the first's time with one chosen against a state it
      // never saw. Compared under the lock, and the compare-and-set below
      // repeats the status predicate, so nothing moves it in between.
      if (
        locked.updatedAt.getTime() !== current.updatedAt.getTime() ||
        locked.startsAt.getTime() !== current.startsAt.getTime()
      ) {
        throw staleOrPrecondition(precondition, staleWrite, locked.updatedAt);
      }

      // R-01: the hospital and employment the move's slot must belong to.
      const binding = await this.appointments.slotBinding(locked.id, tx);
      if (binding === null) throw notFound();

      const durationMin = input.durationMin ?? locked.durationMin;

      // D1: moving a past, never-closed appointment into the future gives
      // the patient a NEW open future appointment (a past one is not
      // counted), so the cap applies exactly as in `create`. Under the
      // doctor's lock already held (doctor → patient). A future appointment
      // is already counted and stays one: no check.
      if (locked.startsAt <= new Date() && input.dateTime > new Date()) {
        await this.appointments.assertUnderOpenCap(tx, locked.patient.id);
      }

      await this.conflicts.assertBookable({
        doctorId,
        scheduling: (await this.appointments.schedulingFor(doctorId, tx)) ?? scheduling,
        timeZone,
        candidate: { startsAt: input.dateTime, durationMin },
        excludeAppointmentId: locked.id,
        tx,
      });

      // R-01: a published slot belongs to one time. Moving the
      // appointment releases the slot it held (a patient may book it
      // again) and, when the new time is exactly a free published slot of
      // the same employment, takes that one — so it is no longer offered
      // to patients. Any other time is a slot-less hospital appointment,
      // as a doctor-created booking is, and as `reassignTo` leaves one.
      const publishedSlotId =
        binding.hospitalId === null || binding.doctorEmploymentId === null
          ? null
          : await this.appointments.freeSlotAt(
              {
                hospitalId: binding.hospitalId,
                doctorEmploymentId: binding.doctorEmploymentId,
                startsAt: input.dateTime,
                durationMin,
                appointmentId: locked.id,
              },
              tx,
            );

      const moved = await this.appointments.transition(
        {
          appointmentId: locked.id,
          from: locked.status,
          to: 'RESCHEDULED',
          action: 'RESCHEDULE',
          actorId: user.id,
          actorName,
          reason: input.reason,
          detail: {
            previousStartsAt: locked.startsAt.toISOString(),
            startsAt: input.dateTime.toISOString(),
            durationMin,
          },
          startsAt: input.dateTime,
          durationMin,
          publishedSlotId,
          // A slot that has moved invalidates any proposal the patient is
          // still looking at, and any reschedule request they filed (#71):
          // superseded inside this transaction, under the schedule lock.
          supersedePending: true,
          ...(expected === undefined ? {} : { expectedUpdatedAt: expected }),
        },
        tx,
      );

      // D-05: the event in the move's own commit (the proposals and
      // requests it invalidates were superseded by `supersedePending`).
      // The zone of `current.hospitalId`, resolved before the lock (#281):
      // `publishWithin` uses it only for that same hospital, so no second
      // pooled connection is needed while the lock is held. Any other
      // hospital is still read as before.
      if (moved !== null) {
        await this.publishWithin(tx, 'appointment.rescheduled', moved.row, {
          hospitalId: current.hospitalId,
          timeZone,
        });
      }

      return { result: moved, previous: locked };
    }).catch((error: unknown) => {
      if (error instanceof OpenAppointmentLimitReached) throw appointmentLimitReached();
      // R-01: the database's own guards — the one-live-booking-per-slot
      // index (23505) and the phase-21 slot/employment trigger (23514) —
      // refused the move. Nothing was written (the transaction rolled
      // back), so this is the new time being unavailable, not a 500.
      if (
        isUniqueViolation(error) ||
        isSlotTriggerRefusal(error) ||
        isExclusionViolation(error, 'appointments_no_overlap') ||
        isDoctorOverlapViolation(error)
      ) {
        throw AppException.conflict(
          'The new time is no longer available for this doctor; choose another',
          'slot_conflict',
        );
      }
      throw error;
    });

    if (result === null) {
      throw await lostRace(precondition, staleWrite, () => this.appointments.findForDoctor(doctorId, publicId));
    }

    await this.afterCommit({
      user,
      row: result.row,
      action: 'appointment.reschedule',
      summary: 'Rescheduled an appointment',
      metadata: { previousStartsAt: previous.startsAt.toISOString() },
    });

    return withVersion(toView(result.row, zone, new Date()), result.row.updatedAt);
  }

  /**
   * API §5.8 — propose up to three alternative times.
   *
   * **Only from `pending`.** ADR-001 RA-001.1 records that no source
   * enumerates the origin states for this transition and instructs the
   * safe reading: accept it from the one state where the contract's own
   * flow is unambiguous — a patient request the doctor cannot
   * accommodate — and widen it once product confirms. The machine's
   * table is where that widening happens, and it is one line.
   */
  async proposeSlots(
    user: AuthenticatedUser,
    publicId: string,
    input: ProposeSlotsInput,
    precondition?: IfMatch,
  ): Promise<AppointmentDetailView> {
    const doctorId = await this.requireDoctor(user);
    const current = await this.appointments.findForDoctor(doctorId, publicId);
    if (current === null) throw notFound();
    const expected = resolveIfMatch(precondition, current.updatedAt, 'appointment.propose_slots');

    appointmentStatusMachine.assert(current.status, 'AWAITING_PATIENT');

    const scheduling = await this.appointments.schedulingFor(doctorId);
    if (scheduling === null) throw notADoctor();

    const zone = await this.zones.forHospital(current.hospitalId);
    const timeZone = zone.timeZone;

    // Every proposed slot is checked before any of them is offered. A
    // proposal the patient accepts and the server then refuses is the
    // worst possible outcome of this endpoint — the patient has been
    // told a time that was never available.
    for (const [index, slot] of input.slots.entries()) {
      await this.conflicts.assertBookable({
        doctorId,
        scheduling,
        timeZone,
        candidate: { startsAt: slot, durationMin: current.durationMin },
        excludeAppointmentId: current.id,
        slotIndex: index,
      });
    }

    const actorName = await this.actorName(user);

    // WS4-L3: the move to `awaiting-patient`, the proposal it offers and
    // the event announcing it are one commit. Separately, a crash after
    // the first left an appointment waiting on a patient for a proposal
    // that did not exist.
    const result = await this.appointments.atomically(async (tx) => {
      const moved = await this.appointments.transition(
        {
          appointmentId: current.id,
          from: current.status,
          to: 'AWAITING_PATIENT',
          action: 'RESCHEDULE',
          actorId: user.id,
          actorName,
          reason: input.reason ?? null,
          detail: { slots: input.slots.map((slot) => slot.toISOString()) },
          expectedDoctorId: doctorId,
          ...(expected === undefined ? {} : { expectedUpdatedAt: expected }),
        },
        tx,
      );
      if (moved === null) return null;

      await this.appointments.createProposal(
        { appointmentId: current.id, proposedBy: user.id, slots: input.slots },
        tx,
      );
      await this.publishWithin(tx, 'appointment.slots_proposed', moved.row);

      return moved;
    });

    if (result === null) {
      throw await lostRace(precondition, staleWrite, () => this.appointments.findForDoctor(doctorId, publicId));
    }

    await this.afterCommit({
      user,
      row: result.row,
      action: 'appointment.propose_slots',
      summary: 'Proposed alternative appointment times',
      metadata: { slots: input.slots.length },
    });

    const refreshed = await this.appointments.findForDoctor(doctorId, publicId);
    if (refreshed === null) throw notFound();

    return withVersion(
      toDetailView(refreshed, zone, new Date(), await this.pendingRequest(refreshed.id)),
      refreshed.updatedAt,
    );
  }

  /** API §5.11 — the cards above the book. */
  async summary(user: AuthenticatedUser): Promise<AppointmentSummaryView> {
    const doctorId = await this.requireDoctor(user);
    const now = new Date();
    // D8: "today" and "this week" are the doctor's current hospital's.
    const bounds = clinicDayBounds((await this.zones.forDoctor(doctorId)).timeZone, now);

    return this.appointments.summaryFor(doctorId, bounds);
  }

  /**
   * The shared body of every status action.
   *
   * Written once because the sequence is identical for all six and the
   * *order* is the part that matters: resolve the row, ask the machine,
   * ask the clock, compare-and-set, then — and only then — audit and
   * publish. Six copies of that would be six chances to publish before
   * the commit.
   */
  private async move(input: {
    /** ADR-055: the request's `If-Match`, if it carried one. */
    readonly precondition: IfMatch | undefined;
    readonly user: AuthenticatedUser;
    readonly publicId: string;
    readonly to: AppointmentStatus;
    readonly action: 'APPROVE' | 'REJECT' | 'CANCEL' | 'COMPLETE' | 'NO_SHOW';
    readonly auditAction: string;
    readonly topic: string;
    readonly summary: string;
    readonly reason: string | null;
    readonly cancelledReason?: string;
    readonly detail?: Readonly<Record<string, unknown>>;
    readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  }): Promise<AppointmentView> {
    const doctorId = await this.requireDoctor(input.user);
    const current = await this.appointments.findForDoctor(doctorId, input.publicId);
    if (current === null) throw notFound();
    const expected = resolveIfMatch(
      input.precondition,
      current.updatedAt,
      `appointment.${input.action.toLowerCase()}`,
    );

    const zone = await this.zones.forHospital(current.hospitalId);
    const now = new Date();

    appointmentStatusMachine.assert(current.status, input.to);
    assertSlotDateArrived(input.to, current.startsAt, zone.timeZone, now);

    const actorName = await this.actorName(input.user);
    const terminal = appointmentStatusMachine.isTerminal(input.to);

    // D-05 / WS4-L3: the compare-and-set, the proposals and patient requests
    // a terminal state supersedes (#71 / ADR-049) and the outbox event — one
    // commit. A terminal move holds the appointment's doctor schedule lock
    // first (M1), as `transition` does for a supersede on its own.
    const work = async (tx: ScheduleTx): Promise<TransitionResult | null> => {
      const moved = await this.appointments.transition(
        {
          appointmentId: current.id,
          from: current.status,
          to: input.to,
          action: input.action,
          actorId: input.user.id,
          actorName,
          reason: input.reason,
          ...(input.detail === undefined ? {} : { detail: input.detail }),
          ...(input.cancelledReason === undefined
            ? {}
            : { cancelledReason: input.cancelledReason }),
          supersedePending: terminal,
          expectedDoctorId: doctorId,
          ...(expected === undefined ? {} : { expectedUpdatedAt: expected }),
        },
        tx,
      );
      if (moved === null) return null;

      // #281: the zone of `current.hospitalId`, resolved before the lock. A
      // terminal move runs under the doctor's schedule lock, so a fresh zone
      // read here would need a second pooled connection while the lock is
      // held. Any other hospital is still read as before.
      await this.publishWithin(tx, input.topic, moved.row, {
        hospitalId: current.hospitalId,
        timeZone: zone.timeZone,
      });

      return moved;
    };
    const result = terminal
      ? await this.appointments.underAppointmentDoctorLock(current.id, work)
      : await this.appointments.atomically(work);

    if (result === null) {
      throw await lostRace(input.precondition, staleWrite, () =>
        this.appointments.findForDoctor(doctorId, input.publicId),
      );
    }

    await this.afterCommit({
      user: input.user,
      row: result.row,
      action: input.auditAction,
      summary: input.summary,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    });

    return withVersion(toView(result.row, zone, now), result.row.updatedAt);
  }

  /**
   * Audit and activity — in that order, after the commit (the outbox
   * event is already in it; see `publishWithin`).
   *
   * The audit row records *that* the appointment moved and carries no
   * clinical content: the reference and the status, never the patient's
   * name or the reason text a clinician typed (MG §11.6).
   */
  private async afterCommit(input: {
    readonly user: AuthenticatedUser;
    readonly row: BookRow;
    readonly action: string;
    readonly summary: string;
    readonly metadata?: Readonly<Record<string, string | number | boolean | null>>;
  }): Promise<void> {
    await this.audit.record({
      action: input.action,
      actor: { userId: input.user.id, role: input.user.role },
      entityType: 'appointment',
      entityId: input.row.publicId,
      metadata: {
        status: appointmentStatusToWire(input.row.status),
        priority: appointmentPriorityToWire(input.row.priority),
        ...input.metadata,
      },
    });

    await this.activity.record({
      userId: input.user.id,
      kind: 'profile',
      summary: input.summary,
      detail: input.row.publicId,
    });
  }

  /**
   * D-05 — the event, recorded inside the transaction whose write it
   * announces, so the two commit or roll back together.
   *
   * `known` (#281): a zone the caller resolved BEFORE taking the schedule
   * lock, used when it is the row's own hospital — so the lock holder does
   * not wait for a second pooled connection (held by the bookings queued on
   * its lock) to read a value it already has. Any other hospital is read
   * as before.
   */
  private async publishWithin(
    tx: ScheduleTx,
    topic: string,
    row: BookRow,
    known?: { readonly hospitalId: string | null; readonly timeZone: string },
  ): Promise<void> {
    const timezone =
      known !== undefined && known.hospitalId !== null && known.hospitalId === row.hospitalId
        ? known.timeZone
        : await this.bookings.notificationTimezone(row.hospitalId);
    await this.outbox.publishWithin(tx, {
      topic,
      payload: {
        appointmentId: row.publicId,
        patientId: row.patient.publicId,
        doctorId: row.doctor.id,
        startsAt: row.startsAt.toISOString(),
        // #77: the hospital's IANA zone, so the notice reads in local time.
        // From the row itself, not re-read by id: inside the transaction a
        // fresh read on another connection cannot see an uncommitted row.
        timezone,
        status: appointmentStatusToWire(row.status),
      },
      dedupeKey: `${topic}:${row.publicId}:${row.updatedAt.toISOString()}`,
    });
  }

  /**
   * The display name to snapshot onto the history row (ADR-003 §4).
   *
   * Read from `users` per mutation rather than carried on the token: the
   * token is minted at login and a name changed since then would write a
   * stale snapshot, which is the one thing a snapshot must not be. It
   * falls back to the public id so an event row always names *someone* —
   * an unattributed transition is a defect, not a system action.
   */
  private async actorName(user: AuthenticatedUser): Promise<string> {
    return (await this.appointments.displayNameForUser(user.id)) ?? user.publicId;
  }

  private async requireDoctor(user: AuthenticatedUser): Promise<string> {
    const doctorId = await this.appointments.doctorIdForUser(user.id);
    if (doctorId === null) throw notADoctor();

    return doctorId;
  }

  private async resolveDepartment(name: string): Promise<string> {
    const id = await this.appointments.departmentIdByName(name);
    if (id !== null) return id;

    throw AppException.validation(
      { department: ['Unknown department'] },
      'The department is not one this clinic runs',
    );
  }
}

/**
 * A human sentence for a rejection whose body carried only a category.
 *
 * `reason` is optional on API §5.5, and `appointment_events.reason` is
 * what the history renders — a blank line there would make a rejection
 * look unexplained when it was in fact categorised.
 */
function categoryLabel(category: string): string {
  switch (category) {
    case 'schedule_conflict':
      return 'Schedule conflict';
    case 'outside_specialty':
      return 'Outside this specialty';
    case 'insufficient_information':
      return 'Insufficient information';
    case 'patient_unreachable':
      return 'Patient unreachable';
    default:
      return 'Rejected by the clinic';
  }
}

/**
 * The calendar date a `date` query anchors on. `z.coerce.date()` turns a
 * date-only string (`2026-11-30`) into exactly UTC midnight: that is "the
 * calendar date as sent", so its UTC date is kept. Any other instant (a full
 * datetime such as `2026-11-30T01:00+03:00`) is read as a moment and anchors
 * on its civil date in the hospital's zone, not on its UTC date.
 */
function anchorDate(date: Date, timeZone: string): string {
  return date.getTime() % 86_400_000 === 0 ? date.toISOString().slice(0, 10) : civilDate(date, timeZone);
}

/**
 * The window a calendar view covers, as civil days in `timeZone` (D8).
 *
 * `day`, `week` and `month` are anchored on `date` (its calendar date as
 * sent; defaulting to today in `timeZone`) and ignore `from`/`to`; `list`
 * uses `from`/`to` as given. A week runs Monday to Monday, matching the
 * `Weekday` enum's own ordering. Boundaries are civil-date starts, so a
 * 23- or 25-hour DST day is covered exactly (never `+ 24h`).
 */
export function calendarWindow(
  query: AppointmentListQuery,
  timeZone: string,
  now: Date = new Date(),
): {
  from: Date | undefined;
  to: Date | undefined;
} {
  if (query.view === 'list') return { from: query.from, to: query.to };

  const anchor = query.date !== undefined ? anchorDate(query.date, timeZone) : civilDate(now, timeZone);

  if (query.view === 'day') {
    return {
      from: startOfCivilDate(anchor, timeZone),
      to: startOfCivilDate(addCivilDays(anchor, 1), timeZone),
    };
  }

  if (query.view === 'week') {
    // `getUTCDay()` of the civil date is Sunday-based; the clinic's week starts Monday.
    const offset = (new Date(`${anchor}T00:00:00Z`).getUTCDay() + 6) % 7;
    const monday = addCivilDays(anchor, -offset);

    return {
      from: startOfCivilDate(monday, timeZone),
      to: startOfCivilDate(addCivilDays(monday, 7), timeZone),
    };
  }

  const firstOfMonth = `${anchor.slice(0, 7)}-01`;
  const [year, month] = anchor.split('-').map(Number);
  const nextMonth = new Date(Date.UTC(year ?? 1970, month ?? 1, 1)).toISOString().slice(0, 10);

  return {
    from: startOfCivilDate(firstOfMonth, timeZone),
    to: startOfCivilDate(nextMonth, timeZone),
  };
}

/**
 * 404 for an appointment outside the caller's book.
 *
 * Byte-identical to a genuinely missing one, and carrying no reference:
 * a caller who could tell the two apart could walk `APT-3000`,
 * `APT-3001`, … and learn the clinic's booking volume without reading a
 * single appointment. The same reasoning ADR-022 records for charts.
 */
function notFound(message = 'Appointment not found'): AppException {
  return AppException.notFound(message);
}

function notADoctor(): AppException {
  return AppException.notFound('No doctor profile for this account');
}

/**
 * The compare-and-set lost.
 *
 * Someone else moved the row between this request reading it and
 * writing it. 409 rather than a retry: the caller acted on a view that
 * is now wrong, and re-applying their intent to a state they never saw
 * is how an appointment gets cancelled twice for two different reasons.
 */
function staleWrite(): AppException {
  return AppException.conflict(
    'The appointment changed while this request was in flight; reload and try again',
    'stale_write',
  );
}
