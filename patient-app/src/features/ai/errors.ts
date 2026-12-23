import { isApiError } from '@/types/api';

/**
 * `503 service_unavailable` — the server has no assistant provider
 * configured (the state every deployment is in today).
 *
 * Matched on the status and on the envelope's code, either one: a 503
 * from a proxy has no envelope but is the same answer to the patient —
 * "not available right now" — and neither is a reason to show a retry
 * loop or to invent a reply.
 *
 * `503 rate_limit_unavailable` is not that answer: the limiter could not
 * count, and the same request works after `Retry-After`.
 */
export function isAssistantUnavailable(error: unknown): boolean {
  if (!isApiError(error) || isLimiterDown(error)) return false;
  if (error.code === 'service_unavailable') return true;
  return error.kind === 'server' && error.status === 503;
}

/** `503 rate_limit_unavailable`: refused before anything ran, with a `Retry-After`. */
export function isLimiterDown(error: unknown): boolean {
  return isApiError(error) && error.code === 'rate_limit_unavailable';
}

/** The server's wait before the turn may be sent again, or `null` if it named none. */
export function retryWaitOf(error: unknown): number | null {
  if (!isApiError(error)) return null;
  if (error.kind !== 'rate_limited' && !(error.kind === 'server' && isLimiterDown(error))) {
    return null;
  }
  return error.retryAfterSeconds ?? null;
}

/** A turn cancelled by the patient leaving the screen — never an error to show. */
export function isCancelled(error: unknown): boolean {
  return isApiError(error) && error.kind === 'cancelled';
}
