import { useMemo, useState } from 'react';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search, Users } from 'lucide-react';

import { contextRefusalOf } from '@/api/write-refusal';
import { Alert, EmptyState, ErrorState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import { Button, DataTable, Input, Pagination, type DataTableColumn } from '@/components/ui';
import { useT, type TranslateFn } from '@/i18n';
import { isApiError } from '@/types/api';

import {
  DIRECTORY_PAGE_SIZE,
  maskedDirectoryService,
  staffDirectoryKeys,
  type MaskedPatient,
} from './masked-directory';

/**
 * The patient directory for Reception, Laboratory and Pharmacy (DEC-006a).
 *
 * Masked by the server, read-only, and without a reveal: the staff roles hold
 * `patients.view` (the masked projection) and not `patients.revealIdentity`.
 * It answers "is this patient registered, and under which Medora id", which
 * is what a front desk or a laboratory needs to match a request to a record —
 * not who the patient is. Opening a chart is not offered: charts are reached
 * through a care relationship, which no staff role has.
 *
 * The server matches a Patient ID or a whole name, so a search is sent when
 * the user asks for it, not while they type. A phone number or an MRN is
 * refused, and the page says so instead of showing an empty result.
 */

const show = (value: string | null) => value ?? '—';

function directoryColumns(t: TranslateFn): ReadonlyArray<DataTableColumn<MaskedPatient>> {
  return [
    {
      id: 'patientId',
      header: t('staff.directory.column.patientId'),
      cell: (row) => (
        <span className="font-mono" dir="ltr">
          {row.patientId}
        </span>
      ),
    },
    { id: 'name', header: t('staff.directory.column.name'), cell: (row) => row.name },
    {
      id: 'mrn',
      header: t('staff.directory.column.mrn'),
      cell: (row) => (
        <span className="font-mono" dir="ltr">
          {row.mrn}
        </span>
      ),
    },
    {
      id: 'dateOfBirth',
      header: t('staff.directory.column.dateOfBirth'),
      cell: (row) => (
        <span className="tabular-nums" dir="ltr">
          {show(row.dateOfBirth)}
        </span>
      ),
    },
    {
      id: 'phone',
      header: t('staff.directory.column.phone'),
      cell: (row) => (
        <span className="font-mono" dir="ltr">
          {show(row.phone)}
        </span>
      ),
    },
  ];
}

export interface MaskedDirectoryPageProps {
  /** The page heading; the staff workspaces' own by default. */
  readonly title?: string;
  readonly caption?: string;
  /**
   * Makes each row selectable and reports the chosen patient (the Hospital
   * Admin's account linking, #125). Without it the directory stays
   * read-only, as the staff workspaces have it.
   */
  readonly onSelect?: (patient: MaskedPatient) => void;
  /** Says what selecting a row does, shown right above the table. */
  readonly selectHint?: string;
}

export function MaskedDirectoryPage({
  title,
  caption,
  onSelect,
  selectHint,
}: MaskedDirectoryPageProps = {}) {
  const t = useT();
  const columns = useMemo(() => directoryColumns(t), [t]);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');

  const query = useQuery({
    queryKey: [...staffDirectoryKeys.lists(), { q, page }] as const,
    queryFn: () => maskedDirectoryService.list({ q, page }),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

  const rows = query.data?.items ?? [];
  // A refused read is not a transient fault: it says why, and offers Retry
  // only where the account's hospital or standing can change meanwhile.
  const refused = isApiError(query.error) && query.error.kind === 'forbidden';
  const canChange = contextRefusalOf(query.error) !== undefined;
  const unsupported = isApiError(query.error) && query.error.code === 'directory_search_not_allowed';

  return (
    <PageContainer width="2xl">
      <PageSections>
        <ContentHeader
          title={title ?? t('staff.directory.title')}
          caption={caption ?? t('staff.directory.caption')}
          icon={Users}
        />

        <Alert variant="info" title={t('staff.directory.maskedTitle')}>
          {t('staff.directory.maskedBody')}
        </Alert>

        <form
          role="search"
          className="flex max-w-lg items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setQ(search.trim());
            setPage(1);
          }}
        >
          <Input
            type="search"
            label={t('staff.directory.searchLabel')}
            leadingIcon={Search}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              // An emptied box is the whole directory again.
              if (event.target.value.trim() === '') {
                setQ('');
                setPage(1);
              }
            }}
            placeholder={t('staff.directory.searchPlaceholder')}
            containerClassName="flex-1"
          />
          <Button type="submit" variant="secondary">
            {t('ui.search')}
          </Button>
        </form>

        {selectHint === undefined ? null : (
          <p className="text-body-sm text-text-secondary">
            {selectHint}
          </p>
        )}

        {unsupported ? (
          <EmptyState
            title={t('staff.directory.unsupported.title')}
            description={t('staff.directory.unsupported.body')}
          />
        ) : refused ? (
          <ErrorState
            error={query.error}
            {...(canChange
              ? { onRetry: () => void query.refetch() }
              : {
                  title: t('staff.directory.loadFailed'),
                  description: t('admin.refusal.loadForbidden'),
                })}
          />
        ) : (
          <DataTable
            caption={t('staff.directory.tableCaption')}
            columns={columns}
            rows={rows}
            getRowId={(row) => row.patientId}
            // A placeholder page (the previous search, kept while the next
            // loads) is not offered for selection.
            onRowClick={query.isPlaceholderData ? undefined : onSelect}
            loading={query.isPending}
            error={
              query.isError
                ? { title: t('staff.directory.loadFailed'), onRetry: () => void query.refetch(), error: query.error }
                : undefined
            }
            emptyState={
              <EmptyState
                title={t(q === '' ? 'staff.directory.empty.title' : 'staff.directory.noMatch.title')}
                description={t(
                  q === '' ? 'staff.directory.empty.body' : 'staff.directory.noMatch.body',
              )}
            />
          }
        />
        )}

        {!unsupported && query.data !== undefined && query.data.totalItems > DIRECTORY_PAGE_SIZE ? (
          <Pagination
            page={query.data.page}
            pageSize={DIRECTORY_PAGE_SIZE}
            totalItems={query.data.totalItems}
            onPageChange={setPage}
            disabled={query.isFetching}
          />
        ) : null}
      </PageSections>
    </PageContainer>
  );
}
