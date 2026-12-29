import { useCallback, useEffect, useMemo, useState } from 'react';

import { EmptyState } from '@/components/feedback';
import {
  Badge,
  DataTable,
  Pagination,
  SearchInput,
  Select,
  type DataTableColumn,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatDateTime, isolate, useT, type MessageKey } from '@/i18n';

import { useStaffingRoster } from '../api/staffing-queries';
import { isRetryable } from '../model/errors';
import {
  ROSTER_PAGE_SIZE,
  ROSTER_STATUSES,
  type RosterEntry,
  type RosterKind,
  type RosterStatus,
} from '../model/staffing';

import { RefusalAlert } from './RefusalAlert';

const STATUS_KEY: Readonly<Record<RosterStatus, MessageKey>> = {
  active: 'hospitalAdmin.staffing.roster.status.active',
  ended: 'hospitalAdmin.staffing.roster.status.ended',
  all: 'hospitalAdmin.staffing.roster.status.all',
};

/** The server's lower-case staff roles (`StaffRole`); any other is shown as sent. */
const ROLE_KEY: Readonly<Record<string, MessageKey>> = {
  doctor: 'hospitalAdmin.staffing.role.doctor',
  nurse: 'hospitalAdmin.staffing.role.nurse',
  receptionist: 'hospitalAdmin.staffing.role.receptionist',
  laboratory: 'hospitalAdmin.staffing.role.laboratory',
  pharmacy: 'hospitalAdmin.staffing.role.pharmacy',
};

const COPY: Readonly<
  Record<
    RosterKind,
    {
      readonly caption: MessageKey;
      readonly search: MessageKey;
      readonly empty: MessageKey;
      readonly noMatch: MessageKey;
      readonly error: MessageKey;
    }
  >
> = {
  employments: {
    caption: 'hospitalAdmin.staffing.roster.employments.caption',
    search: 'hospitalAdmin.staffing.roster.employments.search',
    empty: 'hospitalAdmin.staffing.roster.employments.empty',
    noMatch: 'hospitalAdmin.staffing.roster.noMatch',
    error: 'hospitalAdmin.staffing.roster.employments.error',
  },
  affiliations: {
    caption: 'hospitalAdmin.staffing.roster.affiliations.caption',
    search: 'hospitalAdmin.staffing.roster.affiliations.search',
    empty: 'hospitalAdmin.staffing.roster.affiliations.empty',
    noMatch: 'hospitalAdmin.staffing.roster.noMatch',
    error: 'hospitalAdmin.staffing.roster.affiliations.error',
  },
};

/**
 * One of this hospital's staffing rosters (#200): its doctor employments or
 * its staff affiliations, newest first. Search, the status filter and paging
 * are the server's (`q`, `status`, `page`); nothing is filtered or invented
 * here. `action` renders the row's own control (open the record, end the
 * affiliation); the write itself, and the re-read after it, stay with the
 * caller.
 */
export function StaffingRoster({
  kind,
  action,
}: {
  kind: RosterKind;
  action: (row: RosterEntry) => React.ReactNode;
}) {
  const t = useT();
  const copy = COPY[kind];
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<RosterStatus>('active');
  const q = useDebouncedValue(search.trim(), 300);

  // The page belongs to the question it was chosen for: a new search or
  // status starts at page 1 in the same render, so no request is sent for
  // the new question at the old page.
  const question = `${status}\u0000${q}`;
  const [paging, setPaging] = useState({ question, page: 1 });
  const page = paging.question === question ? paging.page : 1;
  const setPage = useCallback((next: number) => setPaging({ question, page: next }), [question]);

  const query = useMemo(
    () => ({ page, status, ...(q === '' ? {} : { q: q.slice(0, 120) }) }),
    [page, status, q],
  );
  const roster = useStaffingRoster(kind, query);

  // A page emptied by a change elsewhere (an affiliation ended) steps back.
  const totalPages = roster.data?.totalPages;
  useEffect(() => {
    if (totalPages !== undefined && page > Math.max(totalPages, 1)) setPage(Math.max(totalPages, 1));
  }, [page, setPage, totalPages]);

  const columns = useMemo<ReadonlyArray<DataTableColumn<RosterEntry>>>(
    () => [
      {
        id: 'name',
        header: t('hospitalAdmin.staffing.roster.name'),
        cell: (row) => (
          <span className="font-medium text-text-primary">{isolate(row.displayName)}</span>
        ),
        rowHeader: true,
      },
      ...(kind === 'affiliations'
        ? [
            {
              id: 'role',
              header: t('hospitalAdmin.staffing.roster.role'),
              cell: (row: RosterEntry) => {
                return Object.hasOwn(ROLE_KEY, row.role) ? t(ROLE_KEY[row.role]!) : row.role;
              },
            },
          ]
        : []),
      {
        id: 'department',
        header: t('hospitalAdmin.staffing.department'),
        cell: (row) =>
          row.department === null
            ? t('hospitalAdmin.staffing.noDepartment')
            : isolate(row.department.name),
        hideBelowMd: true,
      },
      {
        id: 'started',
        header: t('hospitalAdmin.staffing.started'),
        cell: (row) => formatDateTime(row.startedAt),
        hideBelowMd: true,
      },
      {
        id: 'ended',
        header: t('hospitalAdmin.staffing.ended'),
        cell: (row) => (row.endedAt === null ? '—' : formatDateTime(row.endedAt)),
        hideBelowMd: true,
      },
      {
        id: 'status',
        header: t('hospitalAdmin.field.status'),
        cell: (row) => (
          <Badge variant={row.active ? 'success' : 'neutral'}>
            {t(
              row.active
                ? 'hospitalAdmin.staffing.status.active'
                : 'hospitalAdmin.staffing.status.ended',
            )}
          </Badge>
        ),
      },
      {
        id: 'actions',
        header: t('hospitalAdmin.staffing.actions'),
        align: 'right',
        cell: (row) => action(row),
      },
    ],
    [action, kind, t],
  );

  const filtered = q !== '' || status !== 'active';

  return (
    <section className="flex flex-col gap-3" aria-label={t(copy.caption)}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <SearchInput
          aria-label={t(copy.search)}
          placeholder={t(copy.search)}
          value={search}
          maxLength={120}
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch('')}
          containerClassName="sm:max-w-sm sm:flex-1"
        />
        <Select
          label={t('hospitalAdmin.field.status')}
          value={status}
          onChange={(next) => setStatus(next as RosterStatus)}
          options={ROSTER_STATUSES.map((value) => ({ value, label: t(STATUS_KEY[value]) }))}
          containerClassName="sm:w-48"
        />
      </div>

      {roster.isPending && roster.fetchStatus === 'idle' ? null : roster.isError &&
        roster.data === undefined &&
        !isRetryable(roster.error) ? (
        <RefusalAlert titleKey={copy.error} error={roster.error} />
      ) : (
        <DataTable
          columns={columns}
          rows={roster.data?.items ?? []}
          getRowId={(row) => row.id}
          caption={t(copy.caption)}
          loading={roster.isPending || roster.isPlaceholderData}
          error={
            roster.isError
              ? { title: t(copy.error), onRetry: () => void roster.refetch(), error: roster.error }
              : undefined
          }
          emptyState={
            filtered ? (
              <EmptyState title={t(copy.noMatch)} headingLevel="h3" />
            ) : (
              <EmptyState title={t(copy.empty)} headingLevel="h3" />
            )
          }
        />
      )}

      {roster.data === undefined || roster.data.totalItems <= ROSTER_PAGE_SIZE ? null : (
        <Pagination
          page={page}
          pageSize={ROSTER_PAGE_SIZE}
          totalItems={roster.data.totalItems}
          onPageChange={setPage}
          disabled={roster.isFetching}
        />
      )}
    </section>
  );
}
