import { useState, type ReactNode } from 'react';

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { StatusBadge, type StatusKind } from '@/components/patterns';
import {
  DataTable,
  type DataTableColumn,
  Drawer,
  Pagination,
  SearchInput,
  Select,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatDateTime, useT, type MessageKey } from '@/i18n';

import { AsyncSection, GridEmpty } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';

import {
  HOSPITAL_SEARCH_MAX,
  HOSPITAL_STATUSES,
  HOSPITALS_PAGE_SIZE,
  hospitalsKeys,
  hospitalsService as service,
  type Hospital,
  type HospitalListQuery,
  type HospitalStatus,
} from './hospitals';

/**
 * Hospitals, live and read-only (#121): the platform's hospital inventory
 * from `GET /hospitals`, and one hospital from `GET /hospitals/:hospitalId`.
 *
 * Search, the status filter and paging are the server's (`q`, `status`,
 * `page`), so a filter covers every hospital, not just the page in view.
 * A row opens a detail panel read from the detail route, not from the row.
 * Nothing on this screen writes: creating a hospital or changing its status
 * is a later slice of #121.
 */

const STATUS_KEY: Readonly<Record<HospitalStatus, MessageKey>> = {
  ACTIVE: 'admin.hospitals.status.active',
  SUSPENDED: 'admin.hospitals.status.suspended',
  INACTIVE: 'admin.hospitals.status.inactive',
};

const STATUS_KIND: Readonly<Record<HospitalStatus, StatusKind>> = {
  ACTIVE: 'active',
  SUSPENDED: 'expiring',
  INACTIVE: 'archived',
};

function HospitalStatusBadge({ status }: { status: HospitalStatus | null }) {
  const t = useT();
  return status === null ? (
    <StatusBadge status="info" label={t('admin.hospitals.status.unknown')} />
  ) : (
    <StatusBadge status={STATUS_KIND[status]} label={t(STATUS_KEY[status])} />
  );
}

function isStatusFilter(value: string): value is HospitalStatus {
  return (HOSPITAL_STATUSES as readonly string[]).includes(value);
}

export function HospitalsSection() {
  const t = useT();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<HospitalStatus | 'all'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const q = useDebouncedValue(search.trim());
  const listQuery: HospitalListQuery = {
    page,
    ...(q.length > 0 ? { q } : {}),
    ...(status === 'all' ? {} : { status }),
  };
  const list = useQuery({
    queryKey: hospitalsKeys.list(listQuery),
    queryFn: () => service.list(listQuery),
    placeholderData: keepPreviousData,
  });

  const filtering = q.length > 0 || status !== 'all';
  const rows = list.data?.items ?? [];

  const columns: readonly DataTableColumn<Hospital>[] = [
    {
      id: 'name',
      header: t('admin.hospitals.column.name'),
      cell: (hospital) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-text-primary">{hospital.name}</div>
          {hospital.legalName === null ? null : (
            <div className="truncate text-caption text-text-secondary">{hospital.legalName}</div>
          )}
        </div>
      ),
    },
    {
      id: 'publicId',
      header: t('admin.hospitals.column.reference'),
      hideBelowMd: true,
      cell: (hospital) => (
        <span className="font-mono text-caption text-text-secondary" dir="ltr">
          {hospital.publicId}
        </span>
      ),
    },
    {
      id: 'status',
      header: t('admin.hospitals.column.status'),
      cell: (hospital) => <HospitalStatusBadge status={hospital.status} />,
    },
    {
      id: 'timezone',
      header: t('admin.hospitals.column.timezone'),
      hideBelowMd: true,
      cell: (hospital) => (
        <span className="text-text-secondary" dir="ltr">
          {hospital.timezone}
        </span>
      ),
    },
  ];

  return (
    <SectionShell
      slug="hospitals"
      toolbar={
        <>
          <ToolbarGrow>
            <SearchInput
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              onClear={() => {
                setSearch('');
                setPage(1);
              }}
              maxLength={HOSPITAL_SEARCH_MAX}
              placeholder={t('admin.hospitals.search.placeholder')}
              aria-label={t('admin.hospitals.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.hospitals.filter.statusAll') },
              ...HOSPITAL_STATUSES.map((value) => ({ value, label: t(STATUS_KEY[value]) })),
            ]}
            value={status}
            onChange={(value) => {
              setStatus(isStatusFilter(value) ? value : 'all');
              setPage(1);
            }}
            aria-label={t('admin.hospitals.filter.statusLabel')}
            containerClassName="sm:w-44"
          />
        </>
      }
    >
      <AsyncSection
        isLoading={list.isLoading}
        isError={list.isError}
        error={list.error}
        onRetry={() => void list.refetch()}
      >
        <div className="flex flex-col gap-3">
          <p className="text-caption text-text-secondary">{t('admin.hospitals.readOnly')}</p>
          <div className="rounded-surface border border-border bg-surface p-2 sm:p-3">
            <DataTable
              bare
              zebra={false}
              density="admin"
              stickyHeader={false}
              headerVoice="overline"
              columns={columns}
              rows={rows}
              getRowId={(hospital) => hospital.id}
              onRowClick={(hospital) => setSelectedId(hospital.id)}
              caption={t('admin.hospitals.caption')}
              emptyState={
                <GridEmpty>
                  {t(filtering ? 'admin.hospitals.empty.filtered' : 'admin.hospitals.empty.none')}
                </GridEmpty>
              }
            />
          </div>
          <Pagination
            page={list.data?.page ?? page}
            pageSize={HOSPITALS_PAGE_SIZE}
            totalItems={list.data?.totalItems ?? 0}
            onPageChange={setPage}
            disabled={list.isPlaceholderData}
          />
        </div>
      </AsyncSection>

      <Drawer
        open={selectedId !== null}
        onClose={() => setSelectedId(null)}
        title={t('admin.hospitals.detail.title')}
        size="md"
      >
        {selectedId === null ? null : <HospitalDetail hospitalId={selectedId} />}
      </Drawer>
    </SectionShell>
  );
}

function HospitalDetail({ hospitalId }: { hospitalId: string }) {
  const t = useT();
  const detail = useQuery({
    queryKey: hospitalsKeys.detail(hospitalId),
    queryFn: () => service.get(hospitalId),
  });
  const none = t('admin.hospitals.detail.none');

  return (
    <AsyncSection
      isLoading={detail.isLoading}
      isError={detail.isError}
      error={detail.error}
      onRetry={() => void detail.refetch()}
    >
      {detail.data ? (
        <div className="flex flex-col gap-6" data-testid="hospital-detail">
          <div className="min-w-0">
            <div className="text-h5 font-semibold text-text-primary">{detail.data.name}</div>
            <div className="mt-1.5">
              <HospitalStatusBadge status={detail.data.status} />
            </div>
          </div>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <DetailField label={t('admin.hospitals.column.reference')} ltr>
              {detail.data.publicId}
            </DetailField>
            <DetailField label={t('admin.hospitals.detail.legalName')}>
              {detail.data.legalName ?? none}
            </DetailField>
            <DetailField label={t('admin.hospitals.column.timezone')} ltr>
              {detail.data.timezone}
            </DetailField>
            <DetailField label={t('admin.hospitals.detail.phone')} ltr={detail.data.phone !== null}>
              {detail.data.phone ?? none}
            </DetailField>
            <DetailField label={t('admin.hospitals.detail.email')} ltr={detail.data.email !== null}>
              {detail.data.email ?? none}
            </DetailField>
            <DetailField label={t('admin.hospitals.detail.created')}>
              {formatDateTime(detail.data.createdAt)}
            </DetailField>
            <DetailField label={t('admin.hospitals.detail.updated')}>
              {formatDateTime(detail.data.updatedAt)}
            </DetailField>
          </dl>
        </div>
      ) : null}
    </AsyncSection>
  );
}

function DetailField({
  label,
  ltr = false,
  children,
}: {
  label: string;
  ltr?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption text-text-secondary">{label}</dt>
      <dd className="break-words text-body-sm text-text-primary" {...(ltr ? { dir: 'ltr' } : {})}>
        {children}
      </dd>
    </div>
  );
}
