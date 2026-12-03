import type { MessageKey, MessageParams } from '@/i18n';
import { isApiError } from '@/types/api';

/**
 * How a failed appointment write is presented.
 *
 * One classifier for booking, cancelling and rescheduling, so the same
 * server answer reads the same on every screen. It looks at the
 * envelope's `code` (ADR-012) and falls back to the error's kind — never
 * at message text.
 *
 * ── What each outcome asks of the screen ─────────────────────────────
 *
 * | kind | meaning | the screen should |
 * |---|---|---|
 * | `slot_taken` | the time went (409, or 404 on the slot) | refresh the slots, keep the form |
 * | `not_found` | 404 on the appointment or the request itself (cancel, withdraw) | say it is gone; the cache is refreshed |
 * | `request_pending` | one reschedule request is already open | refresh the appointment |
 * | `conflict` | the appointment changed under the patient | show the server's `detail` (English UI only), refresh |
 * | `insurance` | 422 `insurance_not_covered` | show the server's `detail` (English UI only); the form is kept |
 * | `visit_type` | 422 `visit_type_required` | ask for a visit type |
 * | `slot_not_eligible` | 422 `slot_not_eligible` (reschedule to another doctor or hospital) | ask for another time |
 * | `appointment_limit` | 409 `appointment_limit_reached` (5 upcoming appointments) | say to cancel one first; the form is kept |
 * | `request_expired` | 409 `request_expired` on withdraw | say it lapsed and a new request may be sent; the cache is refreshed |
 * | `busy` | 503 `service_unavailable` (the schedule is being changed) | say try again in a moment; the form and the idempotency key are kept |
 * | `rate_limited` | 429 `rate_limited`, or 503 `rate_limit_unavailable` (both carry `Retry-After`) | say how long to wait; the action stays disabled until then, the idempotency key is kept |
 * | `not_linked` | 409 `patient_not_linked` | point at account linking |
 * | `offline` | network or timeout | offer a retry — never sign out |
 * | `generic` | anything else | say it did not go through |
 *
 * The session is untouched by any of these: a 401 is handled once, in the
 * API client, and is never a reason a form here signs anyone out.
 */
export type ActionFailureKind =
  | 'slot_taken'
  | 'not_found'
  | 'request_pending'
  | 'conflict'
  | 'insurance'
  | 'visit_type'
  | 'slot_not_eligible'
  | 'appointment_limit'
  | 'request_expired'
  | 'busy'
  | 'rate_limited'
  | 'not_linked'
  | 'offline'
  | 'generic';

export interface ActionFailure {
  readonly kind: ActionFailureKind;
  readonly messageKey: MessageKey;
  /** Interpolation values for `messageKey` (the wait, on `rate_limited`). */
  readonly messageParams?: MessageParams;
  /**
   * The server's own sentence, shown as sent — only where the contract
   * says to. It is English (the backend writes no other language), so a
   * screen shows it only while the patient is reading English.
   */
  readonly detail: string | null;
  /** On `rate_limited`, the server's wait (`Retry-After`); otherwise null. */
  readonly retryAfterSeconds: number | null;
}

const MESSAGE: Readonly<Record<ActionFailureKind, MessageKey>> = {
  slot_taken: 'appointment.error.slotTaken',
  not_found: 'appointment.error.notFound',
  request_pending: 'appointment.error.requestPending',
  conflict: 'appointment.error.conflict',
  insurance: 'appointment.error.insurance',
  visit_type: 'appointment.error.visitType',
  slot_not_eligible: 'appointment.error.slotNotEligible',
  appointment_limit: 'appointment.error.limitReached',
  request_expired: 'appointment.error.requestExpired',
  busy: 'appointment.error.busy',
  rate_limited: 'appointment.error.rateLimited',
  not_linked: 'appointment.error.notLinked',
  offline: 'appointment.error.offline',
  generic: 'appointment.action.failed',
};

/**
 * What a 404 is about. A booking or a reschedule request names a SLOT, so
 * its 404 means the time is gone. A cancel or a withdraw names the
 * appointment or the request itself, and its 404 must not say "someone
 * else booked that time" (audit R-22).
 */
export type ActionTarget = 'slot' | 'appointment';

export function classifyActionError(error: unknown, target: ActionTarget = 'slot'): ActionFailure {
  const kind = kindOf(error, target);
  const detail =
    (kind === 'conflict' || kind === 'insurance') &&
    isApiError(error) &&
    'detail' in error &&
    typeof error.detail === 'string' &&
    error.detail.trim() !== ''
      ? error.detail
      : null;
  if (kind === 'rate_limited') {
    // 503 `rate_limit_unavailable` is the limiter being down, not the patient
    // sending too much: neutral copy, the same wait behaviour.
    const unavailable = isApiError(error) && error.code === 'rate_limit_unavailable';
    const seconds =
      isApiError(error) && error.kind === 'rate_limited' ? error.retryAfterSeconds : null;
    if (seconds !== null && Number.isFinite(seconds) && seconds > 0) {
      const whole = Math.ceil(seconds);
      return {
        kind,
        messageKey: unavailable ? 'appointment.error.unavailable' : MESSAGE[kind],
        messageParams: { seconds: whole },
        detail,
        retryAfterSeconds: whole,
      };
    }
    return {
      kind,
      messageKey: unavailable
        ? 'appointment.error.unavailableNoWait'
        : 'appointment.error.rateLimitedNoWait',
      detail,
      retryAfterSeconds: null,
    };
  }
  return { kind, messageKey: MESSAGE[kind], detail, retryAfterSeconds: null };
}

function kindOf(error: unknown, target: ActionTarget): ActionFailureKind {
  if (!isApiError(error)) return 'generic';
  switch (error.code) {
    case 'slot_taken':
      return 'slot_taken';
    case 'reschedule_request_pending':
      return 'request_pending';
    case 'patient_not_linked':
      return 'not_linked';
    case 'insurance_not_covered':
      return 'insurance';
    case 'visit_type_required':
      return 'visit_type';
    case 'slot_not_eligible':
      return 'slot_not_eligible';
    // Branch on the code, never the message (backend #98, D1 and D7).
    case 'appointment_limit_reached':
      return 'appointment_limit';
    case 'request_expired':
      return 'request_expired';
    // A lock wait gave up (`scheduleBusy`) or maintenance: nothing was
    // written, and the same request may succeed in a moment.
    case 'service_unavailable':
      return 'busy';
    default:
      break;
  }
  switch (error.kind) {
    case 'conflict':
      return 'conflict';
    // The standard 429 shape, with or without the `rate_limited` code.
    case 'rate_limited':
      return 'rate_limited';
    // An unknown slot id: the slot is gone as far as the patient can tell.
    // An unknown appointment or request: it is gone, whatever the reason.
    case 'not_found':
      return target === 'slot' ? 'slot_taken' : 'not_found';
    case 'network':
    case 'timeout':
      return 'offline';
    default:
      return 'generic';
  }
}
