import type { MessageKey, TranslateFn } from '@/i18n';

import {
  CANCEL_REASONS,
  type AppointmentEvent,
  type AppointmentEventActor,
  type CancelReasonCode,
} from './model/types';

/**
 * The closed list of cancellation reasons, localized.
 *
 * The codes are the server's (contract §3); the words are this app's, so
 * the picker, the confirmation and the appointment's own history read in
 * the patient's language.
 */
export const CANCEL_REASON_KEYS: Readonly<Record<CancelReasonCode, MessageKey>> = {
  schedule_conflict: 'appointment.cancel.reason.scheduleConflict',
  feeling_better: 'appointment.cancel.reason.feelingBetter',
  booked_elsewhere: 'appointment.cancel.reason.bookedElsewhere',
  transport: 'appointment.cancel.reason.transport',
  cost: 'appointment.cancel.reason.cost',
  other: 'appointment.cancel.reason.other',
};

export { CANCEL_REASONS };

function isCode(value: string): value is CancelReasonCode {
  return (CANCEL_REASONS as readonly string[]).includes(value);
}

/**
 * `cancelled_reason` (and a cancellation event's `reason`) arrives as
 * `patient:<code>` plus an optional note when the PATIENT cancelled. A
 * recognised code is shown in the patient's language, followed by the
 * note they wrote.
 *
 * Anything else returns `null` and is not rendered (audit R-06): a
 * clinic's reason, a rejection reason or a legacy free-text value is
 * typed by staff, and the owner's rule is that a patient sees no staff
 * notes — status-level information only. The status badge and the
 * timeline's "The clinic set this to Cancelled" still say what happened.
 */
export function describeCancelledReason(raw: string, t: TranslateFn): string | null {
  const match = /^patient:([a-z_]+)(?:[\s:–—-]+([\s\S]+))?$/.exec(raw.trim());
  const code = match?.[1];
  if (code === undefined || !isCode(code)) return null;
  const label = t(CANCEL_REASON_KEYS[code]);
  const note = match?.[2]?.trim();
  return note === undefined || note === '' ? label : `${label} — ${note}`;
}

/** The timeline's actor, in words — never the wire token (audit R-22). */
export const EVENT_ACTOR_KEYS: Readonly<Record<AppointmentEventActor, MessageKey>> = {
  patient: 'appointment.event.actor.patient',
  clinic: 'appointment.event.actor.clinic',
  system: 'appointment.event.actor.system',
};

/**
 * Whether the appointment's `reason` and `notes` were typed by the patient.
 *
 * Both columns are written once, when the appointment is created, and
 * never updated: by the patient's booking (`POST /me/appointments`) or by
 * staff (`POST /appointments`, where `notes` is up to 2 000 characters of
 * the clinic's own text). The `created` event is written in the same
 * transaction and its actor says which. So the fields are the patient's
 * own words exactly when a `created` event by `patient` is present; in
 * every other case — staff-created, seeded (`system`), or no `created`
 * event at all — they are treated as staff-authored and not rendered
 * (audit R-06).
 */
export function isPatientAuthored(events: readonly AppointmentEvent[]): boolean {
  return events.some((event) => event.action === 'created' && event.actor === 'patient');
}
