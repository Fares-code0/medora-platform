import { useState } from 'react';

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { StatusBadge } from '@/components/patterns';
import { Pagination } from '@/components/ui';
import { formatDate, useT } from '@/i18n';

import { AsyncSection, GridEmpty } from '../components/primitives';

import {
  INSURANCE_PAGE_SIZE,
  insuranceKeys,
  insuranceService as service,
  type HospitalCoverage,
} from './insurance';

/**
 * The insurance one hospital accepts, read-only (ADR-062 §8a): only that
 * hospital's own administrator adds or edits it. Rendered per hospital, by a
 * caller that is keyed by the hospital.
 */
export function HospitalCoveragePanel({ hospitalId }: { hospitalId: string }) {
  const t = useT();
  const [page, setPage] = useState(1);
  const coverage = useQuery({
    queryKey: insuranceKeys.coverage(hospitalId, page),
    queryFn: () => service.listCoverage(hospitalId, page),
    placeholderData: keepPreviousData,
  });
  const rows = coverage.data?.items ?? [];
  const names = useQuery({
    queryKey: insuranceKeys.names,
    queryFn: () => service.providerNames(),
    enabled: rows.length > 0,
  });

  const insurer = (row: HospitalCoverage): string => {
    if (names.data !== undefined) {
      return names.data.get(row.providerId) ?? t('admin.insurance.insurer.unknown');
    }
    return t(
      names.isError ? 'admin.insurance.insurer.unavailable' : 'admin.insurance.insurer.loading',
    );
  };
  const day = (value: string | null): string =>
    // A calendar date, read at local midnight so it formats as the same day.
    value === null ? t('admin.insurance.coverage.noLimit') : formatDate(`${value}T00:00:00`);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="hospital-coverage-heading">
      <h3 id="hospital-coverage-heading" className="text-body font-semibold text-text-primary">
        {t('admin.insurance.coverage.title')}
      </h3>
      <p className="text-caption text-text-secondary">{t('admin.insurance.coverage.help')}</p>
      <AsyncSection
        isLoading={coverage.isLoading}
        isError={coverage.isError}
        error={coverage.error}
        onRetry={() => void coverage.refetch()}
      >
        {rows.length === 0 ? (
          <GridEmpty>{t('admin.insurance.coverage.empty')}</GridEmpty>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <div className="font-medium text-text-primary">{insurer(row)}</div>
                  <div className="text-body-sm text-text-primary">
                    <bdi>{row.planName}</bdi> (<bdi>{row.planCode}</bdi>)
                  </div>
                  <div className="text-caption text-text-secondary">
                    {t('admin.insurance.coverage.dates', {
                      start: day(row.startsOn),
                      end: day(row.endsOn),
                    })}
                  </div>
                </div>
                <StatusBadge
                  status={row.active ? 'active' : 'archived'}
                  label={t(
                    row.active ? 'admin.hospitals.status.active' : 'admin.hospitals.status.inactive',
                  )}
                />
              </li>
            ))}
          </ul>
        )}
        {(coverage.data?.totalItems ?? 0) > INSURANCE_PAGE_SIZE ? (
          <Pagination
            page={coverage.data?.page ?? page}
            pageSize={INSURANCE_PAGE_SIZE}
            totalItems={coverage.data?.totalItems ?? 0}
            onPageChange={setPage}
            disabled={coverage.isPlaceholderData}
          />
        ) : null}
      </AsyncSection>
    </section>
  );
}
