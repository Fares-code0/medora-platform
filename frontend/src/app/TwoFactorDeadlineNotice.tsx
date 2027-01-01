import { useState } from 'react';

import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import {
  readTwoFactorStatus,
  twoFactorKeys,
  type TwoFactorStatus,
} from '@/api/endpoints/two-factor';
import { selectService } from '@/api/seam';
import { useAuth } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { formatDateTime, useT } from '@/i18n';

/** The demo has no enrolment policy, so nobody has a deadline. */
const status: { read: () => Promise<TwoFactorStatus | null> } = selectService({
  mock: { read: () => Promise.resolve(null) },
  http: { read: readTwoFactorStatus },
});

const HOUR_MS = 60 * 60 * 1000;

/**
 * The days a staff account has left to set up two-factor (#404), at the top of
 * its workspace. Shown only while the server names a deadline: not once the
 * account has enrolled, and never while the policy is off. A failed read shows
 * nothing, because the server refuses the sign-in itself when the time is up.
 */
export function TwoFactorDeadlineNotice({ href }: { href: string }) {
  const t = useT();
  const { user } = useAuth();
  const [dismissed, setDismissed] = useState(false);
  const { data } = useQuery({
    queryKey: twoFactorKeys.forUser(user?.id ?? ''),
    queryFn: () => status.read(),
    enabled: user !== null,
    staleTime: HOUR_MS,
    refetchInterval: HOUR_MS,
    retry: false,
  });
  const enrolment = data?.enrolment;
  if (!enrolment || dismissed) return null;

  return (
    <div className="px-4 pt-4 md:px-6">
      <Alert
        variant="warning"
        title={
          enrolment.daysRemaining === 0
            ? t('twoFactorDeadline.over')
            : t('twoFactorDeadline.title', { count: enrolment.daysRemaining })
        }
        onDismiss={() => setDismissed(true)}
        actions={
          <Link to={href} className="touch-target font-medium text-primary underline">
            {t('twoFactorDeadline.action')}
          </Link>
        }
      >
        {t('twoFactorDeadline.body', { date: formatDateTime(enrolment.deadline) })}
      </Alert>
    </div>
  );
}
