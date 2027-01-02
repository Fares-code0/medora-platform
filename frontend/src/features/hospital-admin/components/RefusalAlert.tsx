import { Alert } from '@/components/feedback';
import { useT, type MessageKey } from '@/i18n';

import { refusalText } from '../model/errors';
import { outcomeUnknown } from '../model/insurance';

/** A refused or failed request, worded by its kind and code — never the server's English. */
export function RefusalAlert({ titleKey, error }: { titleKey: MessageKey; error: unknown }) {
  const t = useT();
  return (
    <Alert variant="error" title={t(titleKey)}>
      {refusalText(error, t)}
    </Alert>
  );
}

/**
 * A failed change whose list is read again afterwards: refused, or, when no
 * usable answer came, not known. It may have been made.
 */
export function WriteFailure({ titleKey, error }: { titleKey: MessageKey; error: unknown }) {
  const t = useT();
  if (!outcomeUnknown(error)) return <RefusalAlert titleKey={titleKey} error={error} />;
  return (
    <Alert variant="error" title={t('hospitalAdmin.insurance.outcomeUnknown')}>
      {t('hospitalAdmin.insurance.outcomeUnknownBody')}
    </Alert>
  );
}
