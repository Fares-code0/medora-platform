import { Layers, MapPin, Stethoscope, type LucideIcon } from 'lucide-react';

import { useCan } from '@/app/providers';
import { Alert, ErrorState, Skeleton } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Fact, FactGrid } from '@/components/patterns';
import { Card, LinkButton } from '@/components/ui';
import { formatNumber, isolate, useT, type MessageKey } from '@/i18n';

import { useEntityList, useHospitalProfile, useScopedHospital } from '../api/queries';
import { StatusBadge } from '../components/StatusBadge';
import { ENTITY } from '../model/entities';
import { isRetryable, refusalKey } from '../model/errors';
import type { EntityKind } from '../model/types';

/**
 * The Hospital Admin landing page (#120).
 *
 * It names the hospital this administrator is confined to — the session's
 * `adminScope.hospital`, which the server enforces — and says plainly that
 * nothing here reaches another hospital. The profile is read-only: editing
 * a hospital's name, legal name or status is platform-tier on the API.
 *
 * The three totals are the server's (`totalItems` of a one-row page), not a
 * count of rows the client happens to hold.
 */
export function HospitalAdminHomePage() {
  const t = useT();
  const can = useCan();
  const hospital = useScopedHospital();
  const canManage = can('settings.manageSystem');

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={hospital === null ? t('hospitalAdmin.nav.overview') : hospital.name}
          caption={t('hospitalAdmin.home.caption')}
          showCaption
        />

        {hospital === null ? null : (
          <p className="text-body-sm text-text-secondary" data-testid="hospital-admin-scope">
            {t('hospitalAdmin.home.scope', { hospital: isolate(hospital.name) })}
          </p>
        )}

        {canManage ? (
          <>
            <ProfileCard />
            <section aria-labelledby="hospital-admin-units">
              <h2 id="hospital-admin-units" className="mb-3 text-h5 text-text-primary">
                {t('hospitalAdmin.home.unitsHeading')}
              </h2>
              <ul className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <UnitCard
                  kind="clinics"
                  icon={Stethoscope}
                  descriptionKey="hospitalAdmin.clinics.caption"
                />
                <UnitCard
                  kind="locations"
                  icon={MapPin}
                  descriptionKey="hospitalAdmin.locations.caption"
                />
                <UnitCard
                  kind="departments"
                  icon={Layers}
                  descriptionKey="hospitalAdmin.departments.caption"
                />
              </ul>
            </section>
          </>
        ) : (
          <Alert variant="info" title={t('hospitalAdmin.home.noCapabilityTitle')}>
            {t('hospitalAdmin.home.noCapability')}
          </Alert>
        )}
      </PageSections>
    </PageContainer>
  );
}

function ProfileCard() {
  const t = useT();
  const profile = useHospitalProfile();

  return (
    <Card title={t('hospitalAdmin.profile.title')} subtitle={t('hospitalAdmin.profile.readOnly')}>
      {profile.isPending && profile.fetchStatus !== 'idle' ? (
        <Skeleton className="h-24 w-full" />
      ) : profile.isError ? (
        <ErrorState
          title={t('hospitalAdmin.profile.error')}
          description={t(refusalKey(profile.error))}
          onRetry={isRetryable(profile.error) ? () => void profile.refetch() : undefined}
        />
      ) : profile.data === undefined ? null : (
        <FactGrid columns={2}>
          <Fact label={t('hospitalAdmin.field.name')}>{profile.data.name}</Fact>
          <Fact label={t('hospitalAdmin.field.legalName')}>
            {profile.data.legalName ?? t('hospitalAdmin.notSet')}
          </Fact>
          <Fact label={t('hospitalAdmin.field.status')}>
            <StatusBadge status={profile.data.status} />
          </Fact>
          <Fact label={t('hospitalAdmin.field.timezone')}>{profile.data.timezone}</Fact>
          <Fact label={t('hospitalAdmin.field.phone')}>
            {profile.data.phone ?? t('hospitalAdmin.notSet')}
          </Fact>
          <Fact label={t('hospitalAdmin.field.email')}>
            {profile.data.email ?? t('hospitalAdmin.notSet')}
          </Fact>
          <Fact label={t('hospitalAdmin.field.reference')}>{profile.data.publicId}</Fact>
        </FactGrid>
      )}
    </Card>
  );
}

function UnitCard({
  kind,
  icon: Icon,
  descriptionKey,
}: {
  kind: EntityKind;
  icon: LucideIcon;
  descriptionKey: MessageKey;
}) {
  const t = useT();
  const meta = ENTITY[kind];
  const total = useEntityList(kind, { page: 1, pageSize: 1 });

  return (
    <li>
      <Card padding="compact" className="h-full">
        <div className="flex h-full flex-col gap-3">
          <div className="flex items-center gap-2">
            <Icon aria-hidden="true" className="h-4 w-4 text-text-secondary" />
            <h3 className="text-body-sm font-semibold text-text-primary">{t(meta.titleKey)}</h3>
          </div>
          <p
            className="text-h4 font-semibold text-text-primary"
            data-testid={`hospital-admin-total-${kind}`}
          >
            {total.data === undefined ? '—' : formatNumber(total.data.totalItems)}
          </p>
          <p className="flex-1 text-body-sm text-text-secondary">{t(descriptionKey)}</p>
          <div>
            <LinkButton href={meta.listPath} variant="secondary" size="sm">
              {t('hospitalAdmin.home.open', { section: t(meta.titleKey) })}
            </LinkButton>
          </div>
        </div>
      </Card>
    </li>
  );
}
