import { ResponseContractError } from '@/schemas/envelope';
import { isApiError } from '@/types/api';

/**
 * Did the server refuse this save, or did its answer get lost? (#480)
 *
 * A refusal is an answer: the setting is what it was. With no usable answer
 * (no connection, a timeout, a server or gateway failure, a body that could
 * not be read) the save may have been stored, and saying it was put back
 * would be a guess.
 */
export function isSaveOutcomeUnknown(error: unknown): boolean {
  if (error instanceof ResponseContractError) return true;
  if (!isApiError(error)) return false;
  if (error.kind === 'network' || error.kind === 'timeout') return true;
  // `server` also carries statuses the client has no case for (a 405) and
  // `501`: both are refusals.
  return (
    error.kind === 'server' &&
    (error.status === undefined || error.status >= 500) &&
    error.status !== 501
  );
}

/** A save with no usable answer. Settled only by a newer row from the server. */
export class UnconfirmedSaveError extends Error {
  constructor(
    cause: unknown,
    /** When the row on screen came from the server, as of the failure. */
    readonly confirmedAt: number,
  ) {
    super('The save got no answer', { cause });
    this.name = 'UnconfirmedSaveError';
  }
}
