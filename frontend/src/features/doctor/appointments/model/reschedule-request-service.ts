/**
 * The clinic's queue of patient reschedule requests (ADR-049) — the port.
 *
 * Typed from the backend's contract
 * (`backend/src/modules/appointments/dto/patient-appointment.dto.ts`,
 * `RescheduleRequestView`) and its controller
 * (`controllers/reschedule-request.controller.ts`):
 *
 * - `GET  /appointments/reschedule-requests?status=` — the caller's own book
 *   only (the server scopes it to the caller's `doctors` row);
 * - `POST /appointments/reschedule-requests/:id/approve` — moves the same
 *   appointment onto the requested slot (`rescheduled`). If the slot was
 *   taken while the request waited, the answer is `409 slot_taken` and the
 *   request **stays pending**;
 * - `POST /appointments/reschedule-requests/:id/reject` — `{ reason }`
 *   (3–300 characters, required); the appointment is untouched.
 *
 * All three need `appointments.manageOwn`, and are answered by the appointment's
 * doctor and by reception staff of that doctor's hospital (D6); a hospital
 * admin is `403 forbidden`, reception without a hospital desk
 * `403 hospital_scope_required` (no active affiliation, ended ones included),
 * and a doctor account with no profile `404`. `403 clinical_standing_required`
 * can only come from the global authorization guard.
 *
 * ## The list is paged, and each item is whole
 *
 * With `page`/`pageSize` the answer is `{ items, page, pageSize, totalItems,
 * totalPages }` (newest first); without either, a bare array of at most 200
 * (the original contract, still read here). Every item is a
 * `StaffRescheduleRequestView`: the patient view plus the `patient`, the
 * `appointment` as it stands, the `doctor` and the `hospital` (with its
 * `timezone`, the zone every time of the item is shown in) — so the queue
 * needs no second lookup per row.
 *
 * ## Expiry (D7)
 *
 * A request lapses 48 hours after it was filed. It then reads as
 * `status: 'superseded'` with `decisionReason: 'expired'` and approve or
 * reject answers `409 request_expired`. `isExpired` is that reading.
 */

export const RESCHEDULE_REQUEST_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'withdrawn',
  'superseded',
] as const;

export type RescheduleRequestStatus = (typeof RESCHEDULE_REQUEST_STATUSES)[number];

export interface RescheduleRequest {
  readonly id: string;
  /** The appointment's `APT-…` reference — the same id the book uses. */
  readonly appointmentId: string;
  readonly status: RescheduleRequestStatus;
  readonly requestedSlot: {
    readonly id: string;
    readonly startsAt: string;
    readonly durationMin: number;
  };
  /** What the patient wrote with the request. */
  readonly note: string | null;
  readonly decisionReason: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  /**
   * The staff view's embedded context. Absent when the source does not carry
   * it (the mock, a legacy answer): the page then says "not available" for it
   * rather than looking it up elsewhere.
   */
  readonly patient?: RescheduleRequestPatient | undefined;
  readonly appointment?: RescheduleRequestAppointment | undefined;
  readonly doctor?: { readonly id: string; readonly name: string } | undefined;
  readonly hospital?: RescheduleRequestHospital | undefined;
}

export interface RescheduleRequestPatient {
  readonly id: string;
  readonly name: string;
  readonly mrn: string;
}

/** The appointment as it stands now — what approving would move. */
export interface RescheduleRequestAppointment {
  readonly startsAt: string;
  readonly durationMin: number;
  readonly status: string;
}

export interface RescheduleRequestHospital {
  readonly id: string;
  readonly name: string;
  /** The hospital's served IANA zone, for rendering the item's times. */
  readonly timezone: string;
}

/** `decisionReason` of a request the 48-hour rule retired. */
export const EXPIRED_DECISION_REASON = 'expired';

/** Whether the request lapsed (D7) — shown as "Expired", not as a plain "Superseded". */
export function isExpired(request: Pick<RescheduleRequest, 'status' | 'decisionReason'>): boolean {
  return request.status === 'superseded' && request.decisionReason === EXPIRED_DECISION_REASON;
}

/** The queue's page size — within the server's 1–100. */
export const RESCHEDULE_QUEUE_PAGE_SIZE = 20;

export interface RescheduleRequestPage {
  readonly items: readonly RescheduleRequest[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

/** The server's bounds on a rejection reason (`rejectRescheduleRequestSchema`). */
export const REJECT_REASON_MIN = 3;
export const REJECT_REASON_MAX = 300;

export interface RescheduleRequestService {
  /** One page of the caller's requests in one status — `pending` is the queue. */
  list(status: RescheduleRequestStatus, page?: number): Promise<RescheduleRequestPage>;
  approve(requestId: string): Promise<RescheduleRequest>;
  reject(requestId: string, reason: string): Promise<RescheduleRequest>;
}
