import { useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2, Users } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Grid } from '@/components/layout';
import { CARD_GRID_CLASS } from '@/components/patterns';
import {
  Avatar,
  Badge,
  Button,
  ConfirmationDialog,
  Drawer,
  Input,
  SearchInput,
  Select,
  Textarea,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useT } from '@/i18n';

import { AsyncSection, Overline } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { adminRefusal } from '../refusal';
import { httpStaffService, staffKeys } from '../staff/staff';

import {
  DEPARTMENT_LIMITS,
  departmentKeys,
  httpDepartmentsService as service,
  type DepartmentChanges,
  type LiveDepartment,
  type LiveDepartmentStatus,
} from './departments';

/**
 * Departments, live: `GET/POST/PATCH/DELETE /administration/departments`.
 *
 * The list is the whole collection, so search and the status filter are
 * honest client-side. `staffCount` is the server's. A delete the server
 * refuses because the department still has staff (409) is reported in the
 * server's own words and the card stays.
 */

interface FormState {
  name: string;
  description: string;
  status: LiveDepartmentStatus;
  headStaffId: string;
}

const EMPTY_FORM: FormState = { name: '', description: '', status: 'active', headStaffId: '' };

type Filter = 'all' | LiveDepartmentStatus;

export function LiveDepartmentsSection() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const query = useQuery({ queryKey: departmentKeys.list, queryFn: () => service.list() });
  // Only the head's name and the picker need staff; a failure there must not
  // hide the departments themselves.
  const staff = useQuery({ queryKey: staffKeys.all, queryFn: () => httpStaffService.listAll() });

  const refresh = () => queryClient.invalidateQueries({ queryKey: departmentKeys.list });

  const create = useMutation({
    mutationFn: (draft: Parameters<typeof service.create>[0]) => service.create(draft),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: DepartmentChanges }) =>
      service.update(id, changes),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: refresh,
  });

  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<'name' | 'description', string>>>({});
  const [editing, setEditing] = useState<LiveDepartment | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LiveDepartment | null>(null);
  const drawer = useDisclosure(false);

  const headName = useMemo(() => {
    const map = new Map<string, string>();
    for (const member of staff.data ?? []) map.set(member.id, member.name);
    return (id: string | null) =>
      id === null
        ? t('admin.departments.head.unassigned')
        : (map.get(id) ?? t('admin.departments.head.unknown'));
  }, [staff.data, t]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    drawer.open();
  };

  const openEdit = (item: LiveDepartment) => {
    setEditing(item);
    setForm({
      name: item.name,
      description: item.description,
      status: item.status,
      headStaffId: item.headStaffId ?? '',
    });
    setErrors({});
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.departments.toast.saveFailed' | 'admin.departments.toast.removeFailed') =>
    (error: unknown) => {
      toast({ variant: 'error', title: t(titleKey), description: adminRefusal(error) });
      // A failure does not prove nothing was stored: show the server's list.
      void query.refetch();
    };

  const submit = () => {
    const name = form.name.trim();
    const description = form.description.trim();
    const found: typeof errors = {};
    if (name.length === 0) found.name = t('admin.departments.error.nameRequired');
    else if (name.length > DEPARTMENT_LIMITS.name) {
      found.name = t('admin.departments.error.nameTooLong');
    }
    if (description.length > DEPARTMENT_LIMITS.description) {
      found.description = t('admin.departments.error.descriptionTooLong');
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    const headStaffId = form.headStaffId === '' ? null : form.headStaffId;
    // The drawer closes on success only: a refused write keeps what was typed.
    if (editing !== null) {
      const changes: DepartmentChanges = {
        ...(name === editing.name ? {} : { name }),
        ...(description === editing.description ? {} : { description }),
        ...(form.status === editing.status ? {} : { status: form.status }),
        ...(headStaffId === editing.headStaffId ? {} : { headStaffId }),
      };
      if (Object.keys(changes).length === 0) {
        drawer.close();
        return;
      }
      update.mutate(
        { id: editing.id, changes },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.departments.toast.updated') });
            drawer.close();
          },
          onError: failed('admin.departments.toast.saveFailed'),
        },
      );
      return;
    }
    create.mutate(
      { name, description, status: form.status, headStaffId },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: t('admin.departments.toast.added') });
          drawer.close();
        },
        onError: failed('admin.departments.toast.saveFailed'),
      },
    );
  };

  const confirmDelete = () => {
    const department = pendingDelete;
    if (department === null) return;
    remove.mutate(department.id, {
      onSuccess: () => {
        setPendingDelete(null);
        toast({ variant: 'success', title: t('admin.departments.toast.removed') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.departments.toast.removeFailed')(error);
      },
    });
  };

  const q = search.trim().toLowerCase();
  const visible = (query.data ?? []).filter((item) => {
    if (filter !== 'all' && item.status !== filter) return false;
    return q === '' || `${item.name} ${item.description}`.toLowerCase().includes(q);
  });
  const saving = create.isPending || update.isPending;

  return (
    <SectionShell
      slug="departments"
      actions={
        <Button leadingIcon={Plus} onClick={openCreate}>
          {t('admin.departments.new')}
        </Button>
      }
      toolbar={
        <>
          <ToolbarGrow>
            <SearchInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
              placeholder={t('admin.departments.search.placeholder')}
              aria-label={t('admin.departments.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.departments.filter.all') },
              { value: 'active', label: t('admin.departments.status.active') },
              { value: 'inactive', label: t('admin.departments.status.inactive') },
            ]}
            value={filter}
            onChange={(value) => setFilter(value as Filter)}
            aria-label={t('admin.departments.filter.label')}
            containerClassName="sm:w-48"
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
        {visible.length === 0 ? (
          <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
            {t(
              (query.data ?? []).length === 0
                ? 'admin.departments.empty.none'
                : 'admin.departments.empty.filtered',
            )}
          </p>
        ) : (
          <div className={`${CARD_GRID_CLASS} gap-4`}>
            {visible.map((department) => (
              <article
                key={department.id}
                className="flex flex-col gap-4 rounded-surface border border-border bg-surface p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <h2 className="text-body font-semibold text-text-primary">{department.name}</h2>
                  <Badge variant={department.status === 'active' ? 'success' : 'neutral'} dot>
                    {t(
                      department.status === 'active'
                        ? 'admin.departments.status.active'
                        : 'admin.departments.status.inactive',
                    )}
                  </Badge>
                </div>
                {department.description === '' ? null : (
                  <p className="text-body-sm text-text-secondary">{department.description}</p>
                )}
                <div className="mt-auto flex flex-wrap items-center justify-between gap-y-2 border-t border-border pt-4">
                  <div className="flex items-center gap-2">
                    <Avatar name={headName(department.headStaffId)} size="xs" decorative />
                    <div className="flex flex-col">
                      <Overline>{t('admin.departments.head.label')}</Overline>
                      <span className="text-caption font-medium text-text-primary">
                        {headName(department.headStaffId)}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-text-secondary">
                    <Users aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
                    <span className="text-body-sm font-semibold text-text-primary tabular-nums">
                      {department.staffCount}
                    </span>
                    <span className="text-caption">{t('admin.departments.staffUnit')}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Pencil}
                      aria-label={t('admin.departments.edit.aria', { name: department.name })}
                      onClick={() => openEdit(department)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Trash2}
                      aria-label={t('admin.departments.remove.aria', { name: department.name })}
                      onClick={() => setPendingDelete(department)}
                    />
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!saving) drawer.close();
        }}
        title={t(editing === null ? 'admin.departments.drawer.new' : 'admin.departments.drawer.edit')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={saving}>
              {t('admin.departments.cancel')}
            </Button>
            <Button onClick={submit} disabled={saving}>
              {t(editing === null ? 'admin.departments.add' : 'admin.departments.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label={t('admin.departments.field.name')}
            value={form.name}
            onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
            maxLength={DEPARTMENT_LIMITS.name}
            required
            error={errors.name}
          />
          <Textarea
            label={t('admin.departments.field.description')}
            rows={3}
            value={form.description}
            onChange={(event) => setForm((f) => ({ ...f, description: event.target.value }))}
            maxLength={DEPARTMENT_LIMITS.description}
            error={errors.description}
          />
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Select
              label={t('admin.departments.field.head')}
              options={[
                { value: '', label: t('admin.departments.head.unassigned') },
                ...(staff.data ?? []).map((member) => ({
                  value: member.id,
                  label: member.name,
                })),
              ]}
              value={form.headStaffId}
              onChange={(value) => setForm((f) => ({ ...f, headStaffId: value }))}
            />
            <Select
              label={t('admin.departments.field.status')}
              options={[
                { value: 'active', label: t('admin.departments.status.active') },
                { value: 'inactive', label: t('admin.departments.status.inactive') },
              ]}
              value={form.status}
              onChange={(value) =>
                setForm((f) => ({ ...f, status: value as LiveDepartmentStatus }))
              }
            />
          </Grid>
          <p className="text-caption text-text-secondary">{t('admin.departments.field.countHint')}</p>
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.departments.delete.title', { name: pendingDelete?.name ?? '' })}
        description={t('admin.departments.delete.description')}
        confirmLabel={t('admin.departments.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
