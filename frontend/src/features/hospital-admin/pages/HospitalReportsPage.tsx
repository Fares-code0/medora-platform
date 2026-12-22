import { ChartColumnBig } from 'lucide-react';

import { EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { useT } from '@/i18n';

/**
 * Hospital reports (#120 journey 6, ADR-061 §9 D9) — unavailable.
 *
 * Every `/reports` route (`reports.controller.ts`, `analytics.controller.ts`)
 * is `@Can('appointments.manageOwn')` and scoped to the caller's own doctor
 * row, so no endpoint answers a Hospital Admin with this hospital's figures.
 * Until an administrator-level, hospital-scoped report contract exists
 * (#289), the page says so. It calls no API and renders no figures: a
 * platform-wide or doctor-own number shown here would be presented as this
 * hospital's.
 */
export function HospitalReportsPage() {
  const t = useT();
  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader title={t('nav.reports')} />
        <EmptyState
          icon={ChartColumnBig}
          tone="info"
          title={t('hospitalAdmin.reports.unavailable.title')}
          description={t('hospitalAdmin.reports.unavailable.body')}
        />
      </PageSections>
    </PageContainer>
  );
}
