import { writeRefusal, writeUnconfirmed } from '@/api/write-refusal';
import type { AttachBlockedReason } from '@/features/shared-domain/record-attachments';
import { formatLocale, translate, type MessageKey, type MessageParams } from '@/i18n';
import { isApiError } from '@/types/api';

import { LAB_NOT_FOUND, PartialLabOrderError } from './lab-service';

const say = (key: MessageKey, params?: MessageParams) => translate(formatLocale(), key, params);

/**
 * Why a laboratory write was refused, in words a doctor can act on: the
 * server's own explanation where it gave one (a critical value not
 * acknowledged, no report document to file, an unknown department), a plain
 * sentence otherwise — never "API error: …". A non-API error is the
 * adapter's or the mock's own message, which is already written for people.
 */
export function refusalOf(error: Error): string {
  if (!isApiError(error)) return error.message;
  const shared = writeRefusal(error);
  if (shared !== undefined) return shared;
  switch (error.kind) {
    case 'conflict':
      return error.detail;
    case 'validation':
      return Object.values(error.fieldErrors)[0]?.[0] ?? say('labs.refusal.notAccepted');
    case 'not_found':
      return say('labs.refusal.notFound');
    case 'forbidden':
      return say('labs.refusal.forbidden');
    case 'server':
      return error.code === 'not_connected'
        ? say('labs.refusal.notConnected')
        : say('labs.refusal.server');
    default:
      return say('labs.refusal.generic');
  }
}

/** Why attaching a report is refused, by `assessAttachability`'s reason. */
export const ATTACH_BLOCKED_KEYS: Record<AttachBlockedReason, MessageKey> = {
  'no-target': 'labs.attachBlocked.noTarget',
  'no-results': 'labs.attachBlocked.noResults',
  'patient-mismatch': 'labs.attachBlocked.patientMismatch',
  unconfirmed: 'labs.attachBlocked.unconfirmed',
  'already-attached': 'labs.attachBlocked.alreadyAttached',
};

/** Why an order was not placed, or not known to be, for the form that sent it. */
export interface LabOrderFailure {
  readonly title: string;
  readonly message: string;
  /** Tests the server has confirmed, in this attempt or an earlier one. */
  readonly placed: readonly string[];
  /** Tests that may have been placed without the server confirming it. */
  readonly unconfirmed: readonly string[];
}

/** What the earlier attempts at the same order placed, or left open. */
export type EarlierAttempts = Pick<LabOrderFailure, 'placed' | 'unconfirmed'>;

export const NO_EARLIER_ATTEMPT: EarlierAttempts = { placed: [], unconfirmed: [] };

/** Whether ordering the same tests again, as a new order, could repeat one. */
export function mayBePlaced({ placed, unconfirmed }: EarlierAttempts): boolean {
  return placed.length > 0 || unconfirmed.length > 0;
}

/** A line naming `tests`, or none where there is none to name. */
function listed(key: MessageKey, tests: readonly string[]): string[] {
  return tests.length === 0 ? [] : [say(key, { tests: tests.join(', ') })];
}

/** `refusalOf` for a new order: what a 404 names is its patient or test, not an order. */
function createRefusalOf(reason: unknown): string {
  if (!(reason instanceof Error)) return '';
  return reason.message === LAB_NOT_FOUND ? say('lab.order.notFound') : refusalOf(reason);
}

function inProgress(error: unknown): boolean {
  return isApiError(error) && error.code === 'idempotency_request_in_progress';
}

/**
 * The order commits before the server writes its audit entry and answers, so
 * even the API's own 500 can follow an order that was placed. A 503 is
 * answered before any of it runs.
 */
function orderUnconfirmed(error: unknown): boolean {
  return (
    writeUnconfirmed(error) ||
    (isApiError(error) &&
      error.kind === 'server' &&
      error.code !== 'not_connected' &&
      error.code !== 'service_unavailable' &&
      error.code !== 'rate_limit_unavailable')
  );
}

/**
 * What a failed order means: never "not placed" where that is not known. Nor
 * does it forget what an `earlier` attempt at the same order placed or left
 * open: a refused retry (a rate limit, an ended session) says nothing about
 * that attempt. `tests` are the names in the order they were sent.
 */
export function orderFailureOf(
  error: Error,
  tests: readonly string[],
  earlier: EarlierAttempts = NO_EARLIER_ATTEMPT,
): LabOrderFailure {
  // Not a partial failure: nothing went through before the first test failed.
  const partial = error instanceof PartialLabOrderError ? error : null;
  const failed = partial === null ? tests[0] : partial.failed;
  const notSent = partial === null ? tests.slice(1) : partial.notSent;
  const reason = partial === null ? error : partial.reason;
  const waiting = inProgress(reason);
  const open = waiting || orderUnconfirmed(reason);

  const placed = [...new Set([...earlier.placed, ...(partial?.placed ?? [])])];
  const unconfirmed = [
    ...new Set([...earlier.unconfirmed, ...(open && failed !== undefined ? [failed] : [])]),
  ].filter((test) => !placed.includes(test));
  const known = [...placed, ...unconfirmed];

  if (open && placed.length === 0 && known.every((test) => test === failed)) {
    return {
      title: say(waiting ? 'lab.order.inProgress.title' : 'ui.refusal.unknownTitle'),
      message: say(waiting ? 'lab.order.inProgress.body' : 'lab.order.unknown'),
      placed,
      unconfirmed,
    };
  }
  const refusal = createRefusalOf(reason);
  if (known.length === 0) {
    return { title: say('lab.order.refused'), message: refusal, placed, unconfirmed };
  }

  const lines = [
    ...listed('lab.order.partial.placed', placed),
    ...listed('lab.order.partial.unconfirmed', unconfirmed),
  ];
  if (!open && failed !== undefined) {
    const key = known.includes(failed) ? 'lab.order.partial.lastRefused' : 'lab.order.partial.refused';
    lines.push(say(key, { tests: failed, reason: refusal }));
  }
  lines.push(
    ...listed(
      'lab.order.partial.notSent',
      notSent.filter((test) => !known.includes(test)),
    ),
    ...(waiting ? [say('lab.order.inProgress.body')] : []),
    say('lab.order.partial.retry'),
  );
  return {
    title: say(placed.length > 0 ? 'lab.order.partial.title' : 'ui.refusal.unknownTitle'),
    message: lines.join(' '),
    placed,
    unconfirmed,
  };
}

/** How the attempts at one version of the form's order (`orderVersion`) ended. */
export interface LabOrderAttempt {
  readonly version: string;
  readonly patient: string;
  readonly failure: LabOrderFailure;
}

/**
 * What the form says about its attempts while it holds `version`. A result
 * belongs to the order it was given for: one for another patient, priority,
 * department or indication is named as such, and never as this order's.
 */
export function orderNotice(
  attempts: readonly LabOrderAttempt[],
  version: string,
): Pick<LabOrderFailure, 'title' | 'message'> | null {
  const shown =
    attempts.find((attempt) => attempt.version === version) ??
    attempts.find(({ failure }) => !mayBePlaced(failure));
  const earlier = attempts.filter((attempt) => attempt !== shown && mayBePlaced(attempt.failure));
  if (shown === undefined && earlier.length === 0) return null;
  const lines = earlier.flatMap(({ patient, failure }) => [
    say('lab.order.earlier', { patient }),
    ...listed('lab.order.partial.placed', failure.placed),
    ...listed('lab.order.partial.unconfirmed', failure.unconfirmed),
  ]);
  return {
    title: shown?.failure.title ?? say('lab.order.earlier.title'),
    message: [
      ...(shown === undefined ? [] : [shown.failure.message]),
      ...lines,
      ...(earlier.length === 0 ? [] : [say('lab.order.earlier.advice')]),
    ].join(' '),
  };
}
