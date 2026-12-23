import { writeOutcomeUnknown } from '@/api/write-refusal';
import { formatLocale, translate } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal } from '../../refusal';

import { reassignRefusal } from './reassign-refusal';

/** Why an oversight write failed, for the dialog that sent it. */
export interface OversightFailure {
  readonly message: string;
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

function failure(error: unknown, refusal: (error: unknown) => string): OversightFailure {
  if (failedAfterwards(error)) {
    return { message: translate(formatLocale(), 'ui.refusal.unknownWrite'), unknown: true };
  }
  // The demo's own refusal is a definite one, though it is not an API error. By
  // name: importing its class would put the demo module in this one's bundle.
  const demo = error instanceof Error && error.name === 'OversightError';
  return { message: refusal(error), unknown: !demo && writeOutcomeUnknown(error) };
}

export const oversightFailure = (error: unknown) => failure(error, adminRefusal);
export const reassignFailure = (error: unknown) => failure(error, reassignRefusal);
