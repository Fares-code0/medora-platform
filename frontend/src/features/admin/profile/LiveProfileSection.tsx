import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Badge } from '@/components/ui';
import { useT } from '@/i18n';
import { routes } from '@/routes';

import { AsyncSection, Overline, Panel } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';

import { adminProfileKeys, httpAdminProfileService as service } from './profile';

/**
 * My Profile, live: the caller's own account from `GET /me/profile`.
 *
 * Read-only by contract (see `profile.ts`): the API edits a profile only for a
 * practitioner, and the editable account fields have their own panels in My
 * Preferences, linked rather than copied. What the server does not store for an
 * administrator is said plainly instead of drawn from a seeded document.
 */
export function LiveProfileSection() {
  const t = useT();
  const query = useQuery({ queryKey: adminProfileKeys.account, queryFn: () => service.load() });
  const account = query.data;

  const field = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col gap-1">
      <Overline>{label}</Overline>
      <div className="text-body-sm text-text-primary">{value}</div>
    </div>
  );

  return (
    <SectionShell slug="profile">
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        {account === undefined ? null : (
          <div className="flex flex-col gap-4">
            <Panel
              title={t('admin.profileLive.account.title')}
              description={t('admin.profileLive.account.description')}
              action={
                <Link
                  to={`${routes.admin.section('preferences')}/account`}
                  className="inline-flex items-center gap-1 rounded-control text-caption font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  {t('admin.section.preferences')}
                  <ArrowRight aria-hidden="true" className="h-3 w-3 rtl:rotate-180" />
                </Link>
              }
            >
              <div className="grid gap-4 sm:grid-cols-2">
                {field(t('admin.profileLive.field.name'), account.displayName)}
                {field(t('admin.profileLive.field.email'), account.email)}
                {field(
                  t('admin.profileLive.field.phone'),
                  account.phone === '' ? t('admin.profileLive.notSet') : account.phone,
                )}
                {field(
                  t('admin.profileLive.field.emailStatus'),
                  <Badge variant={account.emailVerified ? 'success' : 'warning'} dot>
                    {t(
                      account.emailVerified
                        ? 'admin.profileLive.verified'
                        : 'admin.profileLive.unverified',
                    )}
                  </Badge>,
                )}
                {field(
                  t('admin.profileLive.field.twoFactor'),
                  <Badge variant={account.twoFactorEnabled ? 'success' : 'neutral'} dot>
                    {t(account.twoFactorEnabled ? 'admin.profileLive.on' : 'admin.profileLive.off')}
                  </Badge>,
                )}
              </div>
            </Panel>
            <p className="text-caption text-text-secondary">{t('admin.profileLive.note')}</p>
          </div>
        )}
      </AsyncSection>
    </SectionShell>
  );
}
