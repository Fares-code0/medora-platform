import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Copy, Eye, FileText, Pencil, Plus, Trash2 } from 'lucide-react';

import { useToast } from '@/app/providers';
import { CARD_GRID_CLASS } from '@/components/patterns';
import {
  Badge,
  Button,
  ConfirmationDialog,
  Drawer,
  Input,
  Select,
  Textarea,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useT, type MessageKey } from '@/i18n';
import { cn } from '@/utils/cn';

import { AsyncSection } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { StaleWriteAlert, type SavedValue } from '../components/StaleWriteAlert';
import { editRefusal, rebase, StaleWriteError, writeOrReread } from '../stale-write';

import {
  TEMPLATE_DESCRIPTION_MAX,
  TEMPLATE_KINDS,
  TEMPLATE_NAME_MAX,
  httpTemplatesService as service,
  templateKeys,
  type LiveTemplate,
  type LiveTemplateKind,
  type NewTemplate,
  type TemplateChanges,
} from './templates';

/**
 * Document templates, live — `GET/POST/PATCH/DELETE /administration/document-templates`.
 *
 * The demo screen's view, duplicate and archive/restore, plus create, edit and
 * delete, which the API supports. The server carries no template body, so the
 * demo's layout preview placeholder is not shown. Every write is the server's
 * to accept: a refusal (403, 409, 422) is reported in its own words and the
 * drawer keeps what was typed. An edit of a template that has changed since it
 * was opened is refused (#534): the drawer then shows the latest version with
 * what was typed on top.
 */

const KIND_KEY: Record<LiveTemplateKind, MessageKey> = {
  prescription: 'admin.templates.kind.prescription',
  certificate: 'admin.templates.kind.certificate',
  referral: 'admin.templates.kind.referral',
  'lab-request': 'admin.templates.kind.labRequest',
  'radiology-request': 'admin.templates.kind.radiologyRequest',
  discharge: 'admin.templates.kind.discharge',
};

type Filter = 'active' | 'archived' | 'all';

const FILTERS: readonly { value: Filter; labelKey: MessageKey }[] = [
  { value: 'active', labelKey: 'admin.templates.filter.active' },
  { value: 'archived', labelKey: 'admin.templates.filter.archived' },
  { value: 'all', labelKey: 'admin.templates.filter.all' },
];

interface FormState {
  name: string;
  kind: LiveTemplateKind;
  description: string;
}

const EMPTY_FORM: FormState = { name: '', kind: 'prescription', description: '' };

const formOf = ({ name, kind, description }: LiveTemplate): FormState => ({
  name,
  kind,
  description: description ?? '',
});

const FIELD_KEY: Record<keyof FormState, MessageKey> = {
  name: 'admin.templates.field.name',
  kind: 'admin.templates.field.kind',
  description: 'admin.templates.field.description',
};

const COPY_SUFFIX = ' (copy)';

export function LiveTemplatesSection() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: templateKeys.list,
    queryFn: () => service.list(),
  });

  const sorted = (rows: readonly LiveTemplate[]) =>
    rows.slice().sort((a, b) => a.name.localeCompare(b.name));

  const store = (next: LiveTemplate, replace: boolean) => {
    const stored = queryClient.setQueryData<readonly LiveTemplate[]>(templateKeys.list, (rows) => {
      if (rows === undefined) return undefined;
      return sorted(
        replace ? rows.map((row) => (row.id === next.id ? next : row)) : [...rows, next],
      );
    });
    // The list never loaded: read it, rather than show this row as all of it.
    if (stored === undefined) void queryClient.invalidateQueries({ queryKey: templateKeys.list });
  };

  const create = useMutation({
    mutationFn: (draft: NewTemplate) => service.create(draft),
    onSuccess: (row) => store(row, false),
  });
  const update = useMutation({
    mutationFn: ({ item, changes }: { item: LiveTemplate; changes: TemplateChanges }) =>
      writeOrReread(
        item.id,
        () => service.update(item.id, changes, item.updatedAt),
        () => query.refetch(),
      ),
    onSuccess: (row) => store(row, true),
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: (_void, id) =>
      queryClient.setQueryData<readonly LiveTemplate[]>(templateKeys.list, (current) =>
        (current ?? []).filter((row) => row.id !== id),
      ),
  });

  const [filter, setFilter] = useState<Filter>('active');
  const [editing, setEditing] = useState<LiveTemplate | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<'name' | 'description', string>>>({});
  /** Set when a save was refused because the template had changed since it was opened. */
  const [stale, setStale] = useState<readonly SavedValue[] | null>(null);
  const [viewing, setViewing] = useState<LiveTemplate | null>(null);
  const [deleting, setDeleting] = useState<LiveTemplate | null>(null);
  const drawer = useDisclosure(false);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setStale(null);
    drawer.open();
  };

  const openEdit = (item: LiveTemplate) => {
    setEditing(item);
    setForm(formOf(item));
    setErrors({});
    setStale(null);
    drawer.open();
  };

  const failed = (error: unknown, titleKey: MessageKey = 'admin.templates.toast.saveFailed') => {
    toast({ variant: 'error', title: t(titleKey), description: editRefusal(error) });
    // A failure does not prove nothing was stored: show the server's list,
    // not a guess, so a second attempt is not a blind duplicate. A stale edit
    // has read it already.
    if (!(error instanceof StaleWriteError)) void query.refetch();
  };

  const updated = () => {
    toast({ variant: 'success', title: t('admin.templates.toast.updated') });
    drawer.close();
  };

  /** A stale edit: false when the server already holds what was typed. */
  const showLatest = (opened: LiveTemplate, latest: LiveTemplate): boolean => {
    const saved = formOf(latest);
    const { both, saved: nothingLeft } = rebase(form, formOf(opened), saved);
    if (nothingLeft) return false;
    setEditing(latest);
    setForm((typed) => rebase(typed, formOf(opened), saved).form);
    setStale(
      both.map((field) => ({
        label: t(FIELD_KEY[field]),
        value: field === 'kind' ? t(KIND_KEY[saved.kind]) : saved[field],
      })),
    );
    return true;
  };

  const submit = () => {
    const name = form.name.trim();
    const description = form.description.trim();
    const found: typeof errors = {};
    if (name.length === 0) found.name = t('admin.templates.error.nameRequired');
    else if (name.length > TEMPLATE_NAME_MAX) found.name = t('admin.templates.error.nameTooLong');
    if (description.length > TEMPLATE_DESCRIPTION_MAX) {
      found.description = t('admin.templates.error.descriptionTooLong');
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was typed.
    if (editing !== null) {
      // Only what this administrator changed.
      const changes: TemplateChanges = {
        ...(name === editing.name ? {} : { name }),
        ...(form.kind === editing.kind ? {} : { kind: form.kind }),
        // The server cannot store null here; an empty string clears it.
        ...(description === (editing.description ?? '') ? {} : { description }),
      };
      if (Object.keys(changes).length === 0) {
        drawer.close();
        return;
      }
      update.mutate(
        { item: editing, changes },
        {
          onSuccess: updated,
          onError: (error) => {
            if (
              error instanceof StaleWriteError &&
              error.latest &&
              !showLatest(editing, error.latest as LiveTemplate)
            ) {
              updated();
            } else {
              failed(error);
            }
          },
        },
      );
    } else {
      create.mutate(
        { name, kind: form.kind, ...(description === '' ? {} : { description }) },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.templates.toast.created') });
            drawer.close();
          },
          onError: (error) => failed(error),
        },
      );
    }
  };

  const duplicate = (item: LiveTemplate) =>
    create.mutate(
      {
        name: `${item.name.slice(0, TEMPLATE_NAME_MAX - COPY_SUFFIX.length)}${COPY_SUFFIX}`,
        kind: item.kind,
        ...(item.description === null || item.description === ''
          ? {}
          : { description: item.description }),
      },
      {
        onSuccess: () =>
          toast({ variant: 'success', title: t('admin.templates.toast.duplicated') }),
        onError: (error) => failed(error),
      },
    );

  const toggleArchive = (item: LiveTemplate) =>
    update.mutate(
      { item, changes: { archived: !item.archived } },
      {
        onSuccess: () =>
          toast({
            variant: 'info',
            title: t(
              item.archived ? 'admin.templates.toast.restored' : 'admin.templates.toast.archived',
            ),
          }),
        onError: (error) => failed(error),
      },
    );

  const confirmDelete = () => {
    if (deleting === null) return;
    remove.mutate(deleting.id, {
      onSuccess: () => {
        toast({ variant: 'success', title: t('admin.templates.toast.deleted') });
        setDeleting(null);
      },
      onError: (error) => {
        setDeleting(null);
        failed(error, 'admin.templates.toast.deleteFailed');
      },
    });
  };

  const all = query.data ?? [];
  const visible = all.filter((item) => {
    if (filter === 'active') return !item.archived;
    if (filter === 'archived') return item.archived;
    return true;
  });

  const busy = create.isPending || update.isPending || remove.isPending;

  return (
    <SectionShell
      slug="templates"
      actions={
        <Button leadingIcon={Plus} onClick={openCreate}>
          {t('admin.templates.new')}
        </Button>
      }
      toolbar={
        <Select
          options={FILTERS.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))}
          value={filter}
          onChange={(value) => setFilter(value as Filter)}
          aria-label={t('admin.templates.filter.label')}
          containerClassName="sm:w-44"
        />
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
            {t(all.length === 0 ? 'admin.templates.empty.none' : 'admin.templates.empty.filtered')}
          </p>
        ) : (
          <div className={`${CARD_GRID_CLASS} gap-4`}>
            {visible.map((item) => (
              <article
                key={item.id}
                className={cn(
                  'flex flex-col gap-3 rounded-surface border border-border bg-surface p-5',
                  item.archived && 'opacity-70',
                )}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-surface bg-accent-subtle text-accent">
                    <FileText aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
                  </span>
                  <div className="flex items-center gap-2">
                    {item.archived ? (
                      <Badge variant="neutral">{t('admin.templates.archivedBadge')}</Badge>
                    ) : null}
                    <Badge variant="neutral">{t(KIND_KEY[item.kind])}</Badge>
                  </div>
                </div>
                <div className="min-w-0">
                  <h2 className="break-words text-body font-semibold text-text-primary">
                    {item.name}
                  </h2>
                  {item.description !== null && item.description !== '' ? (
                    <p className="mt-0.5 whitespace-pre-line break-words text-caption text-text-secondary">
                      {item.description}
                    </p>
                  ) : null}
                </div>
                <span className="text-caption tabular-nums text-text-secondary">
                  {t('admin.templates.uses', { count: item.usageCount })}
                </span>
                <div className="mt-auto flex flex-wrap gap-2 border-t border-border pt-3">
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={Eye}
                    onClick={() => setViewing(item)}
                  >
                    {t('admin.templates.view')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={Pencil}
                    onClick={() => openEdit(item)}
                  >
                    {t('admin.templates.edit')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={Copy}
                    onClick={() => duplicate(item)}
                    disabled={busy}
                  >
                    {t('admin.templates.duplicate')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={item.archived ? ArchiveRestore : Archive}
                    onClick={() => toggleArchive(item)}
                    disabled={busy}
                  >
                    {t(item.archived ? 'admin.templates.restore' : 'admin.templates.archive')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={Trash2}
                    onClick={() => setDeleting(item)}
                    disabled={busy}
                  >
                    {t('admin.templates.delete')}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </AsyncSection>

      <Drawer
        open={viewing !== null}
        onClose={() => setViewing(null)}
        title={viewing?.name ?? t('admin.templates.drawer.view')}
        size="md"
      >
        {viewing ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="neutral">{t(KIND_KEY[viewing.kind])}</Badge>
              {viewing.archived ? (
                <Badge variant="neutral">{t('admin.templates.archivedBadge')}</Badge>
              ) : null}
              <span className="text-caption tabular-nums text-text-secondary">
                {t('admin.templates.uses', { count: viewing.usageCount })}
              </span>
            </div>
            <p className="whitespace-pre-line break-words text-body-sm text-text-secondary">
              {viewing.description !== null && viewing.description !== ''
                ? viewing.description
                : t('admin.templates.noDescription')}
            </p>
          </div>
        ) : null}
      </Drawer>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          // Not while a save is in flight: its answer still belongs to this drawer.
          if (!create.isPending && !update.isPending) drawer.close();
        }}
        title={t(editing === null ? 'admin.templates.drawer.new' : 'admin.templates.drawer.edit')}
        size="md"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={drawer.close}
              disabled={create.isPending || update.isPending}
            >
              {t('admin.templates.cancel')}
            </Button>
            <Button onClick={submit} disabled={busy}>
              {t(editing === null ? 'admin.templates.create' : 'admin.templates.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {stale === null ? null : <StaleWriteAlert saved={stale} />}
          <Input
            label={t('admin.templates.field.name')}
            value={form.name}
            onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
            placeholder={t('admin.templates.field.namePlaceholder')}
            maxLength={TEMPLATE_NAME_MAX}
            required
            error={errors.name}
          />
          <Select
            label={t('admin.templates.field.kind')}
            options={TEMPLATE_KINDS.map((value) => ({ value, label: t(KIND_KEY[value]) }))}
            value={form.kind}
            onChange={(value) => setForm((f) => ({ ...f, kind: value as LiveTemplateKind }))}
          />
          <Textarea
            label={t('admin.templates.field.description')}
            value={form.description}
            onChange={(event) => setForm((f) => ({ ...f, description: event.target.value }))}
            placeholder={t('admin.templates.field.descriptionPlaceholder')}
            rows={4}
            maxLength={TEMPLATE_DESCRIPTION_MAX}
            error={errors.description}
          />
        </div>
      </Drawer>

      <ConfirmationDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        title={t('admin.templates.confirmDelete.title', { name: deleting?.name ?? '' })}
        description={t('admin.templates.confirmDelete.description')}
        confirmLabel={t('admin.templates.confirmDelete.confirm')}
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
