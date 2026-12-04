import { NETWORK_WRITE_OUTCOME_UNKNOWN } from '@/api/errors';
import { formatLocale, translate, type MessageKey, type MessageParams } from '@/i18n';
import { isApiError, type ApiError } from '@/types/api';

/**
 * 403 `hospital_scope_required`: the caller holds the capability, but the
 * route is a hospital function and the session is not scoped to one hospital
 * (a Platform Admin) — `appointment-oversight.service.ts`,
 * `operations.service.ts`, `record-issue.service.ts`. Saying "you lack a
 * permission" would send them to the permission matrix, which cannot help.
 * Translated in the active UI locale; these helpers are called outside React.
 */
function isHospitalScopeRequired(error: ApiError): boolean {
  return error.kind === 'forbidden' && error.code === 'hospital_scope_required';
}

/** Every sentence here is in the active UI locale; these helpers run outside React. */
const say = (key: MessageKey, params?: MessageParams) => translate(formatLocale(), key, params);

const hospitalScopeRequired = () => say('admin.refusal.hospitalScopeRequired');

/**
 * Why an administrator's request was refused, in words they can act on
 * (FE-10.10).
 *
 * The server's own explanation wins wherever it gave one: a 409's `detail`
 * is written for people ("This is the last active admin; promote another
 * one first", "An account with this email already exists"), and a 422
 * names the field. Everything else gets a plain sentence for its kind —
 * never "API error: conflict".
 *
 * A non-API error is the mock service's own refusal (`DoctorsError`,
 * `OversightError`), already worded for the screen, so it passes through.
 */
export function adminRefusal(error: unknown): string {
  if (!isApiError(error)) {
    return error instanceof Error && error.message.length > 0
      ? error.message
      : say('admin.refusal.notAccepted');
  }
  switch (error.kind) {
    case 'conflict':
      return sentence(error.detail);
    case 'validation': {
      const first = Object.values(error.fieldErrors)[0]?.[0];
      return first === undefined
        ? say('admin.refusal.validation')
        : sentence(first);
    }
    case 'forbidden':
      if (isHospitalScopeRequired(error)) return hospitalScopeRequired();
      return say('admin.refusal.forbidden');
    case 'not_found':
      return say('admin.refusal.notFound');
    case 'auth':
      return say('admin.refusal.sessionEnded');
    case 'rate_limited':
      return error.retryAfterSeconds > 0
        ? say('admin.refusal.rateLimited', { seconds: error.retryAfterSeconds })
        : say('admin.refusal.rateLimitedShortly');
    case 'network':
      return NETWORK_WRITE_OUTCOME_UNKNOWN;
    case 'server':
      return error.code === 'not_connected'
        ? say('admin.refusal.notConnected')
        : say('admin.refusal.server', { ref: error.ref });
  }
}

/**
 * The description an admin section's error state shows for a failed load.
 * `undefined` keeps the state's default wording; a missing permission and a
 * dropped session are worth saying, because Retry cannot fix either.
 */
export function loadFailureDescription(error: unknown): string | undefined {
  if (!isApiError(error)) return undefined;
  if (isHospitalScopeRequired(error)) return hospitalScopeRequired();
  if (error.kind === 'forbidden') {
    return say('admin.refusal.loadForbidden');
  }
  if (error.kind === 'auth') return say('admin.refusal.sessionEnded');
  return undefined;
}

/** Server details are written as clauses; the dialogs print them as sentences. */
function sentence(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return say('admin.refusal.refused');
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}
