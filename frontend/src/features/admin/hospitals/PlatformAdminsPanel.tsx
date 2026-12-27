import { useEffect, useState } from 'react';

import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { StatusBadge, type StatusKind } from '@/components/patterns';
import { Pagination, SearchInput, Select } from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatDateTime, useT, type MessageKey } from '@/i18n';

import { AsyncSection, GridEmpty } from '../components/primitives';

import {
  ADMIN_ROSTER_STATUSES,
  HOSPITAL_SEARCH_MAX,
  HOSPITALS_PAGE_SIZE,
  type AdminRosterStatus,
} from './hospitals';
import {
  grantState,
  listPlatformAdmins,
  platformAdminKeys,
  type GrantState,
  type PlatformAdminGrant,
} from './platform-admins';

/**
 * Who holds Platform Admin scope (#288), read-only: search, status filter and
 * paging are the server's. The caller renders it only for an account holding
 * `roles.manage`; the server refuses anyone else.
 *
 * A panel of the Hospitals page rather than a section of its own: a new
 * `/admin` section also needs an entry in the API's search index
 * (`backend/src/modules/search`), whose spec compares the two.
 */

const FILTER_KEY: Readonly<Record<AdminRosterStatus, MessageKey>> = {
  active: 'admin.platformAdmins.filter.active',
  revoked: 'admin.platformAdmins.filter.revoked',
  all: 'admin.platformAdmins.filter.all',
};

const STATE: Readonly<Record<GrantState, { kind: StatusKind; labelKey: MessageKey }>> = {
  active: { kind: 'active', labelKey: 'admin.platformAdmins.state.active' },
  dormant: { kind: 'expiring', labelKey: 'admin.platformAdmins.state.dormant' },
  revoked: { kind: 'archived', labelKey: 'admin.platformAdmins.state.revoked' },
};

export function PlatformAdminsPanel() {
  const t = useT();
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<AdminRosterStatus>('active');
  const [search, setSearch] = useState('');
  const q = useDebouncedValue(search.trim());
  const query = { page, status, q };

  const list = useQuery({
    queryKey: platformAdminKeys.list(query),
    queryFn: ({ signal }) => listPlatformAdmins(query, signal),
    placeholderData: keepPreviousData,
  });

  // A page emptied by a change elsewhere steps back to the last that exists.
  const totalItems = list.data?.totalItems;
  useEffect(() => {
    if (totalItems === undefined) return;
    const last = Math.max(1, Math.ceil(totalItems / HOSPITALS_PAGE_SIZE));
    if (page > last) setPage(last);
  }, [totalItems, page]);

  const find = (value: string) => {
    setSearch(value);
    setPage(1);
  };
  const rows = list.data?.items ?? [];

  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption text-text-secondary">{t('admin.platformAdmins.help')}</p>
      <SearchInput
        value={search}
        onChange={(event) => find(event.target.value)}
        onClear={() => find('')}
        maxLength={HOSPITAL_SEARCH_MAX}
        placeholder={t('admin.hospitals.search.placeholder')}
        aria-label={t('admin.platformAdmins.search')}
      />
      <Select
        options={ADMIN_ROSTER_STATUSES.map((value) => ({ value, label: t(FILTER_KEY[value]) }))}
        value={status}
        onChange={(value) => {
          setStatus(ADMIN_ROSTER_STATUSES.find((known) => known === value) ?? 'active');
          setPage(1);
        }}
        aria-label={t('admin.platformAdmins.filter.label')}
      />
      <AsyncSection
        isLoading={list.isLoading}
        isError={list.isError}
        error={list.error}
        onRetry={() => void list.refetch()}
      >
        {rows.length === 0 ? (
          <GridEmpty>
            {t(q === '' ? 'admin.platformAdmins.empty' : 'admin.platformAdmins.emptySearch')}
          </GridEmpty>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            {rows.map((grant) => (
              <GrantRow key={`${grant.userId}-${grant.startedAt}`} grant={grant} />
            ))}
          </ul>
        )}
        <Pagination
          page={list.data?.page ?? page}
          pageSize={HOSPITALS_PAGE_SIZE}
          totalItems={totalItems ?? 0}
          onPageChange={setPage}
          disabled={list.isPlaceholderData}
        />
      </AsyncSection>
    </div>
  );
}

function GrantRow({ grant }: { grant: PlatformAdminGrant }) {
  const t = useT();
  const state = grantState(grant);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-3">
      <div className="min-w-0">
        <div className="truncate font-medium text-text-primary">{grant.displayName}</div>
        <div className="truncate font-mono text-caption text-text-secondary" dir="ltr">
          {grant.userId}
        </div>
        <div className="text-caption text-text-secondary">
          {t('admin.platformAdmins.since', { date: formatDateTime(grant.startedAt) })}
        </div>
        {grant.revokedAt === null ? null : (
          <div className="text-caption text-text-secondary">
            {t('admin.platformAdmins.revokedOn', { date: formatDateTime(grant.revokedAt) })}
          </div>
        )}
        {state === 'dormant' ? (
          <div className="text-caption text-text-secondary">
            {t('admin.platformAdmins.dormantHelp')}
          </div>
        ) : null}
      </div>
      <StatusBadge status={STATE[state].kind} label={t(STATE[state].labelKey)} />
    </li>
  );
}
