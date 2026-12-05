import { formatLocale, translate } from '@/i18n';
import { isApiError } from '@/types/api';

import { adminRefusal } from '../../refusal';

/**
 * Oversight's own refusals, ahead of the shared wording (`adminRefusal`):
 *
 * · 401 `invalid_credentials` — the access request re-proves the requester
 *   with their password (F-12). It is not a dropped session, and saying
 *   "sign in again" would send them away from a form one keystroke from done;
 * · 503 `service_unavailable` — no grant lifetime is configured, so the
 *   server issues no grant at all (ADR-006 RA-006.3). Retrying cannot help.
 */
export function oversightRefusal(error: unknown): string {
  if (isApiError(error)) {
    if (error.kind === 'auth' && error.code === 'invalid_credentials') {
      return translate(formatLocale(), 'admin.oversight.refusal.password');
    }
    if (error.kind === 'server' && error.code === 'service_unavailable') {
      return translate(formatLocale(), 'admin.oversight.refusal.grantsNotConfigured');
    }
  }
  return adminRefusal(error);
}
