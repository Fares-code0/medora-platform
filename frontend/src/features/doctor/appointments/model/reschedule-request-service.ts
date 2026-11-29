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
 * All three need `appointments.manageOwn`. The view names the appointment by
 * its `APT-…` reference only — no patient, no current time, no hospital — so
 * the page reads those from the doctor's own book, which uses the same id.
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
}

/** The server's bounds on a rejection reason (`rejectRescheduleRequestSchema`). */
export const REJECT_REASON_MIN = 3;
export const REJECT_REASON_MAX = 300;

export interface RescheduleRequestService {
  /** The caller's requests in one status — `pending` is the queue. */
  list(status: RescheduleRequestStatus): Promise<readonly RescheduleRequest[]>;
  approve(requestId: string): Promise<RescheduleRequest>;
  reject(requestId: string, reason: string): Promise<RescheduleRequest>;
}
