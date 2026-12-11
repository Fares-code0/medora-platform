import { useEffect, useState } from 'react';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';

import { useAuth, useToast } from '@/app/providers';
import { StatusBadge } from '@/components/patterns';
import { Button, Pagination, SearchInput, Select } from '@/components/ui';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatDateTime, useT, type MessageKey } from '@/i18n';

import { AsyncSection, GridEmpty } from '../components/primitives';

import { HospitalReasonDialog } from './HospitalReasonDialog';
import {
  ADMIN_ROSTER_STATUSES,
  HOSPITAL_SEARCH_MAX,
  HOSPITALS_PAGE_SIZE,
  hospitalsKeys,
  hospitalsService as service,
  type AdminRosterStatus,
  type Hospital,
  type HospitalAdmin,
} from './hospitals';

/**
 * A hospital's administrators (#121, #200): who holds Hospital Admin scope
 * here, and the platform's two actions on it — assign and revoke — each with
 * a stated reason.
 *
 * `GET /hospitals/:id/admins` and both writes are `roles.manage` on the
 * platform tier; the caller renders this panel only for an account holding
 * that capability, and the server refuses anyone else. Candidates come from
 * `GET /admin/users` filtered to active administrator accounts, so the id
 * sent is the `usr_…` handle the server resolves. The server still decides:
 * an account that already administers a hospital, or holds Platform Admin
 * scope, is refused with a 409 that is shown in place.
 *
 * Revoking ends that administrator's sessions on the server. The roster is
 * re-read after each confirmed change; nothing is changed optimistically.
 */

const ROSTER_STATUS_KEY: Readonly<Record<AdminRosterStatus, MessageKey>> = {
  active: 'admin.hospitals.admins.filter.active',
  revoked: 'admin.hospitals.admins.filter.revoked',
  all: 'admin.hospitals.admins.filter.all',
};

function isRosterStatus(value: string): value is AdminRosterStatus {
  return (ADMIN_ROSTER_STATUSES as readonly string[]).includes(value);
}

export function HospitalAdminsPanel({ hospital }: { hospital: Hospital }) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AdminRosterStatus>('active');
  const [page, setPage] = useState(1);
  const [assigning, setAssigning] = useState(false);
  const [revoking, setRevoking] = useState<HospitalAdmin | null>(null);

  const roster = useQuery({
    queryKey: hospitalsKeys.adminRoster(hospital.id, status, page),
    queryFn: () => service.listAdmins(hospital.id, { page, status }),
    placeholderData: keepPreviousData,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: hospitalsKeys.admins(hospital.id) });

  const assign = useMutation({
    mutationFn: (input: { userId: string; reason: string }) =>
      service.assignAdmin(hospital.id, input.userId, input.reason),
    // The roster is re-read before the dialog closes, so the write stays
    // pending (and its button busy) until the list shows the change.
    onSuccess: async () => {
      await refresh();
      setAssigning(false);
      toast({ variant: 'success', title: t('admin.hospitals.admins.toast.assigned') });
    },
    // Not awaited: the refusal shows at once; the roster catches up.
    onError: () => void refresh(),
  });

  const revoke = useMutation({
    mutationFn: (input: { userId: string; reason: string }) =>
      service.revokeAdmin(hospital.id, input.userId, input.reason),
    // Re-read first: until the roster no longer lists the admin as active,
    // their Revoke button must not be pressable a second time.
    onSuccess: async () => {
      await refresh();
      setRevoking(null);
      toast({ variant: 'success', title: t('admin.hospitals.admins.toast.revoked') });
    },
    // Not awaited: the refusal shows at once; the roster catches up.
    onError: () => void refresh(),
  });

  // A revocation can empty the last page (21 → 20 admins on page 2), and the
  // pager hides itself at one page: step back to the last page that exists.
  const totalItems = roster.data?.totalItems;
  useEffect(() => {
    if (totalItems === undefined) return;
    const last = Math.max(1, Math.ceil(totalItems / HOSPITALS_PAGE_SIZE));
    if (page > last) setPage(last);
  }, [totalItems, page]);

  const rows = roster.data?.items ?? [];
  /** The API assigns to an ACTIVE hospital only (`requireActiveHospital`); elsewhere it answers 404. */
  const assignable = hospital.status === 'ACTIVE';

  return (
    <section className="flex flex-col gap-3" aria-labelledby="hospital-admins-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="hospital-admins-heading" className="text-body font-semibold text-text-primary">
          {t('admin.hospitals.admins.title')}
        </h3>
        {assignable ? (
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={UserPlus}
            onClick={() => {
              assign.reset();
              setAssigning(true);
            }}
          >
            {t('admin.hospitals.admins.assign')}
          </Button>
        ) : null}
      </div>
      <p className="text-caption text-text-secondary">
        {t(assignable ? 'admin.hospitals.admins.help' : 'admin.hospitals.admins.notActive')}
      </p>
      <Select
        options={ADMIN_ROSTER_STATUSES.map((value) => ({
          value,
          label: t(ROSTER_STATUS_KEY[value]),
        }))}
        value={status}
        onChange={(value) => {
          setStatus(isRosterStatus(value) ? value : 'active');
          setPage(1);
        }}
        aria-label={t('admin.hospitals.admins.filter.label')}
      />
      <AsyncSection
        isLoading={roster.isLoading}
        isError={roster.isError}
        error={roster.error}
        onRetry={() => void roster.refetch()}
      >
        {rows.length === 0 ? (
          <GridEmpty>
            {t(status === 'active' ? 'admin.hospitals.admins.emptyActive' : 'admin.hospitals.admins.empty')}
          </GridEmpty>
        ) : (
          <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
            {rows.map((admin) => (
              <li
                key={`${admin.userId}-${admin.startedAt}`}
                className="flex flex-wrap items-center justify-between gap-2 p-3"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium text-text-primary">{admin.displayName}</div>
                  <div className="text-caption text-text-secondary">
                    {admin.revokedAt === null
                      ? t('admin.hospitals.admins.since', { date: formatDateTime(admin.startedAt) })
                      : t('admin.hospitals.admins.revokedOn', {
                          date: formatDateTime(admin.revokedAt),
                        })}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge
                    status={admin.active ? 'active' : 'archived'}
                    label={t(
                      admin.active
                        ? 'admin.hospitals.admins.state.active'
                        : 'admin.hospitals.admins.state.revoked',
                    )}
                  />
                  {admin.active ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        revoke.reset();
                        setRevoking(admin);
                      }}
                      aria-label={t('admin.hospitals.admins.revokeNamed', { name: admin.displayName })}
                    >
                      {t('admin.hospitals.admins.revoke')}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {(roster.data?.totalItems ?? 0) > HOSPITALS_PAGE_SIZE ? (
          <Pagination
            page={roster.data?.page ?? page}
            pageSize={HOSPITALS_PAGE_SIZE}
            totalItems={roster.data?.totalItems ?? 0}
            onPageChange={setPage}
            disabled={roster.isPlaceholderData}
          />
        ) : null}
      </AsyncSection>

      <AssignAdminDialog
        open={assigning}
        hospital={hospital}
        submitting={assign.isPending}
        error={assign.error}
        onClose={() => setAssigning(false)}
        onConfirm={(userId, reason) => assign.mutate({ userId, reason })}
      />

      <HospitalReasonDialog
        open={revoking !== null}
        destructive
        title={t('admin.hospitals.admins.revokeTitle')}
        description={t('admin.hospitals.admins.revokeBody', {
          name: revoking?.displayName ?? '',
          hospital: hospital.name,
        })}
        confirmLabel={t('admin.hospitals.admins.revoke')}
        submitting={revoke.isPending}
        error={revoke.error}
        onClose={() => setRevoking(null)}
        onConfirm={(reason) => {
          if (revoking !== null) revoke.mutate({ userId: revoking.userId, reason });
        }}
      />
    </section>
  );
}

function AssignAdminDialog({
  open,
  hospital,
  submitting,
  error,
  onClose,
  onConfirm,
}: {
  open: boolean;
  hospital: Hospital;
  submitting: boolean;
  error: unknown;
  onClose: () => void;
  onConfirm: (userId: string, reason: string) => void;
}) {
  const t = useT();
  const { user } = useAuth();
  const [search, setSearch] = useState('');
  const [userId, setUserId] = useState<string | null>(null);
  const q = useDebouncedValue(search.trim());

  // Every opening starts clean, including the one after a successful assignment.
  useEffect(() => {
    if (open) {
      setSearch('');
      setUserId(null);
    }
  }, [open]);

  const accounts = useQuery({
    queryKey: hospitalsKeys.adminAccounts(q),
    queryFn: () => service.adminAccounts(q),
    enabled: open,
    placeholderData: keepPreviousData,
  });
  // The signed-in account is never a candidate: the API refuses a change to your own scope.
  const self = user?.email.toLowerCase();
  const options = (accounts.data ?? [])
    .filter((account) => account.email.toLowerCase() !== self)
    .map((account) => ({
    value: account.id,
    label: `${account.name} · ${account.email}`,
  }));
  const selected = options.some((option) => option.value === userId) ? userId : null;

  return (
    <HospitalReasonDialog
      open={open}
      title={t('admin.hospitals.admins.assignTitle')}
      description={t('admin.hospitals.admins.assignBody', { hospital: hospital.name })}
      confirmLabel={t('admin.hospitals.admins.assign')}
      ready={selected !== null}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onConfirm={(reason) => {
        if (selected !== null) onConfirm(selected, reason);
      }}
    >
      <SearchInput
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        // The search sits inside the reason form, and is its one text field:
        // Enter would submit it and assign the account still selected from
        // the previous search. Enter here only searches (the list follows
        // the typing), never assigns.
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault();
        }}
        onClear={() => setSearch('')}
        maxLength={HOSPITAL_SEARCH_MAX}
        placeholder={t('admin.hospitals.admins.searchPlaceholder')}
        aria-label={t('admin.hospitals.admins.searchLabel')}
      />
      <AsyncSection
        isLoading={accounts.isLoading}
        isError={accounts.isError}
        error={accounts.error}
        onRetry={() => void accounts.refetch()}
      >
        {options.length === 0 ? (
          <GridEmpty>{t('admin.hospitals.admins.noAccounts')}</GridEmpty>
        ) : (
          <Select
            name="userId"
            label={t('admin.hospitals.admins.account')}
            placeholder={t('admin.hospitals.admins.accountPlaceholder')}
            options={options}
            value={selected}
            onChange={setUserId}
          />
        )}
      </AsyncSection>
    </HospitalReasonDialog>
  );
}
