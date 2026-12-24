import { formatLocale, translate, type MessageKey, type MessageParams } from '@/i18n';
import { isApiError } from '@/types/api';

/**
 * The refusals every write can meet, whatever the feature (#37, #33): one
 * wording for each, for the toasts and inline alerts that have room for a
 * sentence. `ErrorState` words the same two codes for a failed read.
 *
 * A feature's own mapper asks here first and keeps its own text for what only
 * it can explain (a conflict, a field, a missing record). `undefined` means
 * just that: an unknown code, a bare 403 and anything else stay the caller's.
 *
 * Every sentence is in the active UI locale; these helpers run outside React.
 */

/**
 * The 403 codes that name a state of the account's hospital or clinical
 * context, so neither a retry nor another permission changes them:
 *
 * - `hospital_scope_required` (`@HospitalScope()` routes): the data belongs
 *   to one hospital and the session is not scoped to one — a Platform Admin
 *   on a hospital function, or an account between hospitals.
 * - `clinical_standing_required` (`authorization.guard.ts`, F-09; uploads in
 *   `files.service.ts`): the account does not currently hold clinical
 *   standing, so clinical routes are closed to it.
 */
export type ContextRefusal = 'hospital_scope_required' | 'clinical_standing_required';

const CONTEXT_WRITE: { readonly [C in ContextRefusal]: MessageKey } = {
  hospital_scope_required: 'ui.refusal.hospitalScope.write',
  clinical_standing_required: 'ui.refusal.clinicalStanding.write',
};

const say = (key: MessageKey, params?: MessageParams) => translate(formatLocale(), key, params);

export function contextRefusalOf(error: unknown): ContextRefusal | undefined {
  if (!isApiError(error) || error.kind !== 'forbidden') return undefined;
  return error.code === 'hospital_scope_required' || error.code === 'clinical_standing_required'
    ? error.code
    : undefined;
}

/** The message key for a write refused by one of `ContextRefusal`'s codes. */
export function contextRefusalKey(error: unknown): MessageKey | undefined {
  const code = contextRefusalOf(error);
  return code === undefined ? undefined : CONTEXT_WRITE[code];
}

/** The same, as a sentence. */
export function contextRefusal(error: unknown): string | undefined {
  const key = contextRefusalKey(error);
  return key === undefined ? undefined : say(key);
}

/**
 * Whether a failed write may still have been applied, so the screen must not
 * say "nothing was changed". The outcome is known only for an answer the
 * Medora API itself gave:
 * - a refusal (4xx kinds: validation, auth, forbidden, not found, conflict,
 *   rate limited), which the API answers before it writes. Except the two
 *   conflicts that are about an earlier attempt under the same key: it is
 *   still running, or it was committed (`idempotency_request_*`);
 * - a `server` error carrying the API's own correlation ref. Every 5xx the
 *   API sends carries one (`all-exceptions.filter.ts`), so a bare
 *   `HTTP-<status>` ref means the answer came from a proxy or the platform,
 *   possibly after the API committed.
 * Everything else is unknown: a lost connection (`network`), a 2xx whose body
 * could not be read (`malformed_response`: the server did commit), a bare
 * gateway status, and any non-API failure (a body read that broke mid-way).
 */
export function writeOutcomeUnknown(error: unknown): boolean {
  if (!isApiError(error)) return true;
  switch (error.kind) {
    case 'validation':
    case 'auth':
    case 'forbidden':
    case 'not_found':
    case 'rate_limited':
      return false;
    case 'conflict':
      return (
        error.code === 'idempotency_request_in_progress' ||
        error.code === 'idempotency_request_committed'
      );
    case 'server':
      return error.code === 'malformed_response' || error.ref.startsWith('HTTP-');
    case 'network':
      return true;
  }
}

/**
 * The same for a screen that also shows an adapter's own errors: a non-API
 * error is one of those, a refusal it worded itself, so its outcome is known.
 */
export function writeUnconfirmed(error: unknown): boolean {
  return isApiError(error) && writeOutcomeUnknown(error);
}

/**
 * The same for creating a clinical record. The API commits it before its last
 * steps (the audit entry, reading it back), so even the API's own 500 can
 * follow a record that was stored. Its 503s are answered before any of that.
 */
export function createUnconfirmed(error: unknown): boolean {
  return (
    writeUnconfirmed(error) ||
    (isApiError(error) &&
      error.kind === 'server' &&
      error.code !== 'not_connected' &&
      error.code !== 'service_unavailable' &&
      error.code !== 'rate_limit_unavailable')
  );
}

/** The title over a failed write: `definite` only when it is known not to have happened. */
export function failureTitle(error: unknown, definite: string): string {
  return writeUnconfirmed(error) ? say('ui.refusal.unknownTitle') : definite;
}

/**
 * Why a write failed, where the reason is not the feature's: the account's
 * context, an ended session, a rate limit with the wait the server gave, or a
 * lost connection or answer, after which nobody knows whether the write was
 * applied.
 */
export function writeRefusal(error: unknown): string | undefined {
  const context = contextRefusal(error);
  if (context !== undefined) return context;
  if (!isApiError(error)) return undefined;
  switch (error.kind) {
    case 'auth':
      return say('admin.refusal.sessionEnded');
    case 'rate_limited':
      return error.retryAfterSeconds > 0
        ? say('admin.refusal.rateLimited', { seconds: error.retryAfterSeconds })
        : say('admin.refusal.rateLimitedShortly');
    case 'network':
      return say('ui.refusal.networkWrite');
    case 'server':
    case 'conflict':
      return writeOutcomeUnknown(error) ? say('ui.refusal.unknownWrite') : undefined;
    default:
      return undefined;
  }
}

/**
 * `writeRefusal`, then the server's own words for a conflict or a refused
 * field, then `fallback`. A non-API error is an adapter's own message, which
 * is already written for people; an `ApiError`'s never is ("API error: …").
 */
export function writeFailure(error: unknown, fallback: string): string {
  const shared = writeRefusal(error);
  if (shared !== undefined) return shared;
  if (!isApiError(error)) {
    return error instanceof Error && error.message !== '' ? error.message : fallback;
  }
  if (error.kind === 'conflict' && error.detail !== '') return error.detail;
  if (error.kind === 'validation') return Object.values(error.fieldErrors)[0]?.[0] ?? fallback;
  return fallback;
}
