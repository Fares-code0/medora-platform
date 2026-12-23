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
 * | `busy` | 503 `service_unavailable` (the schedule is being changed) | say try again in a moment; the form and the idempotency key are kept |
 * | `rate_limited` | 429 `rate_limited` | say how long to wait; the action stays disabled until then, the idempotency key is kept |
 * | `limit_unavailable` | 503 `rate_limit_unavailable` (the limiter could not count; nothing was written) | say try again in `Retry-After` seconds; the action stays disabled until then, the idempotency key is kept |
 * | `limit_reached` | 409 `appointment_limit_reached` (the cap of open upcoming appointments) | say why; the form is kept |
 * | `request_expired` | 409 `request_expired` (a reschedule request lapsed before a decision) | say so; the cache is refreshed |
 * | `in_progress` | 409 `idempotency_request_in_progress` (the first attempt under this key is still running) | say try again in a moment; the form and the idempotency key are kept |
 * | `already_applied` | 409 `idempotency_request_committed` (the first attempt under this key went through) | treat it as the success it is |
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
  | 'busy'
  | 'rate_limited'
  | 'limit_unavailable'
  | 'limit_reached'
  | 'request_expired'
  | 'in_progress'
  | 'already_applied'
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
  /** On `rate_limited` and `limit_unavailable`, the server's wait (`Retry-After`); otherwise null. */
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
  busy: 'appointment.error.busy',
  rate_limited: 'appointment.error.rateLimited',
  limit_unavailable: 'appointment.error.limitUnavailable',
  limit_reached: 'appointment.error.limitReached',
  request_expired: 'appointment.error.requestExpired',
  in_progress: 'appointment.error.inProgress',
  already_applied: 'appointment.error.alreadyApplied',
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
  if (kind === 'rate_limited' || kind === 'limit_unavailable') {
    const seconds =
      isApiError(error) && (error.kind === 'rate_limited' || error.kind === 'server')
        ? (error.retryAfterSeconds ?? null)
        : null;
    if (seconds !== null && Number.isFinite(seconds) && seconds > 0) {
      const whole = Math.ceil(seconds);
      return {
        kind,
        messageKey: MESSAGE[kind],
        messageParams: { seconds: whole },
        detail,
        retryAfterSeconds: whole,
      };
    }
    return {
      kind,
      messageKey:
        kind === 'rate_limited'
          ? 'appointment.error.rateLimitedNoWait'
          : 'appointment.error.limitUnavailableNoWait',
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
    // The patient_booking limiter could not count (Redis and its fallback
    // both down): refused before anything ran, and `Retry-After` says when.
    case 'rate_limit_unavailable':
      return 'limit_unavailable';
    case 'appointment_limit_reached':
      return 'limit_reached';
    case 'request_expired':
      return 'request_expired';
    // Both answer a retry under a key the server already knows, so neither
    // says anything about the appointment having changed.
    case 'idempotency_request_in_progress':
      return 'in_progress';
    case 'idempotency_request_committed':
      return 'already_applied';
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

/**
 * Whether the action waits out the server's `Retry-After` before it may
 * be pressed again: a 429, and a 503 from a limiter that could not count.
 */
export function waitsBeforeRetry(failure: ActionFailure): boolean {
  return failure.kind === 'rate_limited' || failure.kind === 'limit_unavailable';
}
