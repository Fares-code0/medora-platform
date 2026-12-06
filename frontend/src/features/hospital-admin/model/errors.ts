import type { MessageKey } from '@/i18n';
import { isApiError } from '@/types/api';

/**
 * How a refused hospital-administration request is worded (#120).
 *
 * By `kind` first, the way every feature reads an `ApiError`; then by the
 * envelope's machine `code` where one changes the advice. The server's
 * English `detail` is never shown — it is not localized and may say more
 * than the screen should.
 *
 * - 403 `hospital_scope_required`: the account has no hospital desk now.
 * - other 403: the scope or capability was withdrawn; the workspace re-reads
 *   the session (see `useRecheckScopeOnForbidden`).
 * - 404: gone, or another hospital's — the server does not say which, and
 *   neither does this.
 * - 409: a duplicate name, or a change that lost a race.
 * - 401 never reaches here as a state to explain: the API client refreshes
 *   or ends the session itself, and the sign-in page says the session ended.
 */
export function refusalKey(error: unknown): MessageKey {
  if (!isApiError(error)) return 'hospitalAdmin.error.server';
  switch (error.kind) {
    case 'forbidden':
      return error.code === 'hospital_scope_required'
        ? 'hospitalAdmin.error.scope'
        : 'hospitalAdmin.error.forbidden';
    case 'not_found':
      return 'hospitalAdmin.error.notFound';
    case 'conflict':
      return 'hospitalAdmin.error.conflict';
    case 'validation':
      return 'hospitalAdmin.error.validation';
    case 'rate_limited':
      return 'hospitalAdmin.error.rateLimited';
    case 'network':
      return 'hospitalAdmin.error.network';
    case 'auth':
      return 'hospitalAdmin.error.session';
    case 'server':
      return 'hospitalAdmin.error.server';
  }
}

/** Whether retrying the same request could succeed (not for a refusal). */
export function isRetryable(error: unknown): boolean {
  return !isApiError(error) || error.kind === 'network' || error.kind === 'server';
}

/** The fields a 422 named, so the form can mark each one. */
export function serverFieldNames(error: unknown): readonly string[] {
  if (!isApiError(error) || error.kind !== 'validation') return [];
  return Object.keys(error.fieldErrors);
}
