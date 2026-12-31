import { useState, type ReactNode } from 'react';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, RefreshCcw, ShieldCheck } from 'lucide-react';

import { createEntryKeys } from '@/api/entry-keys';
import { useCan, useToast } from '@/app/providers';
import { StatusBadge, type StatusKind } from '@/components/patterns';
import {
  Button,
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
import { HospitalCoveragePanel } from '../insurance/HospitalCoveragePanel';

import { HospitalAdminsPanel } from './HospitalAdminsPanel';
import { HospitalFormDialog } from './HospitalFormDialog';
import { HospitalReasonDialog } from './HospitalReasonDialog';
import {
  HOSPITAL_SEARCH_MAX,
  HOSPITAL_STATUSES,
  HOSPITALS_PAGE_SIZE,
  hospitalsKeys,
  hospitalsService as service,
  type Hospital,
  type HospitalChanges,
  type HospitalListQuery,
  type HospitalStatus,
} from './hospitals';
import { PlatformAdminsPanel } from './PlatformAdminsPanel';

/**
 * Hospitals (#121): the platform's hospital inventory and its governance.
 *
 * Reads: `GET /hospitals` (server search, status filter and paging, so a
 * filter covers every hospital, not just the page in view) and
 * `GET /hospitals/:hospitalId` for the detail panel.
 *
 * Writes, each offered only to an account holding the capability its route
 * requires, and only in the live build:
 * - `settings.manageSystem`: add a hospital, edit its profile, change its
 *   status with a reason;
 * - `roles.manage`: the hospital's administrator roster, assign and revoke
 *   (`HospitalAdminsPanel`).
 *
 * `roles.manage` also opens the read-only list of Platform Admins
 * (`PlatformAdminsPanel`, #288).
 *
 * This section is mounted on the platform tier only (`RequireAdminScope
 * tier="platform"`). Hiding a control is not the boundary: every write is
 * `@PlatformScope()` on the server, which refuses anyone else.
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
  const can = useCan();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canManage = service.writable && can('settings.manageSystem');
  const canManageAdmins = service.writable && can('roles.manage');
  const [creating, setCreating] = useState(false);
  const [showingAdmins, setShowingAdmins] = useState(false);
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

  // Pressing Create again after a lost answer must not add a second hospital.
  const [entryKeys] = useState(createEntryKeys);
  const closeCreate = () => {
    entryKeys.forget();
    setCreating(false);
  };
  const create = useMutation({
    mutationFn: (body: HospitalChanges) => service.create(body, entryKeys.keyFor(body)),
    onSuccess: async (hospital) => {
      closeCreate();
      toast({ variant: 'success', title: t('admin.hospitals.toast.created') });
      await queryClient.invalidateQueries({ queryKey: hospitalsKeys.root });
      setSelectedId(hospital.id);
    },
    // A failed create may still have been applied (see `writeOutcomeUnknown`):
    // re-read, so the list shows the truth before anyone tries again. Not
    // awaited: the refusal shows at once, not after the re-read settles.
    onError: () => void queryClient.invalidateQueries({ queryKey: hospitalsKeys.root }),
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
      actions={
        canManage || canManageAdmins ? (
          <>
            {canManageAdmins ? (
              <Button
                variant="secondary"
                leadingIcon={ShieldCheck}
                onClick={() => setShowingAdmins(true)}
              >
                {t('admin.platformAdmins.title')}
              </Button>
            ) : null}
            {canManage ? (
              <Button
                leadingIcon={Plus}
                onClick={() => {
                  create.reset();
                  setCreating(true);
                }}
              >
                {t('admin.hospitals.action.add')}
              </Button>
            ) : null}
          </>
        ) : undefined
      }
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
          {canManage ? null : (
            <p className="text-caption text-text-secondary">{t('admin.hospitals.readOnly')}</p>
          )}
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
        {selectedId === null ? null : (
          <HospitalDetail
            // Keyed by hospital: an edit or status dialog opened for one
            // hospital must never survive a switch to another (after a
            // create opens the new one) and save to it.
            key={selectedId}
            hospitalId={selectedId}
            canManage={canManage}
            canManageAdmins={canManageAdmins}
          />
        )}
      </Drawer>

      <Drawer
        open={showingAdmins}
        onClose={() => setShowingAdmins(false)}
        title={t('admin.platformAdmins.title')}
        size="md"
      >
        {showingAdmins ? <PlatformAdminsPanel /> : null}
      </Drawer>

      <HospitalFormDialog
        open={creating}
        hospital={null}
        submitting={create.isPending}
        error={create.error}
        onClose={closeCreate}
        onSubmit={(body) => create.mutate(body)}
      />
    </SectionShell>
  );
}

function HospitalDetail({
  hospitalId,
  canManage,
  canManageAdmins,
}: {
  hospitalId: string;
  canManage: boolean;
  canManageAdmins: boolean;
}) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  /** The hospital as it was when Edit was pressed: a background refetch never resets the form. */
  const [editing, setEditing] = useState<Hospital | null>(null);
  const [changingStatus, setChangingStatus] = useState(false);
  const [nextStatus, setNextStatus] = useState<HospitalStatus | null>(null);
  const detail = useQuery({
    queryKey: hospitalsKeys.detail(hospitalId),
    queryFn: () => service.get(hospitalId),
  });
  const none = t('admin.hospitals.detail.none');

  /** The server's answer replaces the cached hospital; the list is re-read. */
  const saved = async (hospital: Hospital, title: MessageKey) => {
    queryClient.setQueryData(hospitalsKeys.detail(hospitalId), hospital);
    toast({ variant: 'success', title: t(title) });
    await queryClient.invalidateQueries({ queryKey: [...hospitalsKeys.root, 'list'] });
  };

  /**
   * A failed write may still have been applied: re-read this hospital and the
   * lists. Not awaited, so the refusal shows at once rather than after the
   * re-read settles (up to the client's 30-second timeout).
   */
  const reread = () => {
    void queryClient.invalidateQueries({ queryKey: hospitalsKeys.detail(hospitalId) });
    void queryClient.invalidateQueries({ queryKey: [...hospitalsKeys.root, 'list'] });
  };

  const update = useMutation({
    mutationFn: (changes: HospitalChanges) => service.update(hospitalId, changes),
    onSuccess: async (hospital) => {
      setEditing(null);
      await saved(hospital, 'admin.hospitals.toast.updated');
    },
    onError: reread,
  });

  const statusChange = useMutation({
    mutationFn: (input: { status: HospitalStatus; reason: string }) =>
      service.changeStatus(hospitalId, input.status, input.reason),
    onSuccess: async (hospital) => {
      setChangingStatus(false);
      await saved(hospital, 'admin.hospitals.toast.statusChanged');
    },
    onError: reread,
  });

  const current = detail.data;
  /** The current status is never offered: the API answers it with a 409. */
  const statusOptions = HOSPITAL_STATUSES.filter((value) => value !== current?.status).map(
    (value) => ({ value, label: t(STATUS_KEY[value]) }),
  );

  return (
    <AsyncSection
      isLoading={detail.isLoading}
      // Only a hospital never read is an error state. A failed background
      // re-read keeps what was shown, so an open dialog (and the reason typed
      // into it) is not torn down mid-write.
      isError={detail.isError && detail.data === undefined}
      error={detail.error}
      onRetry={() => void detail.refetch()}
    >
      {detail.data ? (
        <div className="flex flex-col gap-6" data-testid="hospital-detail">
          {detail.isError ? (
            // Kept on screen after a failed re-read: say it may be out of date.
            <p role="status" className="text-caption text-text-secondary">
              {t('admin.hospitals.detail.stale')}
            </p>
          ) : null}
          <div className="min-w-0">
            <div className="text-h5 font-semibold text-text-primary">{detail.data.name}</div>
            <div className="mt-1.5">
              <HospitalStatusBadge status={detail.data.status} />
            </div>
          </div>
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={Pencil}
                onClick={() => {
                  update.reset();
                  setEditing(detail.data ?? null);
                }}
              >
                {t('admin.hospitals.action.edit')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={RefreshCcw}
                onClick={() => {
                  statusChange.reset();
                  setNextStatus(null);
                  setChangingStatus(true);
                }}
              >
                {t('admin.hospitals.action.changeStatus')}
              </Button>
            </div>
          ) : null}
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
          {canManageAdmins ? <HospitalAdminsPanel hospital={detail.data} /> : null}
          {/* `settings.manageSystem`, the capability the coverage read requires. */}
          {canManage ? <HospitalCoveragePanel hospitalId={hospitalId} /> : null}
        </div>
      ) : null}

      {current === undefined ? null : (
        <>
          <HospitalFormDialog
            open={editing !== null}
            hospital={editing}
            submitting={update.isPending}
            error={update.error}
            onClose={() => setEditing(null)}
            onSubmit={(changes) => update.mutate(changes)}
          />
          <HospitalReasonDialog
            open={changingStatus}
            destructive={nextStatus !== null && nextStatus !== 'ACTIVE'}
            title={t('admin.hospitals.status.dialogTitle')}
            description={t('admin.hospitals.status.dialogBody', { hospital: current.name })}
            confirmLabel={t('admin.hospitals.action.changeStatus')}
            ready={nextStatus !== null}
            submitting={statusChange.isPending}
            error={statusChange.error}
            onClose={() => setChangingStatus(false)}
            onConfirm={(reason) => {
              if (nextStatus !== null) statusChange.mutate({ status: nextStatus, reason });
            }}
          >
            <Select
              name="status"
              label={t('admin.hospitals.status.newLabel')}
              placeholder={t('admin.hospitals.status.newPlaceholder')}
              options={statusOptions}
              value={nextStatus}
              onChange={(value) => setNextStatus(isStatusFilter(value) ? value : null)}
            />
          </HospitalReasonDialog>
        </>
      )}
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
