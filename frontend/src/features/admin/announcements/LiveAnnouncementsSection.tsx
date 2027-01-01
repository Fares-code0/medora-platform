import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, CalendarClock, Pencil, Pin, PinOff, Plus } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Badge, Button, Drawer, Input, SearchInput, Select, Textarea } from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { formatDate, useT, type MessageKey } from '@/i18n';
import { cn } from '@/utils/cn';

import { ANNOUNCEMENT_PRIORITY_VARIANT } from '../administration.meta';
import { AsyncSection } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { StaleWriteAlert, type SavedValue } from '../components/StaleWriteAlert';
import { PlatformHospitalFilter } from '../hospitals/PlatformHospitalFilter';
import type { OwnedSectionProps } from '../rooms/rooms';
import { editRefusal, rebase, StaleWriteError, writeOrReread } from '../stale-write';

import {
  ANNOUNCEMENT_PRIORITIES,
  announcementKeys,
  endOfLocalDay,
  httpAnnouncementsService as service,
  isExpired,
  localDay,
  type AnnouncementChanges,
  type LiveAnnouncement,
  type LiveAnnouncementPriority,
  type NewAnnouncement,
} from './announcements';

/**
 * Announcements, live — `GET/POST/PATCH /administration/announcements`.
 *
 * The same screen as the demo build's, over the server: create, edit, pin,
 * archive and restore. What differs is only what the server does not carry —
 * there is no author on an announcement, so none is shown — and that the
 * server is the authority on every write: a refusal (403, 409, 422) is
 * reported in its own words and the drawer stays open with what was typed. An
 * edit of a notice that has changed since it was opened is refused (#534): the
 * drawer then shows the latest version with what was typed on top.
 *
 * Announcements are hospital-owned (#261, D-02), so the board has two scopes:
 * - `hospital` (the Hospital Admin workspace): the hospital's own notices,
 *   with every write above. The server assigns the hospital; nothing here
 *   sends one.
 * - `platform` (`/admin`): read-only. A Platform Admin may read every
 *   hospital's notices but every write answers 403, so no write control is
 *   offered. The rows carry no hospital; the hospital filter (`?hospitalId=`)
 *   narrows the list to one.
 */

const PRIORITY_KEY: Record<LiveAnnouncementPriority, MessageKey> = {
  low: 'admin.clinic.announcementPriority.low',
  normal: 'admin.clinic.announcementPriority.normal',
  high: 'admin.clinic.announcementPriority.high',
};

interface FormState {
  title: string;
  body: string;
  priority: LiveAnnouncementPriority;
  /** A local calendar day (`YYYY-MM-DD`), or empty for no expiry. */
  expiresOn: string;
}

const EMPTY_FORM: FormState = { title: '', body: '', priority: 'normal', expiresOn: '' };

function formOf(item: LiveAnnouncement): FormState {
  return {
    title: item.title,
    body: item.body,
    priority: item.priority,
    expiresOn: item.expiresAt === null ? '' : localDay(item.expiresAt),
  };
}

const FIELD_KEY: Record<keyof FormState, MessageKey> = {
  title: 'admin.announcements.field.title',
  body: 'admin.announcements.field.body',
  priority: 'admin.announcements.field.priority',
  expiresOn: 'admin.announcements.field.expiry',
};

type Filter = 'active' | 'pinned' | 'archived' | 'all';

const FILTERS: readonly { value: Filter; labelKey: MessageKey }[] = [
  { value: 'active', labelKey: 'admin.announcements.filter.active' },
  { value: 'pinned', labelKey: 'admin.announcements.filter.pinned' },
  { value: 'archived', labelKey: 'admin.announcements.filter.archived' },
  { value: 'all', labelKey: 'admin.announcements.filter.all' },
];

export function LiveAnnouncementsSection(props: OwnedSectionProps) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const canWrite = props.scope === 'hospital';
  const [hospitalId, setHospitalId] = useState<string | null>(null);
  const listKey = announcementKeys.filtered(
    props.scope === 'hospital' ? props.ownHospitalId : hospitalId,
  );

  const query = useQuery({
    queryKey: listKey,
    queryFn: () => service.list(hospitalId === null ? {} : { hospitalId }),
  });

  const store = (next: LiveAnnouncement, replace: boolean) => {
    const stored = queryClient.setQueryData<readonly LiveAnnouncement[]>(listKey, (rows) => {
      if (rows === undefined) return undefined;
      return replace ? rows.map((row) => (row.id === next.id ? next : row)) : [next, ...rows];
    });
    // The list never loaded: read it, rather than show this row as all of it.
    if (stored === undefined) void queryClient.invalidateQueries({ queryKey: listKey });
  };

  const create = useMutation({
    mutationFn: (draft: NewAnnouncement) => service.create(draft),
    onSuccess: (row) => store(row, false),
  });
  const update = useMutation({
    mutationFn: ({ item, changes }: { item: LiveAnnouncement; changes: AnnouncementChanges }) =>
      writeOrReread(
        item.id,
        () => service.update(item.id, changes, item.updatedAt),
        () => query.refetch(),
      ),
    onSuccess: (row) => store(row, true),
  });

  const [filter, setFilter] = useState<Filter>('active');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<LiveAnnouncement | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<'title' | 'body' | 'expiresOn', string>>>({});
  /** Set when a save was refused because the notice had changed since it was opened. */
  const [stale, setStale] = useState<readonly SavedValue[] | null>(null);
  const drawer = useDisclosure(false);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setErrors({});
    setStale(null);
    drawer.open();
  };

  const openEdit = (item: LiveAnnouncement) => {
    setEditing(item);
    setForm(formOf(item));
    setErrors({});
    setStale(null);
    drawer.open();
  };

  const failed = (error: unknown) => {
    toast({
      variant: 'error',
      title: t('admin.announcements.toast.saveFailed'),
      description: editRefusal(error),
    });
    // A failure does not prove nothing was stored (a write can land and its
    // answer be lost or unreadable): show the server's list, not a guess, so
    // a second attempt is not a blind duplicate. A stale edit has read it.
    if (!(error instanceof StaleWriteError)) void query.refetch();
  };

  const updated = () => {
    toast({ variant: 'success', title: t('admin.announcements.toast.updated') });
    drawer.close();
  };

  /** A stale edit: false when the server already holds what was typed. */
  const showLatest = (opened: LiveAnnouncement, latest: LiveAnnouncement): boolean => {
    const saved = formOf(latest);
    const { both, saved: nothingLeft } = rebase(form, formOf(opened), saved);
    if (nothingLeft) return false;
    setEditing(latest);
    setForm((typed) => rebase(typed, formOf(opened), saved).form);
    setStale(
      both.map((field) => ({
        label: t(FIELD_KEY[field]),
        value:
          field === 'priority'
            ? t(PRIORITY_KEY[saved.priority])
            : field === 'expiresOn' && latest.expiresAt !== null
              ? formatDate(latest.expiresAt)
              : saved[field],
      })),
    );
    return true;
  };

  const submit = () => {
    const title = form.title.trim();
    const body = form.body.trim();
    const found: typeof errors = {};
    if (title.length === 0) found.title = t('admin.announcements.error.titleRequired');
    if (body.length === 0) found.body = t('admin.announcements.error.bodyRequired');

    // The server refuses an expiry in the past (422); say so before sending.
    // An unchanged expiry on an edit is not re-sent, so an announcement whose
    // date has since passed can still have its text corrected.
    const expiryUnchanged =
      editing !== null &&
      form.expiresOn === (editing.expiresAt === null ? '' : localDay(editing.expiresAt));
    let expiresAt: string | null = null;
    if (form.expiresOn !== '') {
      expiresAt = endOfLocalDay(form.expiresOn);
      if (!expiryUnchanged && (expiresAt === null || Date.parse(expiresAt) <= Date.now())) {
        found.expiresOn = t('admin.announcements.error.expiryPast');
      }
    }
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was
    // typed in front of the administrator.
    if (editing !== null) {
      // Only what this administrator changed.
      const changes: AnnouncementChanges = {
        ...(title === editing.title ? {} : { title }),
        ...(body === editing.body ? {} : { body }),
        ...(form.priority === editing.priority ? {} : { priority: form.priority }),
        ...(expiryUnchanged ? {} : { expiresAt }),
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
              !showLatest(editing, error.latest as LiveAnnouncement)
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
        { title, body, priority: form.priority, pinned: false, expiresAt },
        {
          onSuccess: () => {
            toast({ variant: 'success', title: t('admin.announcements.toast.posted') });
            drawer.close();
          },
          onError: failed,
        },
      );
    }
  };

  const change = (item: LiveAnnouncement, changes: AnnouncementChanges, doneKey: MessageKey) =>
    update.mutate(
      { item, changes },
      {
        onSuccess: () => toast({ variant: 'info', title: t(doneKey) }),
        onError: failed,
      },
    );

  const now = Date.now();
  const q = search.trim().toLowerCase();
  const visible = (query.data ?? [])
    .filter((item) => {
      if (filter === 'active' && (item.archived || isExpired(item, now))) return false;
      if (filter === 'pinned' && !item.pinned) return false;
      if (filter === 'archived' && !item.archived) return false;
      return q === '' || `${item.title} ${item.body}`.toLowerCase().includes(q);
    })
    .slice()
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt));

  const saving = create.isPending || update.isPending;

  return (
    <SectionShell
      slug="announcements"
      actions={
        canWrite ? (
          <Button leadingIcon={Plus} onClick={openCreate}>
            {t('admin.announcements.new')}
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
              placeholder={t('admin.announcements.search.placeholder')}
              aria-label={t('admin.announcements.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={FILTERS.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))}
            value={filter}
            onChange={(value) => setFilter(value as Filter)}
            aria-label={t('admin.announcements.filter.label')}
            containerClassName="sm:w-44"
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
            {t('admin.announcements.platformReadOnly')}
          </p>
        )}
        {visible.length === 0 ? (
          <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
            {t(
              (query.data ?? []).length === 0
                ? 'admin.announcements.empty.none'
                : 'admin.announcements.empty.filtered',
            )}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {visible.map((item) => {
              const expired = isExpired(item, now);
              return (
                <li
                  key={item.id}
                  className={cn(
                    'flex flex-col gap-3 rounded-surface border bg-surface p-4',
                    item.pinned ? 'border-primary' : 'border-border',
                    (item.archived || expired) && 'opacity-70',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-2">
                      {item.pinned ? (
                        <Pin
                          aria-hidden="true"
                          className="mt-0.5 h-4 w-4 shrink-0 text-primary"
                          strokeWidth={2}
                        />
                      ) : null}
                      <h2 className="text-body font-semibold text-text-primary">{item.title}</h2>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {expired ? (
                        <Badge variant="neutral">{t('admin.announcements.expired')}</Badge>
                      ) : null}
                      <Badge variant={ANNOUNCEMENT_PRIORITY_VARIANT[item.priority]}>
                        {t(PRIORITY_KEY[item.priority])}
                      </Badge>
                    </div>
                  </div>

                  <p className="whitespace-pre-line text-body-sm text-text-secondary">
                    {item.body}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-caption text-text-secondary">
                      {t('admin.announcements.posted', { date: formatDate(item.createdAt) })}
                    </span>
                    {item.expiresAt !== null ? (
                      <span className="inline-flex items-center gap-1 text-caption text-text-secondary">
                        <CalendarClock aria-hidden="true" className="h-3 w-3" strokeWidth={1.75} />
                        {t('admin.announcements.expires', { date: formatDate(item.expiresAt) })}
                      </span>
                    ) : null}
                  </div>

                  {canWrite ? (
                    <div className="flex flex-wrap gap-2 border-t border-border pt-3">
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={item.pinned ? PinOff : Pin}
                        onClick={() =>
                          change(
                            item,
                            { pinned: !item.pinned },
                            item.pinned
                              ? 'admin.announcements.toast.unpinned'
                              : 'admin.announcements.toast.pinned',
                          )
                        }
                        disabled={item.archived || update.isPending}
                      >
                        {t(item.pinned ? 'admin.announcements.unpin' : 'admin.announcements.pin')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={Pencil}
                        onClick={() => openEdit(item)}
                      >
                        {t('admin.announcements.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={item.archived ? ArchiveRestore : Archive}
                        onClick={() =>
                          change(
                            item,
                            // Archiving also unpins, as the demo screen does.
                            { archived: !item.archived, pinned: false },
                            item.archived
                              ? 'admin.announcements.toast.restored'
                              : 'admin.announcements.toast.archived',
                          )
                        }
                        disabled={update.isPending}
                      >
                        {t(
                          item.archived
                            ? 'admin.announcements.restore'
                            : 'admin.announcements.archive',
                        )}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          // Not while a save is in flight: its answer still belongs to this drawer.
          if (!saving) drawer.close();
        }}
        title={t(
          editing === null ? 'admin.announcements.drawer.new' : 'admin.announcements.drawer.edit',
        )}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={saving}>
              {t('admin.announcements.cancel')}
            </Button>
            <Button onClick={submit} disabled={saving}>
              {t(editing === null ? 'admin.announcements.post' : 'admin.announcements.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {stale === null ? null : <StaleWriteAlert saved={stale} />}
          <Input
            label={t('admin.announcements.field.title')}
            value={form.title}
            onChange={(event) => setForm((f) => ({ ...f, title: event.target.value }))}
            placeholder={t('admin.announcements.field.titlePlaceholder')}
            maxLength={200}
            required
            error={errors.title}
          />
          <Textarea
            label={t('admin.announcements.field.body')}
            value={form.body}
            onChange={(event) => setForm((f) => ({ ...f, body: event.target.value }))}
            placeholder={t('admin.announcements.field.bodyPlaceholder')}
            rows={4}
            maxLength={20000}
            required
            error={errors.body}
          />
          <Select
            label={t('admin.announcements.field.priority')}
            options={ANNOUNCEMENT_PRIORITIES.map((value) => ({
              value,
              label: t(PRIORITY_KEY[value]),
            }))}
            value={form.priority}
            onChange={(value) =>
              setForm((f) => ({ ...f, priority: value as LiveAnnouncementPriority }))
            }
          />
          <Input
            label={t('admin.announcements.field.expiry')}
            helperText={t('admin.announcements.field.expiryHint')}
            type="date"
            value={form.expiresOn}
            onChange={(event) => setForm((f) => ({ ...f, expiresOn: event.target.value }))}
            error={errors.expiresOn}
          />
        </div>
      </Drawer>
    </SectionShell>
  );
}
