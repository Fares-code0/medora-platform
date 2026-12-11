import { useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Pencil, Plus, Trash2 } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Grid } from '@/components/layout';
import {
  Badge,
  Button,
  ConfirmationDialog,
  DataTable,
  type DataTableColumn,
  Drawer,
  Input,
  SearchInput,
  Select,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useT } from '@/i18n';

import { RESOURCE_STATUS_VARIANT } from '../administration.meta';
import { AsyncSection, GridEmpty } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { PlatformHospitalFilter } from '../hospitals/PlatformHospitalFilter';
import { adminRefusal } from '../refusal';
import type { OperationalScope } from '../rooms/rooms';

import {
  RESOURCE_LIMITS,
  RESOURCE_STATUS_KEY,
  RESOURCE_STATUSES,
  httpResourcesService as service,
  isCount,
  resourceKeys,
  type LiveResource,
  type NewResource,
  type ResourceChanges,
} from './resources';

/**
 * Resources, live: `GET/POST/PATCH/DELETE /administration/resources`.
 *
 * Resources are hospital-owned (D-02; backend #260), with the same two scopes
 * as rooms (`../rooms/LiveRoomsSection.tsx`): `hospital` manages its own
 * hospital's stock; `platform` reads every hospital's, narrowed by a hospital
 * filter, and offers no write, because every Platform Admin write answers 403.
 *
 * The list is the whole collection, so search and the category and status
 * filters are honest client-side. Stock status is the server's: it derives it
 * from quantity and reorder level and the API accepts no status, so the
 * screen never sends one. The row buttons nudge the quantity by one through
 * `PATCH`, and show the answer the server computed.
 */

interface FormState {
  name: string;
  category: string;
  location: string;
  quantity: string;
  reorderLevel: string;
}

const EMPTY_FORM: FormState = {
  name: '',
  category: '',
  location: '',
  quantity: '0',
  reorderLevel: '0',
};

type FieldErrors = Partial<
  Record<'name' | 'category' | 'location' | 'quantity' | 'reorderLevel', string>
>;

export function LiveResourcesSection({ scope = 'platform' }: { scope?: OperationalScope }) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = scope === 'hospital';
  const [hospitalId, setHospitalId] = useState<string | null>(null);

  const query = useQuery({
    queryKey: resourceKeys.filtered(hospitalId),
    queryFn: () => service.list(hospitalId === null ? {} : { hospitalId }),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: resourceKeys.list });

  const create = useMutation({
    mutationFn: (draft: NewResource) => service.create(draft),
    onSuccess: refresh,
  });
  const update = useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: ResourceChanges }) =>
      service.update(id, changes),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: refresh,
  });

  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState('all');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState<LiveResource | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LiveResource | null>(null);
  const drawer = useDisclosure(false);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    drawer.open();
  };

  const openEdit = (item: LiveResource) => {
    setEditing(item);
    setForm({
      name: item.name,
      category: item.category,
      location: item.location,
      quantity: String(item.quantity),
      reorderLevel: String(item.reorderLevel),
    });
    setErrors({});
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.resources.toast.saveFailed' | 'admin.resources.toast.removeFailed') =>
    (error: unknown) => {
      toast({ variant: 'error', title: t(titleKey), description: adminRefusal(error) });
      // A failure does not prove nothing was stored: show the server's list.
      void query.refetch();
    };

  const adjust = (resource: LiveResource, delta: 1 | -1) => {
    const quantity = resource.quantity + delta;
    if (!isCount(quantity)) return;
    update.mutate(
      { id: resource.id, changes: { quantity } },
      { onError: failed('admin.resources.toast.saveFailed') },
    );
  };

  const submit = () => {
    const name = form.name.trim();
    const categoryValue = form.category.trim();
    const location = form.location.trim();
    const quantity = Number(form.quantity);
    const reorderLevel = Number(form.reorderLevel);
    const found: FieldErrors = {};
    if (name.length === 0) found.name = t('admin.resources.error.nameRequired');
    else if (name.length > RESOURCE_LIMITS.name)
      found.name = t('admin.resources.error.nameTooLong');
    if (categoryValue.length === 0) found.category = t('admin.resources.error.categoryRequired');
    else if (categoryValue.length > RESOURCE_LIMITS.category) {
      found.category = t('admin.resources.error.categoryTooLong');
    }
    if (location.length === 0) found.location = t('admin.resources.error.locationRequired');
    else if (location.length > RESOURCE_LIMITS.location) {
      found.location = t('admin.resources.error.locationTooLong');
    }
    if (form.quantity.trim() === '' || !isCount(quantity)) {
      found.quantity = t('admin.resources.error.countInvalid');
    }
    if (form.reorderLevel.trim() === '' || !isCount(reorderLevel)) {
      found.reorderLevel = t('admin.resources.error.countInvalid');
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was typed.
    if (editing !== null) {
      const changes: ResourceChanges = {
        ...(name === editing.name ? {} : { name }),
        ...(categoryValue === editing.category ? {} : { category: categoryValue }),
        ...(location === editing.location ? {} : { location }),
        ...(quantity === editing.quantity ? {} : { quantity }),
        ...(reorderLevel === editing.reorderLevel ? {} : { reorderLevel }),
      };
      if (Object.keys(changes).length === 0) {
        drawer.close();
        return;
      }
      update.mutate(
        { id: editing.id, changes },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.resources.toast.updated') });
            drawer.close();
          },
          onError: failed('admin.resources.toast.saveFailed'),
        },
      );
      return;
    }
    create.mutate(
      { name, category: categoryValue, location, quantity, reorderLevel },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: t('admin.resources.toast.added') });
          drawer.close();
        },
        onError: failed('admin.resources.toast.saveFailed'),
      },
    );
  };

  const confirmDelete = () => {
    const resource = pendingDelete;
    if (resource === null) return;
    remove.mutate(resource.id, {
      onSuccess: () => {
        setPendingDelete(null);
        toast({ variant: 'success', title: t('admin.resources.toast.removed') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.resources.toast.removeFailed')(error);
      },
    });
  };

  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const resource of query.data ?? []) set.add(resource.category);
    return [
      { value: 'all', label: t('admin.resources.filter.categoryAll') },
      ...[...set].sort().map((value) => ({ value, label: value })),
    ];
  }, [query.data, t]);

  const q = search.trim().toLowerCase();
  const visible = (query.data ?? []).filter((resource) => {
    if (category !== 'all' && resource.category !== category) return false;
    if (status !== 'all' && resource.status !== status) return false;
    return q === '' || `${resource.name} ${resource.location}`.toLowerCase().includes(q);
  });
  const saving = create.isPending || update.isPending;

  const actionsColumn: DataTableColumn<LiveResource> = {
    id: 'actions',
    header: t('admin.resources.column.actions'),
    align: 'right',
    cell: (resource) => (
      <div className="flex items-center justify-end gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={Minus}
          aria-label={t('admin.resources.decrease.aria', { name: resource.name })}
          disabled={resource.quantity <= 0 || update.isPending}
          onClick={() => adjust(resource, -1)}
        />
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={Plus}
          aria-label={t('admin.resources.increase.aria', { name: resource.name })}
          disabled={update.isPending}
          onClick={() => adjust(resource, 1)}
        />
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={Pencil}
          aria-label={t('admin.resources.edit.aria', { name: resource.name })}
          onClick={() => openEdit(resource)}
        />
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={Trash2}
          aria-label={t('admin.resources.remove.aria', { name: resource.name })}
          onClick={() => setPendingDelete(resource)}
        />
      </div>
    ),
  };

  const columns: readonly DataTableColumn<LiveResource>[] = [
    {
      id: 'name',
      header: t('admin.resources.column.resource'),
      cell: (resource) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-text-primary">{resource.name}</div>
          <div className="truncate text-caption text-text-secondary">{resource.category}</div>
        </div>
      ),
    },
    {
      id: 'location',
      header: t('admin.resources.column.location'),
      hideBelowMd: true,
      cell: (resource) => resource.location,
    },
    {
      id: 'quantity',
      header: t('admin.resources.column.quantity'),
      align: 'right',
      cell: (resource) => (
        <span className="tabular-nums text-text-primary">{resource.quantity}</span>
      ),
    },
    {
      id: 'reorder',
      header: t('admin.resources.column.reorder'),
      align: 'right',
      hideBelowMd: true,
      cell: (resource) => (
        <span className="tabular-nums text-text-secondary">{resource.reorderLevel}</span>
      ),
    },
    {
      id: 'status',
      header: t('admin.resources.column.status'),
      cell: (resource) => (
        <Badge variant={RESOURCE_STATUS_VARIANT[resource.status]} dot>
          {t(RESOURCE_STATUS_KEY[resource.status])}
        </Badge>
      ),
    },
  ];
  const shownColumns = canWrite ? [...columns, actionsColumn] : columns;

  return (
    <SectionShell
      slug="resources"
      actions={
        canWrite ? (
          <Button leadingIcon={Plus} onClick={openCreate}>
            {t('admin.resources.new')}
          </Button>
        ) : undefined
      }
      toolbar={
        <>
          {canWrite ? null : <PlatformHospitalFilter value={hospitalId} onChange={setHospitalId} />}
          <ToolbarGrow>
            <SearchInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
              placeholder={t('admin.resources.search.placeholder')}
              aria-label={t('admin.resources.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={categoryOptions}
            value={category}
            onChange={setCategory}
            aria-label={t('admin.resources.filter.categoryLabel')}
            containerClassName="sm:w-48"
          />
          <Select
            options={[
              { value: 'all', label: t('admin.resources.filter.statusAll') },
              ...RESOURCE_STATUSES.map((value) => ({
                value,
                label: t(RESOURCE_STATUS_KEY[value]),
              })),
            ]}
            value={status}
            onChange={setStatus}
            aria-label={t('admin.resources.filter.statusLabel')}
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
        {canWrite ? null : (
          <p className="mb-3 text-caption text-text-secondary">
            {t('admin.resources.platformReadOnly')}
          </p>
        )}
        <div className="rounded-surface border border-border bg-surface p-2 sm:p-3">
          <DataTable
            bare
            zebra={false}
            density="admin"
            stickyHeader={false}
            headerVoice="overline"
            columns={shownColumns}
            rows={visible}
            getRowId={(resource) => resource.id}
            caption={t('admin.resources.caption')}
            emptyState={
              <GridEmpty>
                {t(
                  (query.data ?? []).length === 0
                    ? 'admin.resources.empty.none'
                    : 'admin.resources.empty.filtered',
                )}
              </GridEmpty>
            }
          />
        </div>
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!saving) drawer.close();
        }}
        title={t(editing === null ? 'admin.resources.drawer.new' : 'admin.resources.drawer.edit')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={saving}>
              {t('admin.resources.cancel')}
            </Button>
            <Button onClick={submit} disabled={saving}>
              {t(editing === null ? 'admin.resources.add' : 'admin.resources.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label={t('admin.resources.field.name')}
            value={form.name}
            onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
            maxLength={RESOURCE_LIMITS.name}
            required
            error={errors.name}
          />
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Input
              label={t('admin.resources.field.category')}
              value={form.category}
              onChange={(event) => setForm((f) => ({ ...f, category: event.target.value }))}
              maxLength={RESOURCE_LIMITS.category}
              required
              error={errors.category}
            />
            <Input
              label={t('admin.resources.field.location')}
              value={form.location}
              onChange={(event) => setForm((f) => ({ ...f, location: event.target.value }))}
              maxLength={RESOURCE_LIMITS.location}
              required
              error={errors.location}
            />
          </Grid>
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Input
              label={t('admin.resources.field.quantity')}
              type="number"
              min={0}
              value={form.quantity}
              onChange={(event) => setForm((f) => ({ ...f, quantity: event.target.value }))}
              error={errors.quantity}
            />
            <Input
              label={t('admin.resources.field.reorder')}
              type="number"
              min={0}
              helperText={t('admin.resources.field.reorderHint')}
              value={form.reorderLevel}
              onChange={(event) => setForm((f) => ({ ...f, reorderLevel: event.target.value }))}
              error={errors.reorderLevel}
            />
          </Grid>
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.resources.delete.title', { name: pendingDelete?.name ?? '' })}
        description={t('admin.resources.delete.description')}
        confirmLabel={t('admin.resources.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
