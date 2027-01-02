import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarOff, Plus, Repeat, Trash2 } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Grid } from '@/components/layout';
import {
  Badge,
  Button,
  ConfirmationDialog,
  Drawer,
  Input,
  SearchInput,
  Select,
  Switch,
} from '@/components/ui';
import { useDisclosure } from '@/hooks/useDisclosure';
import { formatDate, useT } from '@/i18n';

import { AsyncSection } from '../components/primitives';
import { SectionShell, ToolbarGrow } from '../components/SectionShell';
import { PlatformHospitalFilter } from '../hospitals/PlatformHospitalFilter';
import { adminRefusal } from '../refusal';
import type { OwnedSectionProps } from '../rooms/rooms';

import {
  HOLIDAY_NAME_MAX,
  holidayKeys,
  httpHolidaysService as service,
  isCalendarDay,
  type HolidayKind,
  type LiveHoliday,
  type NewHoliday,
} from './holidays';

/**
 * Holidays, live: `GET/POST/DELETE /administration/holidays`.
 *
 * The server has no PATCH for a holiday, so there is no Edit here (the demo
 * screen has one). A removed holiday keeps its (hospital, name, date) key, so
 * adding it again answers 409; the delete dialog says so. Every
 * write is the server's call: a refusal (403, 409, 422) is reported in its
 * own words and the drawer stays open with what was typed.
 *
 * Holidays are hospital-owned (#382, D-02), so the board has two scopes:
 * - `hospital` (the Hospital Admin workspace): add and remove the hospital's
 *   own holidays. The server assigns the hospital.
 * - `platform` (`/admin`): read-only. A Platform Admin may read every
 *   hospital's holidays, and the legacy ones with no hospital, but every
 *   write answers 403, so no write control is offered.
 */

interface FormState {
  name: string;
  date: string;
  kind: HolidayKind;
  recurring: boolean;
}

const EMPTY_FORM: FormState = { name: '', date: '', kind: 'clinic', recurring: false };

type Filter = 'all' | HolidayKind;

const byDate = (a: LiveHoliday, b: LiveHoliday) =>
  a.date.localeCompare(b.date) || a.name.localeCompare(b.name);

export function LiveHolidaysSection(props: OwnedSectionProps) {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const canWrite = props.scope === 'hospital';
  const [hospitalId, setHospitalId] = useState<string | null>(null);
  const listKey = holidayKeys.filtered(
    props.scope === 'hospital' ? props.ownHospitalId : hospitalId,
  );

  const query = useQuery({
    queryKey: listKey,
    queryFn: () => service.list(hospitalId === null ? {} : { hospitalId }),
  });

  const create = useMutation({
    mutationFn: (draft: NewHoliday) => service.create(draft),
    onSuccess: (row) => {
      const rows = queryClient.setQueryData<readonly LiveHoliday[]>(listKey, (current) =>
        current === undefined ? undefined : [...current, row],
      );
      // The list never loaded: read it, rather than show this row as all of it.
      if (rows === undefined) void queryClient.invalidateQueries({ queryKey: listKey });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => service.remove(id),
    onSuccess: (_void, id) =>
      queryClient.setQueryData<readonly LiveHoliday[]>(listKey, (current) =>
        (current ?? []).filter((row) => row.id !== id),
      ),
  });

  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<'name' | 'date', string>>>({});
  const [pendingDelete, setPendingDelete] = useState<LiveHoliday | null>(null);
  const drawer = useDisclosure(false);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setErrors({});
    drawer.open();
  };

  const failed =
    (titleKey: 'admin.holidays.toast.saveFailed' | 'admin.holidays.toast.removeFailed') =>
    (error: unknown) => {
      toast({ variant: 'error', title: t(titleKey), description: adminRefusal(error) });
      // A failure does not prove nothing was stored: show the server's list,
      // not a guess, so a second attempt is not a blind duplicate.
      void query.refetch();
    };

  const submit = () => {
    const name = form.name.trim();
    const found: typeof errors = {};
    if (name.length === 0) found.name = t('admin.holidays.error.nameRequired');
    else if (name.length > HOLIDAY_NAME_MAX) found.name = t('admin.holidays.error.nameTooLong');
    if (!isCalendarDay(form.date)) found.date = t('admin.holidays.error.dateInvalid');
    setErrors(found);
    if (Object.keys(found).length > 0) return;

    // The drawer closes on success only: a refused write keeps what was typed.
    create.mutate(
      { name, date: form.date, kind: form.kind, recurring: form.recurring },
      {
        onSuccess: () => {
          toast({ variant: 'success', title: t('admin.holidays.toast.added') });
          drawer.close();
        },
        onError: failed('admin.holidays.toast.saveFailed'),
      },
    );
  };

  const confirmDelete = () => {
    const holiday = pendingDelete;
    if (holiday === null) return;
    remove.mutate(holiday.id, {
      onSuccess: () => {
        setPendingDelete(null);
        toast({ variant: 'success', title: t('admin.holidays.toast.removed') });
      },
      onError: (error) => {
        setPendingDelete(null);
        failed('admin.holidays.toast.removeFailed')(error);
      },
    });
  };

  const q = search.trim().toLowerCase();
  const visible = (query.data ?? [])
    .filter((item) => {
      if (filter !== 'all' && item.kind !== filter) return false;
      return q === '' || item.name.toLowerCase().includes(q);
    })
    .slice()
    .sort(byDate);

  return (
    <SectionShell
      slug="holidays"
      actions={
        canWrite ? (
          <Button leadingIcon={Plus} onClick={openCreate}>
            {t('admin.holidays.new')}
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
              placeholder={t('admin.holidays.search.placeholder')}
              aria-label={t('admin.holidays.search.label')}
            />
          </ToolbarGrow>
          <Select
            options={[
              { value: 'all', label: t('admin.holidays.filter.all') },
              { value: 'public', label: t('admin.holidays.filter.public') },
              { value: 'clinic', label: t('admin.holidays.filter.clinic') },
            ]}
            value={filter}
            onChange={(value) => setFilter(value as Filter)}
            aria-label={t('admin.holidays.filter.label')}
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
            {t('admin.holidays.platformReadOnly')}
          </p>
        )}
        {visible.length === 0 ? (
          <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
            {t(
              (query.data ?? []).length === 0
                ? 'admin.holidays.empty.none'
                : 'admin.holidays.empty.filtered',
            )}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {visible.map((holiday) => (
              <li
                key={holiday.id}
                className="flex items-center gap-4 rounded-surface border border-border bg-surface p-4"
              >
                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-surface bg-primary-subtle text-primary">
                  <CalendarOff aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-body-sm font-semibold text-text-primary">
                    {holiday.name}
                  </div>
                  <div className="flex items-center gap-2 text-caption text-text-secondary">
                    <span>{formatDate(`${holiday.date}T00:00:00`)}</span>
                    {holiday.recurring ? (
                      <span className="inline-flex items-center gap-1">
                        <Repeat aria-hidden="true" className="h-3 w-3" strokeWidth={1.75} />
                        {t('admin.holidays.recurring')}
                      </span>
                    ) : null}
                  </div>
                </div>
                <Badge variant={holiday.kind === 'public' ? 'info' : 'neutral'}>
                  {t(
                    holiday.kind === 'public'
                      ? 'admin.holidays.kind.public'
                      : 'admin.holidays.kind.clinic',
                  )}
                </Badge>
                {canWrite ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    leadingIcon={Trash2}
                    aria-label={t('admin.holidays.remove.aria', { name: holiday.name })}
                    onClick={() => setPendingDelete(holiday)}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </AsyncSection>

      <Drawer
        open={drawer.isOpen}
        onClose={() => {
          if (!create.isPending) drawer.close();
        }}
        title={t('admin.holidays.drawer.new')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={drawer.close} disabled={create.isPending}>
              {t('admin.holidays.cancel')}
            </Button>
            <Button onClick={submit} disabled={create.isPending}>
              {t('admin.holidays.add')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Input
            label={t('admin.holidays.field.name')}
            value={form.name}
            onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))}
            maxLength={HOLIDAY_NAME_MAX}
            required
            error={errors.name}
          />
          <Grid columns={{ base: 1, md: 2 }} gap={4}>
            <Input
              label={t('admin.holidays.field.date')}
              type="date"
              value={form.date}
              onChange={(event) => setForm((f) => ({ ...f, date: event.target.value }))}
              required
              error={errors.date}
            />
            <Select
              label={t('admin.holidays.field.kind')}
              options={[
                { value: 'public', label: t('admin.holidays.field.kindPublic') },
                { value: 'clinic', label: t('admin.holidays.field.kindClinic') },
              ]}
              value={form.kind}
              onChange={(value) => setForm((f) => ({ ...f, kind: value as HolidayKind }))}
            />
          </Grid>
          <Switch
            label={t('admin.holidays.field.recurring')}
            checked={form.recurring}
            onCheckedChange={(checked) => setForm((f) => ({ ...f, recurring: checked }))}
          />
        </div>
      </Drawer>

      <ConfirmationDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('admin.holidays.delete.title', { name: pendingDelete?.name ?? '' })}
        description={t('admin.holidays.delete.description')}
        confirmLabel={t('admin.holidays.delete.confirm')}
        tone="destructive"
        loading={remove.isPending}
      />
    </SectionShell>
  );
}
