import { useEffect, useMemo, useRef, useState } from 'react';

import { Plus } from 'lucide-react';

import { useCan, useToast } from '@/app/providers';
import { Alert, EmptyState } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections } from '@/components/layout';
import {
  Badge,
  Button,
  ConfirmationDialog,
  DataTable,
  Pagination,
  Select,
  type DataTableColumn,
} from '@/components/ui';
import { formatDate, useT, type TranslateFn } from '@/i18n';
import { isApiError } from '@/types/api';

import { useCoverageList, useCoverageMutations, useInsurers } from '../api/insurance-queries';
import { useScopedHospital } from '../api/queries';
import { CoverageFailure, CoverageFormDialog } from '../components/CoverageFormDialog';
import { RefusalAlert } from '../components/RefusalAlert';
import { StatusBadge } from '../components/StatusBadge';
import { isRetryable } from '../model/errors';
import {
  COVERAGE_PAGE_SIZE,
  type Coverage,
  type CoverageQuery,
  outcomeUnknown,
  type InsurerOption,
} from '../model/insurance';

const ALL = 'all';

/**
 * The insurance this hospital accepts (#120, WEB-14, OD-14).
 *
 * Patient booking refuses an insured patient unless the hospital has active
 * coverage for that insurer today. The hospital is the session's; the page is
 * keyed by it, so no filter, page or open dialog outlives a change of
 * hospital. Filters and paging are the server's.
 */
export function InsuranceCoveragePage() {
  const hospital = useScopedHospital();
  return <CoverageBoard key={hospital?.id ?? ''} />;
}

function CoverageBoard() {
  const t = useT();
  const can = useCan();
  const { toast } = useToast();
  const canManage = can('settings.manageSystem');

  const [status, setStatus] = useState(ALL);
  const [providerId, setProviderId] = useState(ALL);
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ readonly coverage: Coverage | null } | null>(null);
  const [removing, setRemoving] = useState<Coverage | null>(null);
  /** An attempt to remove the row in the dialog may have been applied. */
  const mayBeRemoved = useRef(false);
  /**
   * One write per opening of a dialog, freed by a failure. `isPending` turns
   * on only at the next render, too late to stop a quick second press.
   */
  const inFlight = useRef(false);

  const query = useMemo<CoverageQuery>(
    () => ({
      page,
      ...(status === ALL ? {} : { active: status === 'active' }),
      ...(providerId === ALL ? {} : { providerId }),
    }),
    [page, status, providerId],
  );
  const list = useCoverageList(query);
  const insurers = useInsurers();
  const { add, update, remove } = useCoverageMutations();

  // A page emptied by a removal steps back rather than showing nothing.
  const totalPages = list.data?.totalPages;
  useEffect(() => {
    if (totalPages !== undefined && page > Math.max(1, totalPages)) {
      setPage(Math.max(1, totalPages));
    }
  }, [page, totalPages]);

  const byId = useMemo(
    () => new Map((insurers.data ?? []).map((insurer) => [insurer.id, insurer])),
    [insurers.data],
  );
  const insurerText = (row: Coverage): string => {
    const known = byId.get(row.providerId);
    if (known !== undefined) return known.name;
    if (insurers.data !== undefined) return t('hospitalAdmin.insurance.insurer.unknown');
    return t(
      insurers.isError
        ? 'hospitalAdmin.insurance.insurer.unavailable'
        : 'hospitalAdmin.insurance.insurer.loading',
    );
  };

  const removed = () => {
    setRemoving(null);
    toast({ variant: 'success', title: t('hospitalAdmin.insurance.removed') });
  };

  const openForm = (coverage: Coverage | null) => {
    add.reset();
    update.reset();
    inFlight.current = false;
    setForm({ coverage });
  };
  const send = (write: () => void) => {
    if (inFlight.current) return;
    inFlight.current = true;
    write();
  };
  const onError = () => {
    inFlight.current = false;
  };
  const saved = (title: string) => {
    setForm(null);
    toast({ variant: 'success', title });
  };

  const columns: readonly DataTableColumn<Coverage>[] = [
    {
      id: 'plan',
      header: t('hospitalAdmin.insurance.field.plan'),
      rowHeader: true,
      cell: (row) => (
        <div className="min-w-0">
          <div className="font-medium text-text-primary">{row.planName}</div>
          <span className="block font-mono text-caption text-text-secondary">
            <bdi>{row.planCode}</bdi>
          </span>
        </div>
      ),
    },
    {
      id: 'insurer',
      header: t('hospitalAdmin.insurance.field.insurer'),
      cell: (row) => <InsurerCell text={insurerText(row)} insurer={byId.get(row.providerId)} />,
    },
    {
      id: 'dates',
      header: t('hospitalAdmin.insurance.field.dates'),
      cell: (row) => coverageDates(row, t),
    },
    {
      id: 'status',
      header: t('hospitalAdmin.field.status'),
      cell: (row) => <StatusBadge status={row.active ? 'ACTIVE' : 'INACTIVE'} />,
    },
    ...(canManage
      ? [
          {
            id: 'actions',
            header: t('hospitalAdmin.insurance.field.actions'),
            cell: (row: Coverage) => (
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('hospitalAdmin.insurance.editNamed', { plan: row.planName })}
                  onClick={() => openForm(row)}
                >
                  {t('hospitalAdmin.action.edit')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t('hospitalAdmin.insurance.removeNamed', { plan: row.planName })}
                  onClick={() => {
                    remove.reset();
                    inFlight.current = false;
                    mayBeRemoved.current = false;
                    setRemoving(row);
                  }}
                >
                  {t('hospitalAdmin.insurance.remove')}
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const filtered = status !== ALL || providerId !== ALL;
  const editing = form?.coverage ?? null;

  return (
    <PageContainer width="xl">
      <PageSections>
        <ContentHeader
          title={t('hospitalAdmin.insurance.title')}
          caption={t('hospitalAdmin.insurance.caption')}
          showCaption
          actions={
            canManage ? (
              <Button
                leadingIcon={Plus}
                // Nothing can be added without the insurer list; its failure is explained below.
                disabled={insurers.data === undefined}
                onClick={() => openForm(null)}
              >
                {t('hospitalAdmin.insurance.add')}
              </Button>
            ) : null
          }
        />

        {insurers.isError && insurers.data === undefined ? (
          <Alert
            variant="warning"
            title={t('hospitalAdmin.insurance.insurersError')}
            actions={
              isRetryable(insurers.error) ? (
                <Button size="sm" variant="secondary" onClick={() => void insurers.refetch()}>
                  {t('hospitalAdmin.insurance.retryInsurers')}
                </Button>
              ) : undefined
            }
          >
            {t('hospitalAdmin.insurance.insurersErrorBody')}
          </Alert>
        ) : null}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <Select
            label={t('hospitalAdmin.insurance.field.insurer')}
            value={providerId}
            onChange={(value) => {
              setProviderId(value);
              setPage(1);
            }}
            options={[
              { value: ALL, label: t('hospitalAdmin.insurance.filter.allInsurers') },
              ...(insurers.data ?? []).map((insurer) => ({
                value: insurer.id,
                label: insurer.active
                  ? insurer.name
                  : t('hospitalAdmin.insurance.filter.inactiveInsurer', { name: insurer.name }),
              })),
            ]}
            disabled={insurers.data === undefined}
            containerClassName="sm:w-72"
          />
          <Select
            label={t('hospitalAdmin.field.status')}
            value={status}
            onChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
            options={[
              { value: ALL, label: t('hospitalAdmin.status.all') },
              { value: 'active', label: t('hospitalAdmin.status.active') },
              { value: 'inactive', label: t('hospitalAdmin.status.inactive') },
            ]}
            containerClassName="sm:w-48"
          />
        </div>

        {list.isError && !isRetryable(list.error) ? (
          <RefusalAlert titleKey="hospitalAdmin.list.error" error={list.error} />
        ) : (
          <DataTable
            columns={columns}
            rows={list.data?.items ?? []}
            getRowId={(row) => row.id}
            caption={t('hospitalAdmin.insurance.title')}
            loading={list.isPending && list.fetchStatus !== 'idle'}
            error={
              list.isError
                ? { title: t('hospitalAdmin.list.error'), onRetry: () => void list.refetch(), error: list.error }
                : undefined
            }
            emptyState={
              filtered ? (
                <EmptyState title={t('hospitalAdmin.insurance.noMatch')} headingLevel="h3" />
              ) : (
                <EmptyState
                  title={t('hospitalAdmin.insurance.emptyTitle')}
                  description={t('hospitalAdmin.insurance.emptyBody')}
                  headingLevel="h3"
                />
              )
            }
          />
        )}

        {list.data === undefined || list.data.totalItems <= COVERAGE_PAGE_SIZE ? null : (
          <Pagination
            page={page}
            pageSize={COVERAGE_PAGE_SIZE}
            totalItems={list.data.totalItems}
            onPageChange={setPage}
            disabled={list.isFetching}
          />
        )}
      </PageSections>

      <CoverageFormDialog
        open={form !== null}
        coverage={editing}
        insurers={insurers.data ?? []}
        insurerName={editing === null ? '' : insurerText(editing)}
        submitting={add.isPending || update.isPending}
        error={editing === null ? add.error : update.error}
        onClose={() => setForm(null)}
        onAdd={(input) =>
          send(() =>
            add.mutate(input, {
              onSuccess: () => saved(t('hospitalAdmin.insurance.added')),
              onError,
            }),
          )
        }
        onUpdate={(changes) => {
          if (editing === null) return;
          send(() =>
            update.mutate(
              { id: editing.id, changes },
              { onSuccess: () => saved(t('hospitalAdmin.saved')), onError },
            ),
          );
        }}
      />

      <ConfirmationDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing === null) return;
          send(() =>
            remove.mutate(removing.id, {
              onSuccess: removed,
              onError: (error) => {
                onError();
                // Gone after an attempt whose answer was lost: that one removed it.
                if (mayBeRemoved.current && isApiError(error) && error.kind === 'not_found') {
                  removed();
                }
                mayBeRemoved.current ||= outcomeUnknown(error);
              },
            }),
          );
        }}
        title={t('hospitalAdmin.insurance.removeTitle', { plan: removing?.planName ?? '' })}
        description={t('hospitalAdmin.insurance.removeBody', {
          insurer: removing === null ? '' : insurerText(removing),
        })}
        confirmLabel={t('hospitalAdmin.insurance.remove')}
        cancelLabel={t('hospitalAdmin.action.cancel')}
        tone="destructive"
        loading={remove.isPending}
      >
        {remove.error === null ? null : (
          <CoverageFailure titleKey="hospitalAdmin.insurance.notRemoved" error={remove.error} />
        )}
      </ConfirmationDialog>
    </PageContainer>
  );
}

function InsurerCell({ text, insurer }: { text: string; insurer: InsurerOption | undefined }) {
  const t = useT();
  if (insurer === undefined) return <span className="text-text-secondary">{text}</span>;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span>{text}</span>
      {insurer.active ? null : (
        <Badge variant="warning">{t('hospitalAdmin.insurance.insurer.inactive')}</Badge>
      )}
    </div>
  );
}

/** Calendar dates: read at local midnight, so they format as the same day in any zone. */
function coverageDates(row: Coverage, t: TranslateFn): string {
  const day = (value: string) => formatDate(`${value}T00:00:00`);
  if (row.startsOn !== null && row.endsOn !== null) {
    return t('hospitalAdmin.insurance.dates.between', {
      start: day(row.startsOn),
      end: day(row.endsOn),
    });
  }
  if (row.startsOn !== null) {
    return t('hospitalAdmin.insurance.dates.from', { start: day(row.startsOn) });
  }
  if (row.endsOn !== null) return t('hospitalAdmin.insurance.dates.until', { end: day(row.endsOn) });
  return t('hospitalAdmin.insurance.dates.open');
}
