import type { ReactNode } from 'react';

import { DistributionBars } from '@/components/charts';
import { DashboardWidget, Fact, FactGrid, type DashboardWidgetChrome } from '@/components/patterns';
import { LinkButton } from '@/components/ui';
import { formatNumber, useT, type MessageKey } from '@/i18n';
import { routes } from '@/routes';

import { useEntityList, useHospitalProfile } from '../api/queries';
import { useStaffingRoster } from '../api/staffing-queries';
import { ENTITY } from '../model/entities';
import { isRetryable, refusalText } from '../model/errors';
import type { RosterKind } from '../model/staffing';
import type { EntityKind } from '../model/types';

import { StatusBadge } from './StatusBadge';

/**
 * The Hospital Admin Overview's widgets. Each one reads its own query; the
 * structural totals share their query keys with each other and with the list
 * pages, so the structure chart beside the three totals costs no request.
 * Every figure is the server's `totalItems` for the session's hospital.
 */

/** A failed query as the widget shell's error: its refusal, and Retry only where it can help. */
function widgetError(
  t: ReturnType<typeof useT>,
  error: unknown,
  onRetry: () => void,
): { readonly title: string; readonly onRetry?: () => void } | undefined {
  if (error === null || error === undefined) return undefined;
  const title = refusalText(error, t);
  return isRetryable(error) ? { title, onRetry } : { title };
}

/** One server total on the shared widget shell: the figure, a caption, a link. */
function TotalWidget({
  title,
  testId,
  total,
  pending,
  error,
  onRetry,
  caption,
  action,
  menu,
  className,
}: {
  title: string;
  testId: string;
  total: number | undefined;
  pending: boolean;
  error: unknown;
  onRetry: () => void;
  caption: string;
  action: ReactNode;
} & DashboardWidgetChrome) {
  const t = useT();
  return (
    <DashboardWidget
      title={title}
      menu={menu}
      className={className}
      loading={pending}
      error={widgetError(t, error, onRetry)}
    >
      <div className="flex h-full flex-col gap-3">
        <p className="text-h3 font-semibold tabular-nums text-text-primary" data-testid={testId}>
          {total === undefined ? '—' : formatNumber(total)}
        </p>
        <p className="flex-1 text-body-sm text-text-secondary">{caption}</p>
        <div>{action}</div>
      </div>
    </DashboardWidget>
  );
}

function EntityTotalWidget({
  kind,
  captionKey,
  ...chrome
}: { kind: EntityKind; captionKey: MessageKey } & DashboardWidgetChrome) {
  const t = useT();
  const meta = ENTITY[kind];
  const total = useEntityList(kind, { page: 1, pageSize: 1 });
  return (
    <TotalWidget
      {...chrome}
      title={t(meta.titleKey)}
      testId={`hospital-admin-total-${kind}`}
      total={total.data?.totalItems}
      pending={total.isPending && total.fetchStatus !== 'idle'}
      error={total.error}
      onRetry={() => void total.refetch()}
      caption={t(captionKey)}
      action={
        <LinkButton href={meta.listPath} variant="secondary" size="sm">
          {t('hospitalAdmin.home.open', { section: t(meta.titleKey) })}
        </LinkButton>
      }
    />
  );
}

export function ClinicsTotalWidget(chrome: DashboardWidgetChrome) {
  return (
    <EntityTotalWidget kind="clinics" captionKey="hospitalAdmin.clinics.caption" {...chrome} />
  );
}

export function LocationsTotalWidget(chrome: DashboardWidgetChrome) {
  return (
    <EntityTotalWidget kind="locations" captionKey="hospitalAdmin.locations.caption" {...chrome} />
  );
}

export function DepartmentsTotalWidget(chrome: DashboardWidgetChrome) {
  return (
    <EntityTotalWidget
      kind="departments"
      captionKey="hospitalAdmin.departments.caption"
      {...chrome}
    />
  );
}

function RosterTotalWidget({
  kind,
  titleKey,
  captionKey,
  ...chrome
}: { kind: RosterKind; titleKey: MessageKey; captionKey: MessageKey } & DashboardWidgetChrome) {
  const t = useT();
  const roster = useStaffingRoster(kind, { page: 1, status: 'active' });
  return (
    <TotalWidget
      {...chrome}
      title={t(titleKey)}
      testId={`hospital-admin-total-${kind}`}
      total={roster.data?.totalItems}
      pending={roster.isPending && roster.fetchStatus !== 'idle'}
      error={roster.error}
      onRetry={() => void roster.refetch()}
      caption={t(captionKey)}
      action={
        <LinkButton href={routes.hospitalAdmin.staffing} variant="secondary" size="sm">
          {t('hospitalAdmin.widget.openStaffing')}
        </LinkButton>
      }
    />
  );
}

export function ActiveDoctorsWidget(chrome: DashboardWidgetChrome) {
  return (
    <RosterTotalWidget
      kind="employments"
      titleKey="hospitalAdmin.widget.doctors.title"
      captionKey="hospitalAdmin.widget.doctors.description"
      {...chrome}
    />
  );
}

export function ActiveStaffWidget(chrome: DashboardWidgetChrome) {
  return (
    <RosterTotalWidget
      kind="affiliations"
      titleKey="hospitalAdmin.widget.staff.title"
      captionKey="hospitalAdmin.widget.staff.description"
      {...chrome}
    />
  );
}

export function HospitalProfileWidget({ menu, className }: DashboardWidgetChrome) {
  const t = useT();
  const profile = useHospitalProfile();
  return (
    <DashboardWidget
      title={t('hospitalAdmin.profile.title')}
      subtitle={t('hospitalAdmin.profile.readOnly')}
      menu={menu}
      className={className}
      loading={profile.isPending && profile.fetchStatus !== 'idle'}
      error={widgetError(t, profile.error, () => void profile.refetch())}
    >
      {profile.data === undefined ? null : (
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
    </DashboardWidget>
  );
}

const STRUCTURE: readonly EntityKind[] = ['clinics', 'locations', 'departments'];

/** The three structural totals side by side — the same queries as their own widgets. */
export function HospitalStructureWidget({ menu, className }: DashboardWidgetChrome) {
  const t = useT();
  const clinics = useEntityList('clinics', { page: 1, pageSize: 1 });
  const locations = useEntityList('locations', { page: 1, pageSize: 1 });
  const departments = useEntityList('departments', { page: 1, pageSize: 1 });
  const queries = [clinics, locations, departments];
  const failed = queries.find((query) => query.isError);
  const pending = queries.some((query) => query.isPending && query.fetchStatus !== 'idle');
  const points = STRUCTURE.map((kind, index) => ({
    label: t(ENTITY[kind].titleKey),
    value: queries[index]?.data?.totalItems ?? 0,
  }));
  const title = t('hospitalAdmin.home.unitsHeading');

  return (
    <DashboardWidget
      title={title}
      menu={menu}
      className={className}
      loading={pending}
      error={widgetError(t, failed?.error, () => {
        for (const query of queries) if (query.isError) void query.refetch();
      })}
    >
      <DistributionBars
        ariaLabel={title}
        formatValue={formatNumber}
        series={{ name: title, tone: 'primary', points }}
      />
    </DashboardWidget>
  );
}
