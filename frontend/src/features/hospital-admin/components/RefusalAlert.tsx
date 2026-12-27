import { Alert } from '@/components/feedback';
import { useT, type MessageKey } from '@/i18n';

import { refusalText } from '../model/errors';

/** A refused or failed request, worded by its kind and code — never the server's English. */
export function RefusalAlert({ titleKey, error }: { titleKey: MessageKey; error: unknown }) {
  const t = useT();
  return (
    <Alert variant="error" title={t(titleKey)}>
      {refusalText(error, t)}
    </Alert>
  );
}
