import { writeOutcomeUnknown } from '@/api/write-refusal';
import { formatLocale, translate, type MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal, loadFailureDescription } from '../../refusal';
import { NUDGE_COOLDOWN_MINUTES } from '../oversight';

import { ReminderBatchError } from './oversight-service';
import { reassignRefusal } from './reassign-refusal';

/** Why an oversight write failed, for the dialog that sent it. */
export interface OversightFailure {
  readonly message: string;
  /** Replaces the dialog's own title where "nothing happened" would mislead. */
  readonly title?: string;
  /** It may have been applied, so the dialog must not say nothing happened. */
  readonly unknown: boolean;
}

/**
 * These routes read the appointment again after they commit
 * (`appointment-oversight.service.ts`), so even the API's own 500 can follow a
 * write that was applied. A 503 is answered before any of it runs.
 */
function failedAfterwards(error: unknown): boolean {
  return (
    isApiError(error) &&
    error.kind === 'server' &&
    error.code !== 'not_connected' &&
    error.code !== 'service_unavailable' &&
    error.code !== 'rate_limit_unavailable'
  );
}

const say = (key: MessageKey, params?: Record<string, number | string>) =>
  translate(formatLocale(), key, params);

/**
 * The 409s that mean the appointment is already as the administrator asked, or
 * past changing. After a lost answer the retry gets exactly these, so they say
 * what is true now rather than that nothing happened.
 */
const ALREADY: Readonly<Record<string, readonly [title: MessageKey, body: MessageKey]>> = {
  nudge_cooldown: ['oversight.nudge.recent.title', 'oversight.nudge.recent.body'],
  reassign_no_change: ['oversight.reassign.already.title', 'oversight.reassign.already.body'],
  invalid_status_transition: ['oversight.closed.title', 'oversight.closed.body'],
};

/** What a partly sent batch did, row by row; only `reasons` are left to retry. */
function batchFailure({ total, sent, recent, reasons }: ReminderBatchError): OversightFailure {
  const failures = reasons.map(oversightFailure);
  const worst = failures.find((entry) => entry.unknown) ?? failures[0];
  // Every row was refused before it was sent: plainly, nothing was.
  if (worst !== undefined && !worst.unknown && sent.length + recent.length === 0) return worst;
  const lines = [say('oversight.nudge.batch.sent', { sent: sent.length, total })];
  if (recent.length > 0) {
    lines.push(
      say('oversight.nudge.batch.recent', {
        minutes: NUDGE_COOLDOWN_MINUTES,
        count: recent.length,
      }),
    );
  }
  if (worst === undefined) {
    return { title: say('oversight.nudge.batch.done'), message: lines.join(' '), unknown: false };
  }
  lines.push(
    say('oversight.nudge.batch.rest', { count: reasons.length, reason: worst.message }),
  );
  return { message: lines.join(' '), unknown: true };
}

function failure(error: unknown, refusal: (error: unknown) => string): OversightFailure {
  if (error instanceof ReminderBatchError) return batchFailure(error);
  const already =
    isApiError(error) && error.kind === 'conflict' ? ALREADY[error.code ?? ''] : undefined;
  if (already !== undefined) {
    return {
      title: say(already[0]),
      message: say(already[1], { minutes: NUDGE_COOLDOWN_MINUTES }),
      unknown: false,
    };
  }
  if (failedAfterwards(error)) {
    return { message: say('ui.refusal.unknownWrite'), unknown: true };
  }
  // The demo's own refusal is a definite one, though it is not an API error. By
  // name: importing its class would put the demo module in this one's bundle.
  const demo = error instanceof Error && error.name === 'OversightError';
  return { message: refusal(error), unknown: !demo && writeOutcomeUnknown(error) };
}

/** Why the doctors an appointment may be moved to could not be listed. */
export interface CandidatesFailure {
  readonly title: string;
  readonly message: string;
  /** Asking again can help: not for a closed or missing appointment, or a refusal. */
  readonly retryable: boolean;
}

export function candidatesFailure(error: unknown): CandidatesFailure {
  const title = say('oversight.candidates.failed.title');
  if (isApiError(error)) {
    if (error.kind === 'conflict' && error.code === 'invalid_status_transition') {
      return {
        title: say('oversight.closed.title'),
        message: say('oversight.candidates.closed'),
        retryable: false,
      };
    }
    if (error.kind === 'not_found') {
      return { title, message: say('oversight.candidates.notFound'), retryable: false };
    }
    if (error.kind === 'rate_limited') {
      return { title, message: adminRefusal(error), retryable: true };
    }
    const refused = loadFailureDescription(error);
    if (refused !== undefined) return { title, message: refused, retryable: false };
  }
  return { title, message: say('oversight.candidates.failed.body'), retryable: true };
}

export const oversightFailure = (error: unknown) => failure(error, adminRefusal);
export const reassignFailure = (error: unknown) => failure(error, reassignRefusal);
