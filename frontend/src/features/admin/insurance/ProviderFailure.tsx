import { Alert } from '@/components/feedback';
import { useT } from '@/i18n';
import { isApiError } from '@/types/api';

import { failureMessage, failureTitle } from '../hospitals/hospitals';

/** A failed insurer write, or nothing. A 409 is worded here, not in the server's English. */
export function ProviderFailure({ error }: { error: unknown }) {
  const t = useT();
  if (error === null || error === undefined) return null;
  const kind = isApiError(error) ? error.kind : null;
  return (
    <Alert variant="error" title={t(failureTitle(error))}>
      {kind === 'conflict'
        ? t('admin.insurance.form.error.duplicate')
        : kind === 'validation'
          ? t('admin.refusal.validation')
          : failureMessage(error)}
    </Alert>
  );
}
