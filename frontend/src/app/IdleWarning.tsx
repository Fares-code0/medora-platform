import { useAuth } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { useT } from '@/i18n';

/**
 * Says that an unused session is about to lock (#405), over any dialog. Any key
 * or click keeps it open, here or in another tab, so there is no button to
 * find: `AuthProvider` counts the activity and takes this away.
 */
export function IdleWarning() {
  const t = useT();
  const { lockingSoon } = useAuth();
  if (!lockingSoon) return null;

  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-toast mx-auto max-w-[480px]">
      <Alert variant="warning" title={t('lock.soon.title')}>
        {t('lock.soon.body')}
      </Alert>
    </div>
  );
}
