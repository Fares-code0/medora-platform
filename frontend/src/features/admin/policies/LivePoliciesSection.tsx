import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, ScrollText, Trash2 } from 'lucide-react';

import { useToast } from '@/app/providers';
import {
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
import { formatDate, useT, type MessageKey } from '@/i18n';

import { AsyncSection } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { StaleWriteAlert, type SavedValue } from '../components/StaleWriteAlert';
import { PlatformHospitalFilter } from '../hospitals/PlatformHospitalFilter';
import type { OwnedSectionProps } from '../rooms/rooms';
import { editRefusal, rebase, StaleWriteError, writeOrReread } from '../stale-write';

import {
  POLICY_LIMITS,
  httpPoliciesService as service,
  policyKeys,
  type LivePolicy,
  type NewPolicy,
  type PolicyChanges,
} from './policies';

/**
 * Policies, live: `GET/POST/PATCH/DELETE /administration/policies`.
 *
 * Publish, revise and retire. The server owns the version (it starts at 1 and
 * moves on every edit) and the last-updated stamp, so neither is a field here
 * and neither is ever sent. A revision sends only what changed. One made on a
 * text that has changed since it was opened is refused (#534): the drawer then
 * shows the latest version with what was typed on top.
 *
 * Policies are hospital-owned (#261, D-02), so the board has two scopes:
 * - `hospital` (the Hospital Admin workspace): publish, revise and retire the
 *   hospital's own policies. The server assigns the hospital.
 * - `platform` (`/admin`): read-only. A Platform Admin may read every
 *   hospital's policies but every write answers 403, so no write control is
 *   offered; the hospital filter (`?hospitalId=`) narrows the list.
 */

interface FormState {
  title: string;
  category: string;
  summary: string;
}

const EMPTY_FORM: FormState = { title: '', category: '', summary: '' };

const formOf = ({ title, category, summary }: LivePolicy): FormState => ({
  title,
  category,
  summary,
});

const FIELD_KEY: Record<keyof FormState, MessageKey> = {
  title: 'admin.policies.field.title',
  category: 'admin.policies.field.category',
  summary: 'admin.policies.field.summary',
};

type FieldErrors = Partial<Record<keyof FormState, string>>;

export function LivePoliciesSection(props: OwnedSectionProps) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = props.scope === 'hospital';
  const [hospitalId, setHospitalId] = useState<string | null>(null);
  const listKey = policyKeys.filtered(
    props.scope === 'hospital' ? props.ownHospitalId : hospitalId,
  );

  const query = useQuery({
    queryKey: listKey,
    queryFn: () => service.list(hospitalId === null ? {} : { hospitalId }),
  });

  const create = useMutation({
    mutationFn: (draft: NewPolicy) => service.create(draft),
    onSuccess: (row) => {
      const rows = queryClient.setQueryData<readonly LivePolicy[]>(listKey, (current) =>
        current === undefined ? undefined : [...current, row],
      );
      // The list never loaded: read it, rather than show this row as all of it.
      if (rows === undefined) void queryClient.invalidateQueries({ queryKey: listKey });
    },
  });
  const update = useMutation({
    mutationFn: ({ item, changes }: { item: LivePolicy; changes: PolicyChanges }) =>
      writeOrReread(
        item.id,
        () => service.update(item.id, changes, item.updatedAt),
        () => query.refetch(),
      ),
    onSuccess: (row) =>
      queryClient.setQueryData<readonly LivePolicy[]>(listKey, (current) =>
        (current ?? []).map((item) => (item.id === row.id ? row : item)),
      ),
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: (_void, id) =>
      queryClient.setQueryData<readonly LivePolicy[]>(listKey, (current) =>
        (current ?? []).filter((item) => item.id !== id),
      ),
  });

  const [category, setCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<LivePolicy | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<FieldErrors>({});
  /** Set when a save was refused because the policy had changed since it was opened. */
  const [stale, setStale] = useState<readonly SavedValue[] | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LivePolicy | null>(null);
  const drawer = useDisclosure(false);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setStale(null);
    drawer.open();
  };

  const openEdit = (item: LivePolicy) => {
    setEditing(item);
    setForm(formOf(item));
    setErrors({});
    setStale(null);
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.policies.toast.saveFailed' | 'admin.policies.toast.removeFailed') =>
    (error: unknown) => {
      toast({ variant: 'error', title: t(titleKey), description: editRefusal(error) });
      // A failure does not prove nothing was stored: show the server's list.
      // A stale edit has read it already.
      if (!(error instanceof StaleWriteError)) void query.refetch();
    };

  const updated = () => {
    toast({ variant: 'success', title: t('admin.policies.toast.revised') });
    drawer.close();
  };

  /** A stale edit: false when the server already holds what was typed. */
  const showLatest = (opened: LivePolicy, latest: LivePolicy): boolean => {
    const saved = formOf(latest);
    const { both, saved: nothingLeft } = rebase(form, formOf(opened), saved);
    if (nothingLeft) return false;
    setEditing(latest);
    setForm((typed) => rebase(typed, formOf(opened), saved).form);
    setStale(both.map((field) => ({ label: t(FIELD_KEY[field]), value: saved[field] })));
    return true;
  };

  const submit = () => {
    const title = form.title.trim();
    const categoryValue = form.category.trim();
    const summary = form.summary.trim();
    const found: FieldErrors = {};
    if (title.length === 0) found.title = t('admin.policies.error.titleRequired');
    else if (title.length > POLICY_LIMITS.title)
      found.title = t('admin.policies.error.titleTooLong');
    if (categoryValue.length === 0) found.category = t('admin.policies.error.categoryRequired');
    else if (categoryValue.length > POLICY_LIMITS.category)
      found.category = t('admin.policies.error.categoryTooLong');
    if (summary.length === 0) found.summary = t('admin.policies.error.summaryRequired');
    else if (summary.length > POLICY_LIMITS.summary)
      found.summary = t('admin.policies.error.summaryTooLong');
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was typed.
    if (editing !== null) {
      // Only what was changed, never `version`.
      const changes: PolicyChanges = {
        ...(title === editing.title ? {} : { title }),
        ...(categoryValue === editing.category ? {} : { category: categoryValue }),
        ...(summary === editing.summary ? {} : { summary }),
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
              !showLatest(editing, error.latest as LivePolicy)
            ) {
              updated();
            } else {
              failed('admin.policies.toast.saveFailed')(error);
            }
          },
        },
      );
    } else {
      create.mutate(
        { title, category: categoryValue, summary },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.policies.toast.published') });
            drawer.close();
          },
          onError: failed('admin.policies.toast.saveFailed'),
        },
      );
    }
  };

  const confirmDelete = () => {
    const policy = pendingDelete;
    if (policy === null) return;
    remove.mutate(policy.id, {
      onSuccess: () => {
        setPendingDelete(null);
        toast({ variant: 'success', title: t('admin.policies.toast.retired') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.policies.toast.removeFailed')(error);
      },
    });
  };

  const categories = [...new Set((query.data ?? []).map((item) => item.category))];
  const q = search.trim().toLowerCase();
  const visible = (query.data ?? []).filter((item) => {
    if (category !== 'all' && item.category !== category) return false;
    return q === '' || `${item.title} ${item.summary}`.toLowerCase().includes(q);
  });

  const saving = create.isPending || update.isPending;

  return (
    <SectionShell
      slug="policies"
      actions={
        canWrite ? (
          <Button leadingIcon={Plus} onClick={openCreate}>
            {t('admin.policies.new')}
          </Button>
        ) : undefined
      }
      toolbar={
        <>
          {canWrite ? null : (
            <PlatformHospitalFilter
              value={hospitalId}
              onChange={(next) => {
                setHospitalId(next);
                // Categories are the list's own: the next hospital may lack this one.
                setCategory('all');
              }}
            />
          )}
          <ToolbarGrow>
            <SearchInput
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onClear={() => setSearch('')}
              placeholder={t('admin.policies.search.placeholder')}
              aria-label={t('admin.policies.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.policies.filter.all') },
              ...categories.map((value) => ({ value, label: value })),
            ]}
            value={category}
            onChange={setCategory}
            aria-label={t('admin.policies.filter.label')}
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
        {canWrite ? null : (
          <p className="mb-4 text-caption text-text-secondary">
            {t('admin.policies.platformReadOnly')}
          </p>
        )}
        {visible.length === 0 ? (
          <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
            {t(
              (query.data ?? []).length === 0
                ? 'admin.policies.empty.none'
                : 'admin.policies.empty.filtered',
            )}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {visible.map((policy) => (
              <li
                key={policy.id}
                className="flex items-start gap-4 rounded-surface border border-border bg-surface p-4"
              >
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-surface bg-primary-subtle text-primary">
                  <ScrollText aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-body-sm font-semibold text-text-primary">{policy.title}</h2>
                    <Badge variant="neutral">
                      {t('admin.policies.version', { version: policy.version })}
                    </Badge>
                    <Badge variant="info">{policy.category}</Badge>
                  </div>
                  <p className="mt-1 whitespace-pre-line text-body-sm text-text-secondary">
                    {policy.summary}
                  </p>
                  <span className="mt-1 block text-caption text-text-secondary">
                    {t('admin.policies.updated', { date: formatDate(policy.updatedAt) })}
                  </span>
                </div>
                {canWrite ? (
                  <>
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Pencil}
                      aria-label={t('admin.policies.edit.aria', { title: policy.title })}
                      onClick={() => openEdit(policy)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      leadingIcon={Trash2}
                      aria-label={t('admin.policies.retire.aria', { title: policy.title })}
                      onClick={() => setPendingDelete(policy)}
                    />
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!saving) drawer.close();
        }}
        title={t(editing === null ? 'admin.policies.drawer.new' : 'admin.policies.drawer.edit')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={saving}>
              {t('admin.policies.cancel')}
            </Button>
            <Button onClick={submit} disabled={saving}>
              {t(editing === null ? 'admin.policies.publish' : 'admin.policies.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {stale === null ? null : <StaleWriteAlert saved={stale} />}
          <Input
            label={t('admin.policies.field.title')}
            value={form.title}
            onChange={(event) => setForm((f) => ({ ...f, title: event.target.value }))}
            maxLength={POLICY_LIMITS.title}
            required
            error={errors.title}
          />
          <Input
            label={t('admin.policies.field.category')}
            helperText={t('admin.policies.field.versionHint')}
            value={form.category}
            onChange={(event) => setForm((f) => ({ ...f, category: event.target.value }))}
            maxLength={POLICY_LIMITS.category}
            required
            error={errors.category}
          />
          <Textarea
            label={t('admin.policies.field.summary')}
            value={form.summary}
            onChange={(event) => setForm((f) => ({ ...f, summary: event.target.value }))}
            rows={6}
            maxLength={POLICY_LIMITS.summary}
            required
            error={errors.summary}
          />
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.policies.delete.title', { title: pendingDelete?.title ?? '' })}
        description={t('admin.policies.delete.description')}
        confirmLabel={t('admin.policies.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
