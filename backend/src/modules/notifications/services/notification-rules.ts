/**
 * Which domain events become notifications, and what they look like
 * (RM M19.2).
 *
 * ## The table is transcribed, not invented
 *
 * Every row below names the source that says a notification happens and
 * who receives it. That constraint is the point: "notify someone when X"
 * is a product decision, and a rules table written from intuition would
 * page clinicians about events nobody asked to hear about while staying
 * silent on ones they did.
 *
 * Every published topic without a source therefore has **no rule**, and
 * its absence is deliberate — see `UNSOURCED_TOPICS` at the foot of this
 * file, and `SILENT_TOPICS` for the one decided against. An event with
 * no rule is marked delivered and drops; it is not an error, because publishing an event and choosing to notify
 * someone about it are different decisions.
 *
 * ## Priority is the one field almost nothing states
 *
 * `critical` appears in exactly one source — UX 2.9, quoted on the
 * `notifications.pinned` column: "Critical lab alerts stay pinned until
 * acted on". So `lab_result.critical` is the only `critical` rule, and
 * pinning follows from it rather than being set independently.
 *
 * The frontend's `mock-data.ts` assigns priority with `weighted(...)`
 * and a random source, and pins by `index % 23` — decorative data, not a
 * specification. It **is** a real source for the category×kind pairings
 * ("Critical lab result released" is laboratory+alert, "Appointment
 * request" is appointments+update), and those are taken from it. Its
 * priorities are not.
 *
 * Everything else is `normal`. Grading the other rules to `important`
 * would be inventing the product rule this file exists to avoid.
 */

import {
  NotificationCategory,
  NotificationKind,
  NotificationPriority,
} from '../../../generated/prisma/enums';

/**
 * Who a notification goes to, resolved against the database later.
 *
 * These are roles in the event, not user ids: the dispatcher turns
 * `patient` into `patients.user_id` and `doctor` into `doctors.user_id`,
 * and a role that resolves to nobody produces no notification rather
 * than a failure — a patient with no account is an ordinary case
 * (ADR-030 links the two, it does not require the link).
 */
export type Audience =
  | 'patient'
  | 'doctor'
  | 'administrators'
  | 'reception'
  | 'handover-desk'
  /** ADR-065: see `critical-lab-routing.service.ts`. The only audience of its rule. */
  | 'treating-doctors'
  /** ADR-065: see `hospital-escalation.service.ts`. Each the only audience of its rule. */
  | 'hospital-administrators'
  | 'platform-administrators'
  /** See `doctor-departure.service.ts`. The only audience of its rule. */
  | 'departure-desk';

export interface NotificationRule {
  readonly category: NotificationCategory;
  readonly priority: NotificationPriority;
  readonly kind: NotificationKind;
  readonly audiences: readonly Audience[];
  /**
   * Delivered although the recipient switched its category off (owner
   * decision 2026-12-28, #480). Only for a notice whose silence can harm a
   * patient; each one is an owner decision, and `notification-rules.spec.ts`
   * pins the list.
   *
   * Never on `lab_order.critical_released`: the patient would get it while the
   * identical `lab_order.completed` stays silent, and so learn that a result
   * is critical, which that pair exists to hide.
   */
  readonly safetyCritical?: true;
  readonly title: string;
  /** Why this rule exists, and where it is written down. */
  readonly source: string;
}

/**
 * `pinned` is derived, never configured.
 *
 * UX 2.9 pins *critical* alerts, so pinning is a consequence of priority
 * rather than a second switch that could disagree with it. A rule that
 * could be `critical` and unpinned would be a rule that can contradict
 * the column's own documentation.
 */
export function isPinned(rule: NotificationRule): boolean {
  return rule.priority === NotificationPriority.CRITICAL;
}

const { APPOINTMENTS, LABORATORY, MEDICAL_RECORDS, SYSTEM } = NotificationCategory;
const { NORMAL, CRITICAL } = NotificationPriority;
const { ALERT, UPDATE, REMINDER } = NotificationKind;

/** See the two `lab_order.*` rules below. */
const PATIENT_TEST_COMPLETED: NotificationRule = {
  category: LABORATORY,
  priority: NORMAL,
  kind: UPDATE,
  audiences: ['patient'],
  // Lock-screen safe: names no test and no outcome.
  title: 'Update about your test',
  source: 'ADR-050 (patient-facing test status) + owner decision 2026-11-26',
};

export const NOTIFICATION_RULES: Readonly<Record<string, NotificationRule>> = {
  /**
   * The one critical rule, and the one M19.2's verify step names.
   * API §8.7 raises the alert; UX 2.9 pins it until acted on. It goes to the
   * doctors treating the patient now, at the order's hospital (ADR-065).
   */
  'lab_result.critical': {
    category: LABORATORY,
    priority: CRITICAL,
    kind: ALERT,
    audiences: ['treating-doctors'],
    safetyCritical: true,
    title: 'Critical lab result released',
    source: 'API §8.7 (alert) + UX 2.9 (pinned until acted on) + ADR-065 (who receives it)',
  },

  /**
   * Both stand in for, or follow from, the critical alert above, so a category
   * that is off or quiet hours do not silence them either. They are not pinned:
   * one comes every day. The dispatcher writes their text.
   */
  'hospital.lab_review_summary': {
    category: LABORATORY,
    priority: NORMAL,
    kind: REMINDER,
    audiences: ['hospital-administrators'],
    safetyCritical: true,
    title: 'Critical lab results are waiting for a review',
    source: 'ADR-065 D-065-03 (one summary a day per hospital instead of a reminder per result)',
  },
  'hospital.staffing_escalated': {
    category: SYSTEM,
    priority: NORMAL,
    kind: ALERT,
    audiences: ['platform-administrators'],
    safetyCritical: true,
    title: 'A hospital has nobody to answer an urgent alert',
    source: 'ADR-065 D-065-04 (Platform Admins are told when a hospital has nobody)',
  },

  'appointment.created': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['doctor'],
    title: 'Appointment request',
    source: 'API §5.1–5.4 — a pending request is the doctor’s to approve',
  },

  'appointment.confirmed': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Appointment confirmed',
    source: 'API §5.4 — "patient notified after commit"',
  },

  'appointment.rejected': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Appointment request declined',
    source: 'API §5.5 — "patient notified"',
  },

  /**
   * The patient, for a cancellation **by the clinic** — the only path that
   * publishes this topic. A patient's own cancellation publishes
   * `appointment.cancelled_by_patient` instead (ADR-049), so the patient
   * who cancelled is never notified of their own act.
   */
  'appointment.cancelled': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Appointment cancelled',
    source: 'API §5.7 (clinic-initiated cancellation)',
  },

  /** ADR-049 / contract §5: the doctor is told; the patient is not re-notified. */
  'appointment.cancelled_by_patient': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['doctor'],
    title: 'Appointment cancelled by the patient',
    source: 'ADR-049 + Patient App contract §5 — "the doctor is told instead"',
  },

  /**
   * The clinic's answers to a patient reschedule request (ADR-049).
   * Category-level text only: the body carries the reference and the
   * time, never a reason or anything clinical (push-safe).
   */
  /**
   * ADR-050 — the patient-facing test-status layer. The order completed; the
   * RESULT is not released (ADR-031 is open), so the patient is told the
   * status only.
   *
   * The two topics carry the SAME rule on purpose. The service publishes
   * `lab_order.critical_released` instead of `lab_order.completed` when a
   * value is critical; if only one of them notified the patient, the
   * presence or absence of the notification would itself disclose that the
   * result is critical. Identical title, priority, kind and audience make
   * the two indistinguishable to the patient. Doctors are paged by
   * `lab_result.critical`, not by these.
   */
  'lab_order.completed': PATIENT_TEST_COMPLETED,
  'lab_order.critical_released': PATIENT_TEST_COMPLETED,

  /**
   * D7 (ADR-049): a patient filed a reschedule request. The people who can
   * answer it are told — the appointment's doctor and the reception staff of
   * the doctor's hospital (owner decision D6) — and nobody else. The body is
   * the appointment reference alone: the patient's free-text note never
   * leaves the request.
   */
  'appointment.reschedule_request.created': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['doctor', 'reception'],
    title: 'Reschedule request',
    source: 'ADR-049 + owner decisions D6/D7 (2026-11) — the clinic that must answer within 48 hours is told',
  },

  'appointment.reschedule_request.approved': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Reschedule request approved',
    source: 'ADR-049 + Patient App contract §5',
  },

  'appointment.reschedule_request.rejected': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Reschedule request declined',
    source: 'ADR-049 + Patient App contract §5',
  },

  /**
   * ADR-061 §2 item 4 (#75): the patient is told when their reschedule
   * request lapses (D7, 48 hours) or is superseded (the appointment moved or
   * ended, or the requested slot went). In-app; the push channel follows the
   * ordinary channel selection once an adapter exists (#82). Category-level
   * text: the body is the appointment reference alone, never the request's
   * note or any decision text.
   */
  'appointment.reschedule_request.expired': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Reschedule request expired',
    source: 'ADR-061 §2 item 4 (owner decision A) + ADR-049 D7 — the patient is told it was not answered in time',
  },

  'appointment.reschedule_request.superseded': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Reschedule request closed',
    source: 'ADR-061 §2 item 4 (owner decision A) + ADR-049 — the request can no longer be answered',
  },

  'appointment.rescheduled': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'Appointment rescheduled',
    source: 'API §5.7 + ADR-033, as above',
  },

  'appointment.slots_proposed': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient'],
    title: 'New appointment times proposed',
    source: 'API §5.8 — `awaiting-patient` exists so the patient can choose',
  },

  'appointment.nudged': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: REMINDER,
    audiences: ['patient'],
    title: 'Reminder: your appointment needs attention',
    source: 'API §5.10 — admin nudge, "templated, logged"',
  },

  'appointment.reassigned': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient', 'doctor'],
    title: 'Appointment reassigned',
    source: 'API §5.10 + owner decision 2026-12-24 (#437) — the patient and the receiving doctor, never the previous one',
  },

  'appointment.cancelled_administratively': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['patient', 'doctor'],
    title: 'Appointment cancelled by the clinic',
    source: 'API §5.10 — administrative action affecting both parties',
  },

  /**
   * #449, owner decisions N1 and N4 (2026-12-28). `handover-desk` is the
   * hospital's reception, or its Hospital Admin when no reception account can
   * act. They learn that a handover was asked for and nothing else: the event
   * never carries the doctor's written reason. The patient is not an audience;
   * they hear of it from `appointment.reassigned`, once a doctor is assigned.
   */
  'appointment.handover_requested': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['handover-desk'],
    title: 'Handover requested',
    source: 'Owner decisions N1 and N4, 2026-12-28 (#449)',
  },

  /** One notice per departing doctor, with every appointment in it. */
  'hospital.doctor_departed': {
    category: APPOINTMENTS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['departure-desk'],
    title: 'A doctor left: appointments need attention',
    source: 'Owner decision, 2 January 2027',
  },

  /**
   * The licence-expiry warning M30.2's sweep publishes.
   *
   * **The practitioner, and only the practitioner.** They are the one
   * party who can act on it — a licence is renewed by its holder — and
   * that is the whole of what any source supports. Adding the
   * administrators would be defensible by analogy with the rule below
   * (verification is theirs, API §3.2/§3.4) and it would still be an
   * invented recipient, which is the one thing this table refuses: "a
   * rules table written from intuition would page clinicians about
   * events nobody asked to hear about". Recorded as **RA-M30.3**; it is
   * one word in `audiences` the day a product owner says so.
   *
   * `REMINDER` rather than `ALERT`: nothing has gone wrong yet, and 60
   * days of alerts is how a feed stops being read.
   */
  'doctor.license_expiring': {
    category: SYSTEM,
    priority: NORMAL,
    kind: REMINDER,
    audiences: ['doctor'],
    title: 'Practising licence expires soon',
    source: 'RM M30.2 (<60/<30-day warnings) — the holder is the only party who can renew',
  },

  /**
   * A clinician flagged a data error on a record (API §6.9, "flag data
   * error → admin queue"). RM M12.7's verify step names the recipient:
   * "report creates a queue row **+ admin notification**" — the one
   * `medical_record.*` topic a source routes to anyone. The body names the
   * record and nothing else; the description stays in the queue, behind
   * its own route, because a notification is a pointer, not a record.
   */
  'medical_record.issue_reported': {
    category: MEDICAL_RECORDS,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['administrators'],
    title: 'Record data issue reported',
    source: 'API §6.9 ("→ admin queue") + RM M12.7 verify ("+ admin notification")',
  },

  'doctor.verification_reopened': {
    category: SYSTEM,
    priority: NORMAL,
    kind: UPDATE,
    audiences: ['administrators'],
    title: 'Doctor verification reopened',
    source: 'API §3.2 — "license-field edits ⇒ pending + admin notification"',
  },
};

/**
 * Published, and decided to notify nobody. Unlike `UNSOURCED_TOPICS`, no
 * decision is missing here.
 *
 * `closed_by_cancellation`: a pending reschedule request ended because its
 * appointment was cancelled. The cancellation has its own notice, and a
 * patient who cancelled needs none (#265 Q3-B and Q4-B, owner decision
 * 2026-12-23).
 */
export const SILENT_TOPICS: readonly string[] = ['appointment.reschedule_request.closed_by_cancellation'];

/**
 * Published today, and deliberately without a rule.
 *
 * Listed rather than left implicit so that the gap is answerable: each
 * needs a product owner to say **who** hears about it, and inventing a
 * recipient is how a clinician ends up with a feed they stop reading.
 *
 * `appointment.completed` and `appointment.no_show` are the clearest
 * case — no source says anyone is notified when a visit is closed out,
 * and the doctor performing the transition is the one who would be told.
 */
export const UNSOURCED_TOPICS: readonly string[] = [
  'appointment.completed',
  'appointment.no_show',
  'medical_record.created',
  'medical_record.updated',
  'medical_record.status_changed',
  'medical_record.note_added',
  'medical_record.note_signed',
  'medical_record.attachment_added',
  'prescription.prescribed',
  'prescription.discontinued',
];
