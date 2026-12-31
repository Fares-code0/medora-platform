import { UserRound } from 'lucide-react';

import { Badge } from '@/components/ui';
import { useT } from '@/i18n';

/**
 * Says in words that the other side of a thread is a patient (#203), so an
 * answer is not written as if to a colleague.
 */
export function WithPatientBadge({ className }: { className?: string }) {
  const t = useT();
  return (
    <Badge variant="info" icon={UserRound} className={className}>
      {t('messaging.withPatient.label')}
    </Badge>
  );
}
