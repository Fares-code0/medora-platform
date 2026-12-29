/**
 * The clinic's queue of patient reschedule requests (ADR-049) — the port.
 *
 * Typed from the backend's contract
 * (`backend/src/modules/appointments/dto/patient-appointment.dto.ts`,
 * `RescheduleRequestView`) and its controller
 * (`controllers/reschedule-request.controller.ts`):
 *
 * - `GET  /appointments/reschedule-requests?status=&page=&pageSize=` — the
 *   caller's own book only (the server scopes it). With `page`/`pageSize`
 *   it answers the standard page envelope, and each row embeds the patient,
 *   the appointment as it stands, the doctor and the hospital with its
 *   timezone (#83, #94). Without them it is the legacy bare array; this
 *   client always pages;
 * - `POST /appointments/reschedule-requests/:id/approve` — moves the same
 *   appointment onto the requested slot (`rescheduled`). If the slot was
 *   taken while the request waited, the answer is `409 slot_taken` and the
 *   request **stays pending**;
 * - `POST /appointments/reschedule-requests/:id/reject` — `{ reason }`
 *   (3–300 characters, required); the appointment is untouched.
 *
 * All three need `appointments.manageOwn`. A request lapses 48 hours after
 * it was filed: deciding it then is `409 request_expired` (D7).
 *
 * Approve and reject answer the narrow view (no embeds), so the embedded
 * context is optional on the type.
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
  /** What the patient wrote with the request — the doctor's to read; `null` for reception. */
  readonly note: string | null;
  /** Set when the patient left a note, whether or not this reader is sent its text. */
  readonly hasNote?: boolean;
  readonly decisionReason: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  /**
   * What the queue embeds (#94). Only what the page shows is kept: the
   * patient's MRN, phone, age and gender are served but not read, so they
   * never sit in the client cache.
   */
  readonly context?: RescheduleRequestContext;
}

export interface RescheduleRequestContext {
  readonly patientName: string;
  /** The appointment as it stands now — what approving would move. */
  readonly appointment: { readonly startsAt: string; readonly durationMin: number };
  /**
   * `timezone` is `null` when the server named one this runtime cannot read:
   * that row is shown on the clinic's clock rather than refusing the page.
   */
  readonly hospital: { readonly name: string; readonly timezone: string | null };
  /** The appointment's doctor, when the row names one — what the desk reads it by. */
  readonly doctor?: { readonly name: string };
}

/** One page of the queue — the standard list envelope. */
export interface RescheduleRequestPage {
  readonly items: readonly RescheduleRequest[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

export const RESCHEDULE_QUEUE_PAGE_SIZE = 20;

/** The server's bounds on a rejection reason (`rejectRescheduleRequestSchema`). */
export const REJECT_REASON_MIN = 3;
export const REJECT_REASON_MAX = 300;

export interface RescheduleRequestService {
  /** One page of the caller's requests in one status — `pending` is the queue. */
  list(status: RescheduleRequestStatus, page: number): Promise<RescheduleRequestPage>;
  approve(requestId: string): Promise<RescheduleRequest>;
  reject(requestId: string, reason: string): Promise<RescheduleRequest>;
}
