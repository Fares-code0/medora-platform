import { useEffect, useMemo, useState } from 'react';

import { Plus } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { useCan, useToast } from '@/app/providers';
import { EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import {
  Button,
  DataTable,
  Pagination,
  SearchInput,
  Select,
  type DataTableColumn,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatDate, useT } from '@/i18n';

import { useEntityList, useEntityMutations, type EntityOf } from '../api/queries';
import { EntityFormDialog } from '../components/EntityFormDialog';
import { RefusalAlert } from '../components/RefusalAlert';
import { StatusBadge } from '../components/StatusBadge';
import { ENTITY } from '../model/entities';
import { isRetryable } from '../model/errors';
import { emptyDraft, toInput, type DraftOf } from '../model/form';
import type { ActiveStatus, EntityKind } from '../model/types';

const PAGE_SIZE = 20;
const ALL = 'all';

/**
 * One hospital-tier collection — clinics, locations or departments (#120).
 *
 * Search, the status filter and paging are the server's (`q`, `status`,
 * `page`, `pageSize`); the client never filters a page it was sent. The
 * hospital is the session's, inside the query layer. Creating is offered
 * only with `settings.manageSystem`, the capability the API requires, and a
 * new row is shown only once the server has stored it and the list is
 * re-read.
 */
export function EntityListPage<K extends EntityKind>({ kind }: { kind: K }) {
  const t = useT();
  const can = useCan();
  const navigate = useNavigate();
  const { toast } = useToast();
  const meta = ENTITY[kind];
  const canManage = can('settings.manageSystem');

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<string>(ALL);
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const q = useDebouncedValue(search.trim(), 300);

  // A new question starts at its first page.
  useEffect(() => setPage(1), [q, status]);

  const query = useMemo(
    () => ({
      page,
      pageSize: PAGE_SIZE,
      ...(q === '' ? {} : { q }),
      ...(status === ALL ? {} : { status: status as ActiveStatus }),
    }),
    [page, q, status],
  );
  const list = useEntityList(kind, query);
  const { create } = useEntityMutations(kind);

  // A page emptied by a change elsewhere steps back rather than showing nothing.
  const totalPages = list.data?.totalPages;
  useEffect(() => {
    if (totalPages !== undefined && totalPages > 0 && page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const filtered = q !== '' || status !== ALL;
  const columns = useColumns(kind);

  const submitCreate = (draft: DraftOf[K]) => {
    create.mutate(toInput(kind, draft), {
      onSuccess: (created) => {
        setCreating(false);
        toast({ variant: 'success', title: t(meta.createdKey) });
        navigate(meta.detailPath((created as { id: string }).id));
      },
    });
  };

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={t(meta.titleKey)}
          caption={t(meta.captionKey)}
          showCaption
          actions={
            canManage ? (
              <Button
                leadingIcon={Plus}
                onClick={() => {
                  create.reset();
                  setCreating(true);
                }}
              >
                {t(meta.newKey)}
              </Button>
            ) : null
          }
        />

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <SearchInput
            aria-label={t(meta.searchLabelKey)}
            placeholder={t(meta.searchLabelKey)}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            containerClassName="sm:max-w-sm sm:flex-1"
          />
          <Select
            label={t('hospitalAdmin.field.status')}
            value={status}
            onChange={setStatus}
            options={[
              { value: ALL, label: t('hospitalAdmin.status.all') },
              { value: 'ACTIVE', label: t('hospitalAdmin.status.active') },
              { value: 'INACTIVE', label: t('hospitalAdmin.status.inactive') },
            ]}
            containerClassName="sm:w-48"
          />
        </div>

        {list.isError && list.data === undefined && !isRetryable(list.error) ? (
          <RefusalAlert titleKey="hospitalAdmin.list.error" error={list.error} />
        ) : (
          <DataTable
            columns={columns}
            rows={list.data?.items ?? []}
            getRowId={(row) => row.id}
            caption={t(meta.titleKey)}
            loading={list.isPending && list.fetchStatus !== 'idle'}
            error={
              list.isError
                ? { title: t('hospitalAdmin.list.error'), onRetry: () => void list.refetch(), error: list.error }
                : undefined
            }
            onRowClick={(row) => navigate(meta.detailPath(row.id))}
            emptyState={
              filtered ? (
                <EmptyState title={t(meta.noMatchKey)} headingLevel="h3" />
              ) : (
                <EmptyState
                  title={t(meta.emptyTitleKey)}
                  description={t(meta.emptyBodyKey)}
                  headingLevel="h3"
                />
              )
            }
          />
        )}

        {list.data === undefined || list.data.totalItems <= PAGE_SIZE ? null : (
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            totalItems={list.data.totalItems}
            onPageChange={setPage}
            disabled={list.isFetching}
          />
        )}
      </PageSections>

      <EntityFormDialog
        kind={kind}
        open={creating}
        title={t(meta.createTitleKey)}
        initial={emptyDraft(kind)}
        submitting={create.isPending}
        error={create.error}
        onClose={() => setCreating(false)}
        onSubmit={submitCreate}
      />
    </PageContainer>
  );
}

function useColumns<K extends EntityKind>(kind: K): ReadonlyArray<DataTableColumn<EntityOf[K]>> {
  const t = useT();
  return useMemo(() => {
    const name: DataTableColumn<EntityOf[K]> = {
      id: 'name',
      header: t('hospitalAdmin.field.name'),
      cell: (row) => <span className="font-medium text-text-primary">{row.name}</span>,
      rowHeader: true,
    };
    const status: DataTableColumn<EntityOf[K]> = {
      id: 'status',
      header: t('hospitalAdmin.field.status'),
      cell: (row) => <StatusBadge status={row.status} />,
    };
    const updated: DataTableColumn<EntityOf[K]> = {
      id: 'updated',
      header: t('hospitalAdmin.field.updated'),
      cell: (row) => formatDate(row.updatedAt),
      hideBelowMd: true,
    };
    const middle: DataTableColumn<EntityOf[K]>[] =
      kind === 'locations'
        ? [
            {
              id: 'place',
              header: t('hospitalAdmin.field.city'),
              cell: (row) => {
                const location = row as EntityOf['locations'];
                return `${location.city}, ${location.countryCode}`;
              },
            },
          ]
        : kind === 'departments'
          ? [
              {
                id: 'description',
                header: t('hospitalAdmin.field.description'),
                cell: (row) => (row as EntityOf['departments']).description,
                hideBelowMd: true,
              },
            ]
          : [];
    return [name, ...middle, status, updated];
  }, [kind, t]);
}
