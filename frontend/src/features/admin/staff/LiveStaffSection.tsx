import { useMemo, useState } from 'react';

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, Mail, Pencil, Phone, Plus, Trash2 } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Grid } from '@/components/layout';
import { StatusBadge } from '@/components/patterns';
import {
  Avatar,
  Button,
  ConfirmationDialog,
  DataTable,
  type DataTableColumn,
  Drawer,
  Input,
  Pagination,
  SearchInput,
  Select,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useT } from '@/i18n';
import { cn } from '@/utils/cn';

import { PRESENCE_KIND } from '../administration.meta';
import { AsyncSection, GridEmpty, Overline } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { departmentKeys, httpDepartmentsService } from '../departments/departments';
import { adminRefusal } from '../refusal';

import {
  PRESENCE_KEY,
  PRESENCE_STATUSES,
  STAFF_LIMITS,
  STAFF_PAGE_SIZE,
  STAFF_ROLE_KEY,
  STAFF_ROLES,
  httpStaffService as service,
  staffKeys,
  type LivePresence,
  type LiveStaff,
  type LiveStaffRole,
  type NewStaff,
  type StaffChanges,
} from './staff';

/**
 * Staff, live: `GET /administration/staff` (paged) and its `POST`, `PATCH`
 * and `DELETE`.
 *
 * Paging is the server's. The route offers no search or filter parameter, so
 * the search box and the role, department and status filters act on the page
 * in view, and the screen says so. A row opens a read-only detail panel built
 * from the list row: the API has no `GET /administration/staff/:id`.
 * Permissions are shown and never written here.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface FormState {
  name: string;
  title: string;
  role: LiveStaffRole;
  departmentId: string;
  status: LivePresence;
  phone: string;
  email: string;
  workingHours: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  title: '',
  role: 'nurse',
  departmentId: '',
  status: 'off-duty',
  phone: '',
  email: '',
  workingHours: '',
};

type FieldErrors = Partial<
  Record<'name' | 'title' | 'departmentId' | 'phone' | 'email' | 'workingHours', string>
>;

export function LiveStaffSection() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: staffKeys.page(page),
    queryFn: () => service.list(page, STAFF_PAGE_SIZE),
    placeholderData: keepPreviousData,
  });
  const departments = useQuery({
    queryKey: departmentKeys.list,
    queryFn: () => httpDepartmentsService.list(),
  });

  const refresh = async () => {
    // A staff write moves the roster, the pickers built from it and each
    // department's server-computed head count.
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: staffKeys.root }),
      queryClient.invalidateQueries({ queryKey: departmentKeys.list }),
    ]);
  };

  const create = useMutation({
    mutationFn: (draft: NewStaff) => service.create(draft),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: StaffChanges }) =>
      service.update(id, changes),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: refresh,
  });

  const [search, setSearch] = useState('');
  const [role, setRole] = useState('all');
  const [status, setStatus] = useState('all');
  const [department, setDepartment] = useState('all');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState<LiveStaff | null>(null);
  const [selected, setSelected] = useState<LiveStaff | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LiveStaff | null>(null);
  const drawer = useDisclosure(false);

  const items = query.data?.items ?? [];

  const departmentOptions = useMemo(
    () => (departments.data ?? []).map((item) => ({ value: item.id, label: item.name })),
    [departments.data],
  );

  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM, departmentId: departments.data?.[0]?.id ?? '' });
    setErrors({});
    drawer.open();
  };

  const openEdit = (member: LiveStaff) => {
    setSelected(null);
    setEditing(member);
    setForm({
      name: member.name,
      title: member.title,
      role: member.role,
      departmentId: member.departmentId,
      status: member.status,
      phone: member.phone,
      email: member.email,
      workingHours: member.workingHours,
    });
    setErrors({});
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.staff.toast.saveFailed' | 'admin.staff.toast.removeFailed') =>
    (error: unknown) => {
      toast({ variant: 'error', title: t(titleKey), description: adminRefusal(error) });
      // A failure does not prove nothing was stored: show the server's list.
      void query.refetch();
    };

  const setPresence = (member: LiveStaff, next: LivePresence) => {
    update.mutate(
      { id: member.id, changes: { status: next } },
      {
        onSuccess: () =>
          toast({
            variant: 'success',
            title: t('admin.staff.toast.presenceSet', {
              name: member.name,
              status: t(PRESENCE_KEY[next]),
            }),
          }),
        onError: failed('admin.staff.toast.saveFailed'),
      },
    );
  };

  const submit = () => {
    const name = form.name.trim();
    const title = form.title.trim();
    const phone = form.phone.trim();
    const email = form.email.trim().toLowerCase();
    const workingHours = form.workingHours.trim();
    const found: FieldErrors = {};
    if (name.length === 0) found.name = t('admin.staff.error.nameRequired');
    else if (name.length > STAFF_LIMITS.name) found.name = t('admin.staff.error.nameTooLong');
    if (title.length === 0) found.title = t('admin.staff.error.titleRequired');
    else if (title.length > STAFF_LIMITS.title) found.title = t('admin.staff.error.titleTooLong');
    if (!EMAIL_RE.test(email) || email.length > STAFF_LIMITS.email) {
      found.email = t('admin.staff.error.emailInvalid');
    }
    if (phone.length === 0) found.phone = t('admin.staff.error.phoneRequired');
    else if (phone.length > STAFF_LIMITS.phone) found.phone = t('admin.staff.error.phoneTooLong');
    if (workingHours.length === 0) found.workingHours = t('admin.staff.error.hoursRequired');
    else if (workingHours.length > STAFF_LIMITS.workingHours) {
      found.workingHours = t('admin.staff.error.hoursTooLong');
    }
    if (form.departmentId === '') found.departmentId = t('admin.staff.error.departmentRequired');
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was typed.
    if (editing !== null) {
      const changes: StaffChanges = {
        ...(name === editing.name ? {} : { name }),
        ...(title === editing.title ? {} : { title }),
        ...(form.role === editing.role ? {} : { role: form.role }),
        ...(form.departmentId === editing.departmentId ? {} : { departmentId: form.departmentId }),
        ...(form.status === editing.status ? {} : { status: form.status }),
        ...(phone === editing.phone ? {} : { phone }),
        ...(email === editing.email ? {} : { email }),
        ...(workingHours === editing.workingHours ? {} : { workingHours }),
      };
      if (Object.keys(changes).length === 0) {
        drawer.close();
        return;
      }
      update.mutate(
        { id: editing.id, changes },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.staff.toast.updated') });
            drawer.close();
          },
          onError: failed('admin.staff.toast.saveFailed'),
        },
      );
      return;
    }
    create.mutate(
      {
        name,
        title,
        role: form.role,
        departmentId: form.departmentId,
        status: form.status,
        phone,
        email,
        workingHours,
      },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: t('admin.staff.toast.added') });
          drawer.close();
        },
        onError: failed('admin.staff.toast.saveFailed'),
      },
    );
  };

  const confirmDelete = () => {
    const member = pendingDelete;
    if (member === null) return;
    remove.mutate(member.id, {
      onSuccess: () => {
        setPendingDelete(null);
        setSelected(null);
        // Removing the last row of a later page would leave an empty page.
        if (page > 1 && items.length === 1) setPage(page - 1);
        toast({ variant: 'success', title: t('admin.staff.toast.removed') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.staff.toast.removeFailed')(error);
      },
    });
  };

  const q = search.trim().toLowerCase();
  const rows = items.filter((member) => {
    if (role !== 'all' && member.role !== role) return false;
    if (status !== 'all' && member.status !== status) return false;
    if (department !== 'all' && member.departmentId !== department) return false;
    return q === '' || `${member.name} ${member.email} ${member.title}`.toLowerCase().includes(q);
  });
  const saving = create.isPending || update.isPending;
  const filtering = q !== '' || role !== 'all' || status !== 'all' || department !== 'all';

  const columns: readonly DataTableColumn<LiveStaff>[] = [
    {
      id: 'name',
      header: t('admin.staff.column.member'),
      cell: (member) => (
        <div className="flex items-center gap-3">
          <Avatar
            name={member.name}
            size="sm"
            roleRing={member.role === 'doctor' ? 'doctor' : 'staff'}
            decorative
          />
          <div className="min-w-0">
            <div className="truncate font-medium text-text-primary">{member.name}</div>
            <div className="truncate text-caption text-text-secondary">{member.title}</div>
          </div>
        </div>
      ),
    },
    {
      id: 'role',
      header: t('admin.staff.column.role'),
      cell: (member) => t(STAFF_ROLE_KEY[member.role]),
    },
    {
      id: 'department',
      header: t('admin.staff.column.department'),
      hideBelowMd: true,
      cell: (member) => member.department,
    },
    {
      id: 'status',
      header: t('admin.staff.column.status'),
      cell: (member) => (
        <StatusBadge status={PRESENCE_KIND[member.status]} label={t(PRESENCE_KEY[member.status])} />
      ),
    },
    {
      id: 'contact',
      header: t('admin.staff.column.phone'),
      hideBelowMd: true,
      cell: (member) => (
        <span className="tabular-nums text-text-secondary" dir="ltr">
          {member.phone}
        </span>
      ),
    },
    {
      id: 'actions',
      header: t('admin.staff.column.actions'),
      align: 'right',
      cell: (member) => (
        // The row opens the detail panel, so every control here stops its
        // click before the row sees it.
        <div
          className="flex items-center justify-end gap-1"
          onClick={(event) => event.stopPropagation()}
        >
          <Select
            options={PRESENCE_STATUSES.map((value) => ({
              value,
              label: t(PRESENCE_KEY[value]),
            }))}
            value={member.status}
            onChange={(next) => setPresence(member, next as LivePresence)}
            aria-label={t('admin.staff.presence.set.aria', { name: member.name })}
            containerClassName="w-32"
          />
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={Pencil}
            aria-label={t('admin.staff.edit.aria', { name: member.name })}
            onClick={() => openEdit(member)}
          />
          <Button
            variant="ghost"
            size="sm"
            leadingIcon={Trash2}
            aria-label={t('admin.staff.remove.aria', { name: member.name })}
            onClick={() => setPendingDelete(member)}
          />
        </div>
      ),
    },
  ];

  return (
    <SectionShell
      slug="staff"
      actions={
        <Button leadingIcon={Plus} onClick={openCreate}>
          {t('admin.staff.new')}
        </Button>
      }
      toolbar={
        <>
          <ToolbarGrow>
            <SearchInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
              placeholder={t('admin.staff.search.placeholder')}
              aria-label={t('admin.staff.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.staff.filter.roleAll') },
              ...STAFF_ROLES.map((value) => ({ value, label: t(STAFF_ROLE_KEY[value]) })),
            ]}
            value={role}
            onChange={setRole}
            aria-label={t('admin.staff.filter.roleLabel')}
            containerClassName="sm:w-44"
          />
          <Select
            options={[
              { value: 'all', label: t('admin.staff.filter.departmentAll') },
              ...departmentOptions,
            ]}
            value={department}
            onChange={setDepartment}
            aria-label={t('admin.staff.filter.departmentLabel')}
            containerClassName="sm:w-48"
          />
          <Select
            options={[
              { value: 'all', label: t('admin.staff.filter.statusAll') },
              ...PRESENCE_STATUSES.map((value) => ({ value, label: t(PRESENCE_KEY[value]) })),
            ]}
            value={status}
            onChange={setStatus}
            aria-label={t('admin.staff.filter.statusLabel')}
            containerClassName="sm:w-40"
          />
        </>
      }
    >
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        <div className="flex flex-col gap-3">
          <p className="text-caption text-text-secondary">{t('admin.staff.filter.pageNote')}</p>
          <div className="rounded-surface border border-border bg-surface p-2 sm:p-3">
            <DataTable
              bare
              zebra={false}
              density="admin"
              stickyHeader={false}
              headerVoice="overline"
              columns={columns}
              rows={rows}
              getRowId={(member) => member.id}
              onRowClick={setSelected}
              caption={t('admin.staff.caption')}
              emptyState={
                <GridEmpty>
                  {t(
                    filtering || (query.data?.totalItems ?? 0) > 0
                      ? 'admin.staff.empty.filtered'
                      : 'admin.staff.empty.none',
                  )}
                </GridEmpty>
              }
            />
          </div>
          <Pagination
            page={query.data?.page ?? page}
            pageSize={STAFF_PAGE_SIZE}
            totalItems={query.data?.totalItems ?? 0}
            onPageChange={setPage}
            disabled={query.isPlaceholderData}
          />
        </div>
      </AsyncSection>

      <Drawer
        open={selected !== null}
        onClose={() => setSelected(null)}
        title={selected?.name ?? t('admin.staff.detail.title')}
        size="md"
      >
        {selected === null ? null : <StaffDetails member={selected} />}
      </Drawer>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!saving) drawer.close();
        }}
        title={t(editing === null ? 'admin.staff.drawer.new' : 'admin.staff.drawer.edit')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={saving}>
              {t('admin.staff.cancel')}
            </Button>
            <Button onClick={submit} disabled={saving}>
              {t(editing === null ? 'admin.staff.add' : 'admin.staff.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Input
              label={t('admin.staff.field.name')}
              value={form.name}
              onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
              maxLength={STAFF_LIMITS.name}
              required
              error={errors.name}
            />
            <Input
              label={t('admin.staff.field.title')}
              value={form.title}
              onChange={(event) => setForm((f) => ({ ...f, title: event.target.value }))}
              maxLength={STAFF_LIMITS.title}
              required
              error={errors.title}
            />
          </Grid>
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Select
              label={t('admin.staff.field.role')}
              options={STAFF_ROLES.map((value) => ({ value, label: t(STAFF_ROLE_KEY[value]) }))}
              value={form.role}
              onChange={(value) => setForm((f) => ({ ...f, role: value as LiveStaffRole }))}
            />
            <Select
              label={t('admin.staff.field.department')}
              options={departmentOptions}
              value={form.departmentId}
              onChange={(value) => setForm((f) => ({ ...f, departmentId: value }))}
              error={errors.departmentId}
            />
          </Grid>
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Input
              label={t('admin.staff.field.email')}
              type="email"
              value={form.email}
              onChange={(event) => setForm((f) => ({ ...f, email: event.target.value }))}
              maxLength={STAFF_LIMITS.email}
              required
              error={errors.email}
            />
            <Input
              label={t('admin.staff.field.phone')}
              value={form.phone}
              onChange={(event) => setForm((f) => ({ ...f, phone: event.target.value }))}
              maxLength={STAFF_LIMITS.phone}
              required
              error={errors.phone}
            />
          </Grid>
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Select
              label={t('admin.staff.field.presence')}
              options={PRESENCE_STATUSES.map((value) => ({
                value,
                label: t(PRESENCE_KEY[value]),
              }))}
              value={form.status}
              onChange={(value) => setForm((f) => ({ ...f, status: value as LivePresence }))}
            />
            <Input
              label={t('admin.staff.field.hours')}
              value={form.workingHours}
              onChange={(event) => setForm((f) => ({ ...f, workingHours: event.target.value }))}
              maxLength={STAFF_LIMITS.workingHours}
              required
              error={errors.workingHours}
            />
          </Grid>
          <p className="text-caption text-text-secondary">{t('admin.staff.field.permissionsHint')}</p>
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.staff.delete.title', { name: pendingDelete?.name ?? '' })}
        description={t('admin.staff.delete.description')}
        confirmLabel={t('admin.staff.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}

function StaffDetails({ member }: { member: LiveStaff }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <Avatar
          name={member.name}
          size="lg"
          roleRing={member.role === 'doctor' ? 'doctor' : 'staff'}
          decorative
        />
        <div className="min-w-0">
          <div className="text-h5 font-semibold text-text-primary">{member.name}</div>
          <div className="text-body-sm text-text-secondary">{member.title}</div>
          <div className="mt-1.5">
            <StatusBadge
              status={PRESENCE_KIND[member.status]}
              label={t(PRESENCE_KEY[member.status])}
            />
          </div>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-4">
        <DetailField label={t('admin.staff.column.role')} value={t(STAFF_ROLE_KEY[member.role])} />
        <DetailField label={t('admin.staff.column.department')} value={member.department} />
        <DetailField label={t('admin.staff.field.hours')} value={member.workingHours} />
        <DetailField
          label={t('admin.staff.column.status')}
          value={t(PRESENCE_KEY[member.status])}
        />
      </dl>

      <div className="flex flex-col gap-2">
        <Overline>{t('admin.staff.detail.contact')}</Overline>
        <a
          href={`tel:${member.phone}`}
          className="flex items-center gap-2 text-body-sm text-text-secondary hover:text-primary"
        >
          <Phone aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
          <span className="tabular-nums" dir="ltr">
            {member.phone}
          </span>
        </a>
        <a
          href={`mailto:${member.email}`}
          className="flex items-center gap-2 text-body-sm text-text-secondary hover:text-primary"
        >
          <Mail aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
          <span className="truncate">{member.email}</span>
        </a>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-1.5">
          <Lock aria-hidden="true" className="h-3.5 w-3.5 text-text-secondary" strokeWidth={1.75} />
          <Overline>{t('admin.staff.detail.permissions')}</Overline>
        </div>
        {member.permissions.length === 0 ? (
          <p className="text-body-sm text-text-secondary">{t('admin.staff.detail.noPermissions')}</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {member.permissions.map((permission) => (
              <span
                key={permission}
                className={cn(
                  'inline-flex items-center rounded-surface bg-surface-sunken px-2 py-1',
                  'text-caption font-medium text-text-secondary',
                )}
              >
                {permission}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function DetailField({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <Overline>{label}</Overline>
      <span className="text-body-sm text-text-primary">{value}</span>
    </div>
  );
}
