import {
  CANCEL_REASON_CODES,
  type RESCHEDULE_REQUEST_STATUSES,
} from '@/api/endpoints/appointments';
import type { PagedResult } from '@/api/paged';
import type { AppointmentPriority, AppointmentStatus } from '@/types/vocabularies';

/**
 * Appointments.
 *
 * ── The rule for this whole feature ──────────────────────────────────
 *
 * **The client never computes whether an action is allowed.**
 *
 * The server owns every transition (ADR-001, enforced twice — in
 * `shared/status/status-machine.ts` and by a database trigger). A
 * cancellation window, a reschedule cut-off, a "too late to cancel" rule
 * are all the server's. The client renders the actions the payload
 * offers, and renders `409 conflict` when it loses a race.
 *
 * That is why `Appointment` carries `availableActions` as DATA rather
 * than the client deriving actions from `status`. It is also why there is
 * no transition table anywhere in this tree — `vocabularies.ts` has the
 * eight statuses and deliberately not the arrows between them.
 * `appointments.test.tsx` asserts no action is derived from `status`.
 */

/**
 * What the server says this patient may do to this appointment, now.
 *
 * `reschedule` means "may ASK" — it opens a request the hospital approves
 * or rejects (ADR-033 Q2, R-B); it never moves the appointment itself.
 */
export type AppointmentAction = 'cancel' | 'reschedule';

/** The closed list of cancellation reasons the server accepts. */
export type CancelReasonCode = (typeof CANCEL_REASON_CODES)[number];
export const CANCEL_REASONS = CANCEL_REASON_CODES;

/** The hospital an appointment or a slot belongs to. */
export interface AppointmentHospital {
  readonly id: string;
  readonly name: string;
  /** The hospital's IANA zone (issue #41). Times at this hospital render in it. */
  readonly timezone: string;
}

export type RescheduleRequestStatus = (typeof RESCHEDULE_REQUEST_STATUSES)[number];

export interface RescheduleRequest {
  readonly id: string;
  readonly appointmentId: string;
  readonly status: RescheduleRequestStatus;
  /** The time asked for. It is NOT held for the patient while pending. */
  readonly requestedSlot: {
    readonly id: string;
    readonly startsAt: string;
    readonly durationMin: number;
  };
  readonly note: string | null;
  /** The hospital's own words when it rejected; null otherwise. */
  readonly decisionReason: string | null;
  readonly createdAt: string;
  readonly decidedAt: string | null;
}

export interface AppointmentDoctorSummary {
  readonly id: string;
  readonly fullName: string;
  readonly title: string | null;
  readonly specialty: string;
  readonly photoUrl: string | null;
}

export interface Appointment {
  /** `APT-…` */
  readonly id: string;
  /** ISO-8601 UTC. The client FORMATS; it never computes (audit R-12). */
  readonly startsAt: string;
  readonly durationMin: number;
  readonly status: AppointmentStatus;
  /**
   * The clinic's triage priority — and **nothing renders it**.
   *
   * It is mapped from the wire and carried here because the payload sends
   * it and dropping a field to keep a type tidy is how a client ends up
   * unable to show something later. But `low | normal | high | urgent` is
   * the clinic's own scheduling judgement about this patient, and putting
   * it on a screen is a clinical-communication decision rather than a
   * rendering one:
   *
   * - "Urgent" on a card can read as *you are in danger* to someone who
   *   was told nothing of the kind, and this client has no way to add the
   *   sentence a clinician would have added beside it;
   * - "Low" is worse in the other direction — it is a reason a patient
   *   gives themselves for not attending.
   *
   * Neither is a word this app may choose. W-10 signs off clinical copy
   * and AD-5 governs what a patient sees of their own record; this field
   * needs one of them to say what it means to a patient before it can
   * appear. Until then the absence is deliberate and
   * `appointment-detail.test.tsx` asserts it, so the next reader finds a
   * decision rather than an oversight.
   */
  readonly priority: AppointmentPriority;
  readonly doctor: AppointmentDoctorSummary;
  readonly departmentName: string | null;
  readonly visitType: string;
  /**
   * The visit reason the patient gave when booking (<=300 chars). `null` when
   * the clinic created the appointment: the server returns free text only to
   * the patient who wrote it (#79), and staff-typed text is never shown.
   */
  readonly reason: string | null;
  readonly notes: string | null;
  readonly cancelledReason: string | null;
  /**
   * The IANA zone this appointment's times render in: `hospital.timezone`
   * (issue #41), or — for a legacy row with no hospital — the
   * `clinicTimezone` the server sent (the platform zone on a list page,
   * the appointment's own on a detail). The name is kept from before the
   * hospital carried a zone; every consumer already formats with it.
   *
   * **Every time on this appointment renders in it.** "Today" is a
   * question about the clinic's zone and not the device's: a travelling
   * patient changes their device zone, not their appointment
   * (`api/endpoints/appointments.ts`, audit R-12). The schema has parsed
   * this field since it was written and the mapper dropped it until
   * 2026-09-12, so a patient one zone from their clinic read the wrong
   * time for their own appointment.
   *
   * `null` where no zone was supplied — a fixture, or a payload from
   * before the field existed. The formatters then fall back to the
   * device's zone, which is what every other screen does, rather than
   * this client guessing a zone for a clinic.
   */
  readonly clinicTimezone: string | null;
  /**
   * The hospital the appointment is at. `null` where the server names
   * none — never guessed from a department or a doctor.
   */
  readonly hospital: AppointmentHospital | null;
  /**
   * Server-provided and **never derived here**: the same rule the write
   * routes enforce, computed on the server for every payload. `[]` is the
   * server saying "nothing may be done now" and renders as no buttons.
   */
  readonly availableActions: readonly AppointmentAction[];
}

/** One row of `appointment_events`. Rendered as a timeline. */
export interface AppointmentEvent {
  /**
   * A render key, not an identifier. `appointment_events` rows have no
   * public handle and the patient projection does not invent one, so the
   * HTTP adapter derives this from the event's own timestamp and
   * position. It is never sent back to the server and never displayed.
   */
  readonly id: string;
  readonly at: string;
  readonly fromStatus: AppointmentStatus | null;
  /**
   * Null for an event that did not change the status. The wire allows it
   * (contract §4.2), so this type does too rather than dropping a row
   * from a clinical history to keep a type tidy.
   */
  readonly toStatus: AppointmentStatus | null;
  /**
   * The server's action word (`created`, `approve`, `cancel`, …), passed
   * through. Read to tell who created the appointment
   * (`isPatientAuthored`), never rendered.
   */
  readonly action: string;
  /**
   * The wire's coarse category — never a name or an id. Rendered through
   * `appointment.event.actor.*` ("You", "The clinic", "Medora"), never as
   * the raw token (audit R-22).
   */
  readonly actor: AppointmentEventActor;
  /**
   * Free text as stored. Only a patient's own coded cancellation reason is
   * ever rendered; anything else may be staff-typed and is not shown
   * (R-06, `cancel-reasons.ts`).
   */
  readonly reason: string | null;
}

export const APPOINTMENT_EVENT_ACTORS = ['patient', 'clinic', 'system'] as const;
export type AppointmentEventActor = (typeof APPOINTMENT_EVENT_ACTORS)[number];

export interface AppointmentDetail extends Appointment {
  readonly events: readonly AppointmentEvent[];
  /** The one open reschedule request, if any. Detail only. */
  readonly pendingRescheduleRequest: RescheduleRequest | null;
}

/**
 * A bookable slot.
 *
 * **Server-computed, always.** Availability minus time-off minus booked
 * minus buffer, in the clinic's timezone, is business logic; §2 of the
 * brief forbids duplicating it in the client and audit BE-06 is the
 * endpoint that will own it. There is no slot generator in this tree and
 * there must not be one — the fixture returns a canned list, it does not
 * compute one from availability rules.
 */
export interface BookableSlot {
  readonly id: string;
  readonly startsAt: string;
  readonly durationMin: number;
  readonly hospital: AppointmentHospital;
}

/** An entry of the optional visit-type select on the booking form. */
export interface VisitType {
  readonly id: string;
  readonly name: string;
  readonly durationMin: number | null;
}

export interface BookingRequest {
  readonly doctorId: string;
  readonly slotId: string;
  /** For the fixture adapter's record; the server derives it from the slot. */
  readonly startsAt: string;
  /** 3..300 characters. */
  readonly reason: string;
  readonly visitTypeId?: string;
  /** At most 1000 characters. */
  readonly notes?: string;
}

export interface CancelRequest {
  readonly reasonCode: CancelReasonCode;
  /** At most 200 characters. */
  readonly note?: string;
}

export interface RescheduleSubmission {
  readonly slotId: string;
  /** At most 300 characters. */
  readonly note?: string;
}

/**
 * One page of a patient's appointments.
 *
 * `GET /me/appointments` has always been paginated — the envelope
 * carries `page`, `pageSize`, `totalItems` and `totalPages`. This port
 * used to return `readonly Appointment[]`, which meant the adapter read
 * page one and dropped the rest of the response on the floor: a patient
 * with more than one page of history simply could not reach it, and
 * nothing on the screen said so.
 */
export type AppointmentPage = PagedResult<Appointment> & {
  /**
   * The page's own `clinicTimezone`, sent on every page including an
   * empty one. Absent where a source has none to give (the fixtures).
   */
  readonly clinicTimezone?: string | null;
};

/**
 * Which appointments a list holds. `upcoming` is what is still going
 * ahead; `past` is everything else — the visits before now, and the ones
 * after now that are closed, such as a cancelled visit next week.
 */
export type AppointmentScope = 'upcoming' | 'past';

/** Every status but the closed ones: completed, cancelled and no-show. */
export const OPEN_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = [
  'scheduled',
  'confirmed',
  'pending',
  'rescheduled',
  'awaiting-patient',
];

export const CLOSED_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = [
  'completed',
  'cancelled',
  'no-show',
];

export interface AppointmentService {
  /** `page` is 1-based, as the contract's `page` parameter is. */
  list(scope: AppointmentScope, page?: number): Promise<AppointmentPage>;
  getById(id: string): Promise<AppointmentDetail>;
  /** Returns slots the SERVER computed. Never a rule the client applies. */
  listSlots(doctorId: string, fromIso: string, toIso: string): Promise<readonly BookableSlot[]>;
  listVisitTypes(): Promise<readonly VisitType[]>;
  /**
   * Creates in status `pending`, for the hospital to approve. The key is
   * the CALLER's: reuse it for a retry of the same attempt.
   */
  book(request: BookingRequest, idempotencyKey: string): Promise<AppointmentDetail>;
  /** The reason is a code from a closed list; the server stores it. */
  cancel(id: string, request: CancelRequest): Promise<AppointmentDetail>;
  /**
   * Asks for a new time. The appointment is unchanged until the hospital
   * approves, and the requested slot is not reserved.
   */
  requestReschedule(
    id: string,
    submission: RescheduleSubmission,
    idempotencyKey: string,
  ): Promise<RescheduleRequest>;
  /** Newest first. */
  listRescheduleRequests(id: string): Promise<readonly RescheduleRequest[]>;
  withdrawRescheduleRequest(requestId: string): Promise<RescheduleRequest>;
}
