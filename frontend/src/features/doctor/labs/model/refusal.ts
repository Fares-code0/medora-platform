import { writeRefusal, writeUnconfirmed } from '@/api/write-refusal';
import { formatLocale, translate, type MessageKey, type MessageParams } from '@/i18n';
import { isApiError } from '@/types/api';

import { PartialLabOrderError } from './lab-service';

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
      return Object.values(error.fieldErrors)[0]?.[0] ?? 'The request was not accepted.';
    case 'not_found':
      return 'This order is no longer available to you.';
    case 'forbidden':
      return 'You are not allowed to make this change.';
    case 'server':
      return error.code === 'not_connected'
        ? 'This is not available from the laboratory service yet.'
        : 'The server could not complete this. Nothing was changed.';
    default:
      return 'Nothing was changed. Please try again.';
  }
}

const say = (key: MessageKey, params?: MessageParams) => translate(formatLocale(), key, params);

/** Why an order was not placed, or not known to be, for the form that sent it. */
export interface LabOrderFailure {
  readonly title: string;
  readonly message: string;
  /** Some of the order was, or may have been, placed. */
  readonly mayBePlaced: boolean;
  /** Tests that may have been placed without the server confirming it. */
  readonly unconfirmed: readonly string[];
}

/** What the earlier attempts from the same form left open. */
export type EarlierAttempts = Pick<LabOrderFailure, 'mayBePlaced' | 'unconfirmed'>;

export const NO_EARLIER_ATTEMPT: EarlierAttempts = { mayBePlaced: false, unconfirmed: [] };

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
 * for a test an `earlier` attempt from the same form left open: a refused
 * retry (a rate limit, an ended session) says nothing about that attempt.
 * `tests` are the names in the order they were sent.
 */
export function orderFailureOf(
  error: Error,
  tests: readonly string[],
  earlier: EarlierAttempts = NO_EARLIER_ATTEMPT,
): LabOrderFailure {
  if (error instanceof PartialLabOrderError) {
    const { placed, failed, notSent, reason } = error;
    const unconfirmed = earlier.unconfirmed.filter((test) => !placed.includes(test));
    if ((orderUnconfirmed(reason) || inProgress(reason)) && !unconfirmed.includes(failed)) {
      unconfirmed.push(failed);
    }
    const unsent = notSent.filter((test) => !unconfirmed.includes(test));
    const lines = [
      say('lab.order.partial.placed', { tests: placed.join(', ') }),
      ...(unconfirmed.length === 0
        ? []
        : [say('lab.order.partial.unconfirmed', { tests: unconfirmed.join(', ') })]),
      ...(unconfirmed.includes(failed)
        ? []
        : [
            say('lab.order.partial.refused', {
              tests: failed,
              reason: reason instanceof Error ? refusalOf(reason) : '',
            }),
          ]),
      ...(unsent.length === 0
        ? []
        : [say('lab.order.partial.notSent', { tests: unsent.join(', ') })]),
      say('lab.order.partial.retry'),
    ];
    return {
      title: say('lab.order.partial.title'),
      message: lines.join(' '),
      mayBePlaced: true,
      unconfirmed,
    };
  }
  // Nothing before it was placed, so it was the first test that failed.
  const [first] = tests;
  const open =
    first === undefined || earlier.unconfirmed.includes(first)
      ? earlier.unconfirmed
      : [...earlier.unconfirmed, first];
  if (inProgress(error)) {
    return {
      title: say('lab.order.inProgress.title'),
      message: say('lab.order.inProgress.body'),
      mayBePlaced: true,
      unconfirmed: open,
    };
  }
  if (orderUnconfirmed(error)) {
    return {
      title: say('ui.refusal.unknownTitle'),
      message: say('lab.order.unknown'),
      mayBePlaced: true,
      unconfirmed: open,
    };
  }
  return {
    title: say(earlier.mayBePlaced ? 'ui.refusal.unknownTitle' : 'lab.order.refused'),
    message: refusalOf(error),
    mayBePlaced: earlier.mayBePlaced,
    unconfirmed: earlier.unconfirmed,
  };
}
