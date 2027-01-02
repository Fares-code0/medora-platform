import type { MessageKey, TranslateFn } from '@/i18n';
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
 * - 409: a duplicate name, or a change that lost a race; `already_assigned`:
 *   the doctor treats the patient already (ADR-065).
 * - 422 `doctor_not_eligible`: who it is does not matter, and the server does
 *   not say why, since that could be about another hospital.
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
      return error.code === 'already_assigned'
        ? 'hospitalAdmin.error.alreadyAssigned'
        : 'hospitalAdmin.error.conflict';
    case 'validation':
      return error.code === 'doctor_not_eligible'
        ? 'hospitalAdmin.error.doctorNotEligible'
        : 'hospitalAdmin.error.validation';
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

/** `refusalKey` as a sentence; a 429 says how long the server asked to wait. */
export function refusalText(error: unknown, t: TranslateFn): string {
  return isApiError(error) && error.kind === 'rate_limited' && error.retryAfterSeconds > 0
    ? t('admin.refusal.rateLimited', { seconds: error.retryAfterSeconds })
    : t(refusalKey(error));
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
