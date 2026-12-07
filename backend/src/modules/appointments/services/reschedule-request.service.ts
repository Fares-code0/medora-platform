/**
 * The clinic's side of a patient reschedule request (ADR-049).
 *
 * Who may answer (owner decision D6), and only these two:
 *
 *  - **the doctor** of the appointment — scoped exactly like the doctor's own
 *    book (`AppointmentService`): the caller's `doctors` row, appointments
 *    under a current employment, in the WHERE;
 *  - **reception staff** of that doctor's hospital — an active affiliation
 *    there (`TenantContextResolver`, as `AppointmentOversightService` reads
 *    it) and, through the route's `@Can('appointments.manageOwn')`, the
 *    capability. Their scope is the hospital's *desk*: the request's and the
 *    appointment's hospital, the appointment's doctor employed there now.
 *
 * Any other role — a hospital admin included, even one holding the
 * capability through a per-user override — is `403 forbidden`. A request
 * outside the caller's scope is the same 404 as an unknown one.
 *
 * A request lapses 48 hours after it was filed (D7): it can no longer be
 * approved or rejected (`409 request_expired`) and shows as `superseded`
 * with `decisionReason: 'expired'`.
 *
 * Approval moves the SAME appointment row onto the requested slot, with
 * status `rescheduled` through the ADR-001 machine; the old slot is freed
 * by that move. If the requested slot was taken while the request waited,
 * the transaction rolls back, the answer is `409 slot_taken`, and the
 * request stays pending for the clinic to reject.
 */

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import {
  entityTag,
  type IfMatch,
  resolveIfMatch,
  withVersion,
} from '../../../common/http/optimistic-concurrency';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { TenantContextResolver } from '../../../shared/authz';
import { isExclusionViolation, runAsSystem } from '../../../shared/database';
import { OUTBOX, type OutboxPort } from '../../../shared/outbox';
import type { RescheduleRequestView } from '../dto/patient-appointment.dto';
import type { RejectRescheduleRequestInput } from '../dto/patient-appointment.schema';
import type {
  StaffRescheduleRequestPage,
  StaffRescheduleRequestView,
} from '../dto/staff-reschedule-request.dto';
import {
  LEGACY_QUEUE_LIMIT,
  STAFF_QUEUE_DEFAULT_PAGE_SIZE,
  type StaffRescheduleRequestListQuery,
} from '../dto/staff-reschedule-request.schema';
import {
  PatientBookingRepository,
  SlotUnavailable,
  type ActionAppointmentRow,
  type RequestRow,
  type StaffScope,
} from '../repositories/patient-booking.repository';

import { appointmentStatusMachine } from './appointment-status.machine';
import { isDoctorOverlapViolation, isSlotUniqueViolation, isTransactionUnavailable } from './booking-errors';
import { isSlotTriggerRefusal } from './patient-booking.service';
import {
  isRescheduleRequestLapsed,
  PATIENT_RESCHEDULABLE,
  RESCHEDULE_REQUEST_EXPIRED_REASON,
} from './patient-appointment.policy';
import { toRequestView } from './reschedule-request.projection';
import { toStaffRequestView } from './staff-reschedule-request.projection';
import { scheduleBusy } from './slot-conflict.checker';

/** The appointment can no longer move: the request is superseded. */
class AppointmentNotMovable extends Error {}

function requestNotFound(): AppException {
  return AppException.notFound('Reschedule request not found');
}

function requestExpired(): AppException {
  return AppException.conflict(
    'The reschedule request expired 48 hours after it was filed; the patient may file a new one',
    'request_expired',
  );
}

function slotTaken(): AppException {
  return AppException.conflict(
    'The requested slot is no longer available; reject the request instead',
    'slot_taken',
  );
}

@Injectable()
export class RescheduleRequestService {
  constructor(
    private readonly requests: PatientBookingRepository,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    @Inject(OUTBOX) private readonly outbox: OutboxPort,
    private readonly tenants: TenantContextResolver,
  ) {}

  /** `GET /appointments/reschedule-requests?status=` — the caller's own book. */
  async list(
    user: AuthenticatedUser,
    query: StaffRescheduleRequestListQuery,
  ): Promise<StaffRescheduleRequestPage | readonly StaffRescheduleRequestView[]> {
    const scope = await this.resolveQueueActor(user);
    // A convenience only (D7): the sweep job and the transactional checks in
    // approve / reject / create are the source of truth. Scoped to the
    // caller's own queue and idempotent, so it is harmless to repeat.
    await this.requests.supersedeStale({ scope });
    const paged = query.page !== undefined || query.pageSize !== undefined;
    const page = query.page ?? 1;
    const pageSize = paged
      ? (query.pageSize ?? STAFF_QUEUE_DEFAULT_PAGE_SIZE)
      : LEGACY_QUEUE_LIMIT;
    const { rows, totalItems } = await this.requests.staffRequestsPage(
      scope,
      query.status,
      page,
      pageSize,
      paged,
    );
    const [slots, hospitals] = await Promise.all([
      this.requests.slotTimings(rows.map((row) => row.requestedSlotId)),
      this.requests.hospitalViews(rows.map((row) => row.hospitalId)),
    ]);
    const now = new Date();
    const items = rows.map((row) =>
      toStaffRequestView(row, slots, hospitals.get(row.hospitalId) ?? { name: '', timezone: 'UTC' }, now),
    );
    // Legacy contract (no page params): the bare array the PR #92 web
    // queue reads. Items are a superset of the old shape, so it is additive.
    if (!paged) return items;
    return {
      items,
      page,
      pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / pageSize),
    };
  }

  /** `POST /appointments/reschedule-requests/:id/approve`. */
  async approve(
    user: AuthenticatedUser,
    requestId: string,
    precondition?: IfMatch,
  ): Promise<RescheduleRequestView> {
    const scope = await this.resolveQueueActor(user);
    const request = await this.requests.requestForScope(scope, requestId);
    if (request === null) throw requestNotFound();
    // ADR-055: the version the staff member decided on. Early here, and
    // again under the request's row lock in `requests.approve`.
    const expected = resolveIfMatch(precondition, request.updatedAt, 'reschedule_request.approve');
    if (request.status !== 'pending') throw notPending(request);
    if (isRescheduleRequestLapsed(request.createdAt, new Date())) {
      await this.requests.expireIfLapsed(request.id);
      throw requestExpired();
    }
    // The doctor whose schedule lock the approval takes: the caller's own,
    // or — for the desk — the appointment's, as the request row names it.
    const doctorId = scope.kind === 'doctor' ? scope.doctorId : request.appointmentDoctorId;

    const slot = await this.requests.slot(request.requestedSlotId);
    if (slot === null || !slot.bookable || slot.withdrawn) throw slotTaken();

    const actorName = (await this.requests.displayName(user.id)) ?? user.publicId;
    // #77: the hospital's IANA zone for the notice, read before the
    // transaction (the slot's hospital is the appointment's: assertMovable).
    const approvedTimezone = await this.requests.notificationTimezone(slot.hospitalId);
    let result: Awaited<ReturnType<PatientBookingRepository['approve']>>;
    try {
      result = await this.requests.approve({
        requestId: request.id,
        doctorId,
        ...(scope.kind === 'desk' ? { hospitalId: scope.hospitalId } : {}),
        slot,
        userId: user.id,
        actorName,
        ...(expected === undefined ? {} : { expectedUpdatedAt: expected }),
        assertMovable: (appointment: ActionAppointmentRow) => {
          if (
            !PATIENT_RESCHEDULABLE.includes(appointment.status) ||
            appointment.startsAt.getTime() <= Date.now() ||
            // #71: the appointment no longer sits in the requested slot's
            // book (an admin reassigned it to another doctor's employment).
            appointment.hospitalId !== slot.hospitalId ||
            appointment.doctorEmploymentId !== slot.doctorEmploymentId
          ) {
            throw new AppointmentNotMovable();
          }
          appointmentStatusMachine.assert(appointment.status, 'RESCHEDULED');
        },
        // D-05: the patient is told in the move's own commit.
        within: (tx, moved) =>
          this.outbox.publishWithin(tx, {
            topic: 'appointment.reschedule_request.approved',
            payload: {
              appointmentId: moved.publicId,
              patientId: moved.patient.publicId,
              doctorId: moved.doctorId,
              startsAt: moved.startsAt.toISOString(),
              timezone: approvedTimezone,
              status: 'rescheduled',
            },
            dedupeKey: `appointment.reschedule_request.approved:${request.id}`,
          }),
      });
    } catch (error: unknown) {
      if (error instanceof AppointmentNotMovable) {
        await this.requests.supersede(request.id);
        throw notMovable();
      }
      // #81: a lock wait or transaction that gave up is a retryable 503;
      // only the slot indexes, the phase-21 slot/employment trigger (#71)
      // and the doctor-overlap exclusion are the slot being unavailable.
      if (isTransactionUnavailable(error)) throw scheduleBusy();
      if (
        error instanceof SlotUnavailable ||
        isSlotUniqueViolation(error) ||
        isSlotTriggerRefusal(error) ||
        isExclusionViolation(error, 'appointments_no_overlap') ||
        isDoctorOverlapViolation(error)
      ) {
        throw slotTaken();
      }
      throw error;
    }

    if (result.kind === 'precondition_failed') {
      const now = await this.requests.requestForScope(scope, requestId).catch(() => null);
      throw AppException.preconditionFailed(now === null ? undefined : entityTag(now.updatedAt));
    }
    if (result.kind === 'not_pending') throw notPending(request);
    if (result.kind === 'expired') throw requestExpired();
    if (result.kind === 'stale') {
      throw AppException.conflict(
        'The appointment changed while this request was in flight; reload and try again',
        'stale_write',
      );
    }

    const appointment = result.appointment;
    await this.audit.record({
      action: 'appointment.reschedule_request_approve',
      actor: { userId: user.id, role: user.role },
      entityType: 'appointment',
      entityId: appointment.publicId,
      hospitalId: appointment.hospitalId,
      metadata: {
        requestId: request.id,
        status: 'rescheduled',
        previousStartsAt: result.previousStartsAt.toISOString(),
        actorKind: scope.kind,
      },
    });

    return this.view(request.id, scope);
  }

  /** `POST /appointments/reschedule-requests/:id/reject` — the appointment is untouched. */
  async reject(
    user: AuthenticatedUser,
    requestId: string,
    input: RejectRescheduleRequestInput,
    precondition?: IfMatch,
  ): Promise<RescheduleRequestView> {
    const scope = await this.resolveQueueActor(user);
    const request = await this.requests.requestForScope(scope, requestId);
    if (request === null) throw requestNotFound();
    const expected = resolveIfMatch(precondition, request.updatedAt, 'reschedule_request.reject');
    if (request.status !== 'pending') throw notPending(request);
    if (isRescheduleRequestLapsed(request.createdAt, new Date())) {
      await this.requests.expireIfLapsed(request.id);
      throw requestExpired();
    }

    // #77: the hospital's IANA zone for the notice, read before the
    // transaction. The request's hospital is the appointment's (a request
    // never crosses hospitals, and an appointment never changes hospital).
    const rejectedTimezone = await this.requests.notificationTimezone(request.hospitalId);
    const rejected = await this.requests.reject(scope, request.id, user.id, input.reason, async (tx, row) => {
      // D-05: the patient is told in the rejection's own commit.
      const appointment = await this.requests.requestAppointmentWithin(tx, row.appointmentId);
      await this.outbox.publishWithin(tx, {
        topic: 'appointment.reschedule_request.rejected',
        payload: {
          appointmentId: row.appointmentPublicId,
          patientId: appointment?.patient.publicId ?? null,
          doctorId: appointment?.doctorId ?? row.appointmentDoctorId,
          startsAt: appointment?.startsAt.toISOString() ?? null,
          timezone: rejectedTimezone,
        },
        dedupeKey: `appointment.reschedule_request.rejected:${row.id}`,
      });
    }, expected);
    if (rejected === null) {
      // D7: it lapsed between the read and the write.
      if (await this.requests.expireIfLapsed(request.id)) throw requestExpired();
      // ADR-055: no longer at the version the client saw — including when a
      // colleague has decided it meanwhile (that decision is the change).
      if (expected !== undefined) {
        const now = await this.requests.requestForScope(scope, request.id);
        if (now !== null && now.updatedAt.getTime() !== expected.getTime()) {
          throw AppException.preconditionFailed(entityTag(now.updatedAt));
        }
      }
      // #74: still pending means the appointment can no longer move (it
      // started, or left the reschedulable statuses): the request is
      // superseded, not declined, and the patient gets no "rejected" notice.
      if ((await this.requests.pendingRequestFor(request.appointmentId))?.id === request.id) {
        await this.requests.supersede(request.id);
        throw notMovable();
      }
      throw notPending(request);
    }

    await this.audit.record({
      action: 'appointment.reschedule_request_reject',
      actor: { userId: user.id, role: user.role },
      entityType: 'appointment',
      entityId: rejected.appointmentPublicId,
      hospitalId: rejected.hospitalId,
      metadata: { requestId: rejected.id, status: 'rejected', actorKind: scope.kind },
    });

    return withVersion(
      toRequestView(rejected, await this.requests.slotTimings([rejected.requestedSlotId])),
      rejected.updatedAt,
    );
  }

  private async view(requestId: string, scope: StaffScope): Promise<RescheduleRequestView> {
    const row = await this.requests.requestForScope(scope, requestId);
    if (row === null) throw requestNotFound();
    return withVersion(
      toRequestView(row, await this.requests.slotTimings([row.requestedSlotId])),
      row.updatedAt,
    );
  }

  /**
   * D6: who the caller is to the queue. A doctor keeps their own book;
   * reception works the desk of the hospital they are affiliated with (an
   * ended or missing affiliation is `403 hospital_scope_required`); every
   * other role is refused even if it holds `appointments.manageOwn`.
   */
  private async resolveQueueActor(user: AuthenticatedUser): Promise<StaffScope> {
    if (user.role === 'doctor') {
      const doctorId = await this.requests.doctorIdForUser(user.id);
      if (doctorId === null) throw AppException.notFound('No doctor profile for this account');
      return { kind: 'doctor', doctorId };
    }
    if (user.role === 'reception') {
      const tenant = await runAsSystem(() => this.tenants.resolve(user));
      if (tenant?.scope === 'hospital' && tenant.hospitalId !== undefined) {
        return { kind: 'desk', hospitalId: tenant.hospitalId };
      }
      throw AppException.forbidden('Reschedule requests are answered at a hospital desk', 'hospital_scope_required');
    }
    throw AppException.forbidden('Only the appointment’s doctor or hospital reception can answer reschedule requests');
  }
}

function notMovable(): AppException {
  return AppException.conflict('The appointment can no longer be moved; the request has been superseded');
}

function notPending(request: RequestRow): AppException {
  // A request the 48-hour rule already retired reads as expired, not as a generic superseded.
  if (request.status === 'superseded' && request.decisionReason === RESCHEDULE_REQUEST_EXPIRED_REASON) {
    return requestExpired();
  }
  return AppException.conflict(`The reschedule request is ${request.status}, not pending`);
}
