import { useEffect, useRef, useState } from 'react';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';

import { useCan, useToast } from '@/app/providers';
import { StatusBadge } from '@/components/patterns';
import {
  Button,
  ConfirmationDialog,
  DataTable,
  type DataTableColumn,
  Pagination,
  SearchInput,
  Select,
} from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { useT, type MessageKey } from '@/i18n';
import type { ApiError } from '@/types/api';

import { AsyncSection, GridEmpty } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';

import {
  INSURANCE_PAGE_SIZE,
  insuranceKeys,
  insuranceService as service,
  PROVIDER_SEARCH_MAX,
  type InsuranceProvider,
  type ProviderChanges,
  type ProviderQuery,
} from './insurance';
import { ProviderFailure } from './ProviderFailure';
import { ProviderFormDialog } from './ProviderFormDialog';

/**
 * Insurance providers (#129, ADR-062 D-261-04): the platform's one insurer
 * list, from which each hospital records its own coverage.
 *
 * Search, the status filter and paging are the server's. Every route needs
 * `settings.manageSystem`; without it nothing is requested. An insurer is
 * deactivated, never deleted. Mounted on the platform tier only; the server
 * refuses these writes to anyone else.
 */

const FORBIDDEN: ApiError = { kind: 'forbidden' };

type StatusFilter = 'all' | 'active' | 'inactive';
const STATUS_FILTERS: Readonly<Record<StatusFilter, MessageKey>> = {
  all: 'admin.hospitals.filter.statusAll',
  active: 'admin.hospitals.status.active',
  inactive: 'admin.hospitals.status.inactive',
};

function isStatusFilter(value: string): value is StatusFilter {
  return Object.hasOwn(STATUS_FILTERS, value);
}

export function InsuranceProvidersSection() {
  const t = useT();
  const can = useCan();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const allowed = can('settings.manageSystem');
  const canManage = allowed && service.writable;

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ readonly provider: InsuranceProvider | null } | null>(null);
  const [switching, setSwitching] = useState<InsuranceProvider | null>(null);
  /**
   * One write per opening of a dialog, freed by a failure. `isPending` turns
   * on only at the next render, too late to stop a quick second press.
   */
  const inFlight = useRef(false);

  const q = useDebouncedValue(search.trim());
  const query: ProviderQuery = {
    page,
    ...(q === '' ? {} : { q }),
    ...(status === 'all' ? {} : { active: status === 'active' }),
  };
  const list = useQuery({
    queryKey: insuranceKeys.providers(query),
    queryFn: () => service.listProviders(query),
    enabled: allowed,
    placeholderData: keepPreviousData,
  });

  // Deactivating the last row of a filtered page steps back to one that exists.
  const totalPages = list.data?.totalPages;
  useEffect(() => {
    if (totalPages !== undefined && page > Math.max(1, totalPages)) {
      setPage(Math.max(1, totalPages));
    }
  }, [page, totalPages]);

  // Under the root: the names a hospital's coverage shows are re-read too.
  const reread = () => queryClient.invalidateQueries({ queryKey: insuranceKeys.root });

  const save = useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: ProviderChanges }) =>
      id === null ? service.createProvider(body) : service.updateProvider(id, body),
    onSuccess: async (_provider, { id }) => {
      setForm(null);
      toast({
        variant: 'success',
        title: t(id === null ? 'admin.insurance.toast.added' : 'admin.insurance.toast.saved'),
      });
      await reread();
    },
    // It may still have been applied; not awaited, so the refusal shows at once.
    onError: () => {
      inFlight.current = false;
      void reread();
    },
  });

  const setActive = useMutation({
    mutationFn: ({ id, active }: { id: string; active: boolean }) =>
      service.updateProvider(id, { active }),
    onSuccess: async (provider) => {
      setSwitching(null);
      toast({
        variant: 'success',
        title: t(
          provider.active ? 'admin.insurance.toast.activated' : 'admin.insurance.toast.deactivated',
        ),
      });
      await reread();
    },
    onError: () => {
      inFlight.current = false;
      void reread();
    },
  });

  const openForm = (provider: InsuranceProvider | null) => {
    save.reset();
    inFlight.current = false;
    setForm({ provider });
  };

  const none = t('admin.hospitals.detail.none');
  const ltr = (value: string | null) =>
    value === null ? (
      <span className="text-text-secondary">{none}</span>
    ) : (
      <bdi dir="ltr" className="break-all">
        {value}
      </bdi>
    );

  const columns: readonly DataTableColumn<InsuranceProvider>[] = [
    {
      id: 'name',
      header: t('admin.insurance.column.name'),
      rowHeader: true,
      cell: (provider) => (
        <span className="font-medium text-text-primary">{provider.name}</span>
      ),
    },
    {
      id: 'code',
      header: t('admin.insurance.column.code'),
      cell: (provider) => ltr(provider.code),
    },
    {
      id: 'phone',
      header: t('admin.hospitals.detail.phone'),
      hideBelowMd: true,
      cell: (provider) => ltr(provider.phone),
    },
    {
      id: 'website',
      header: t('admin.insurance.column.website'),
      hideBelowMd: true,
      // Text, not a link: the API accepts any URL scheme.
      cell: (provider) => ltr(provider.website),
    },
    {
      id: 'status',
      header: t('admin.hospitals.column.status'),
      cell: (provider) => (
        <StatusBadge
          status={provider.active ? 'active' : 'archived'}
          label={t(STATUS_FILTERS[provider.active ? 'active' : 'inactive'])}
        />
      ),
    },
    ...(canManage
      ? [
          {
            id: 'actions',
            header: t('admin.insurance.column.actions'),
            cell: (provider: InsuranceProvider) => (
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('admin.insurance.action.editNamed', { name: provider.name })}
                  onClick={() => openForm(provider)}
                >
                  {t('admin.insurance.action.edit')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t(
                    provider.active
                      ? 'admin.insurance.action.deactivateNamed'
                      : 'admin.insurance.action.activateNamed',
                    { name: provider.name },
                  )}
                  onClick={() => {
                    setActive.reset();
                    inFlight.current = false;
                    setSwitching(provider);
                  }}
                >
                  {t(
                    provider.active
                      ? 'admin.insurance.action.deactivate'
                      : 'admin.insurance.action.activate',
                  )}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const filtering = q !== '' || status !== 'all';
  const editing = form?.provider ?? null;
  const deactivating = switching?.active === true;

  return (
    <SectionShell
      slug="insurance"
      actions={
        canManage ? (
          <Button leadingIcon={Plus} onClick={() => openForm(null)}>
            {t('admin.insurance.action.add')}
          </Button>
        ) : undefined
      }
      toolbar={
        allowed ? (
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
                maxLength={PROVIDER_SEARCH_MAX}
                placeholder={t('admin.hospitals.search.placeholder')}
                aria-label={t('admin.insurance.search.label')}
              />
            </ToolbarGrow>
            <Select
              options={Object.entries(STATUS_FILTERS).map(([value, key]) => ({
                value,
                label: t(key),
              }))}
              value={status}
              onChange={(value) => {
                setStatus(isStatusFilter(value) ? value : 'all');
                setPage(1);
              }}
              aria-label={t('admin.hospitals.filter.statusLabel')}
              containerClassName="sm:w-44"
            />
          </>
        ) : undefined
      }
    >
      <AsyncSection
        isLoading={list.isLoading}
        isError={!allowed || list.isError}
        error={allowed ? list.error : FORBIDDEN}
        onRetry={allowed ? () => void list.refetch() : undefined}
      >
        <div className="flex flex-col gap-3">
          <div className="rounded-surface border border-border bg-surface p-2 sm:p-3">
            <DataTable
              bare
              zebra={false}
              density="admin"
              stickyHeader={false}
              headerVoice="overline"
              columns={columns}
              rows={list.data?.items ?? []}
              getRowId={(provider) => provider.id}
              caption={t('admin.section.insurance')}
              emptyState={
                <GridEmpty>
                  {t(filtering ? 'admin.insurance.empty.filtered' : 'admin.insurance.empty.none')}
                </GridEmpty>
              }
            />
          </div>
          <Pagination
            page={list.data?.page ?? page}
            pageSize={INSURANCE_PAGE_SIZE}
            totalItems={list.data?.totalItems ?? 0}
            onPageChange={setPage}
            disabled={list.isPlaceholderData}
          />
        </div>
      </AsyncSection>

      <ProviderFormDialog
        open={form !== null}
        provider={editing}
        submitting={save.isPending}
        error={save.error}
        onClose={() => setForm(null)}
        onSubmit={(body) => {
          if (inFlight.current) return;
          inFlight.current = true;
          save.mutate({ id: editing?.id ?? null, body });
        }}
      />

      <ConfirmationDialog
        open={switching !== null}
        onClose={() => setSwitching(null)}
        onConfirm={() => {
          if (switching === null || inFlight.current) return;
          inFlight.current = true;
          setActive.mutate({ id: switching.id, active: !switching.active });
        }}
        title={t(
          deactivating ? 'admin.insurance.deactivateTitle' : 'admin.insurance.activateTitle',
          { name: switching?.name ?? '' },
        )}
        description={t(
          deactivating ? 'admin.insurance.deactivateBody' : 'admin.insurance.activateBody',
        )}
        confirmLabel={t(
          deactivating ? 'admin.insurance.action.deactivate' : 'admin.insurance.action.activate',
        )}
        cancelLabel={t('admin.hospitals.action.cancel')}
        tone={deactivating ? 'destructive' : 'primary'}
        loading={setActive.isPending}
      >
        <ProviderFailure error={setActive.error} />
      </ConfirmationDialog>
    </SectionShell>
  );
}
