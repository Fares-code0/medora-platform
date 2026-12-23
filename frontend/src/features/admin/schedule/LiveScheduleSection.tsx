import { useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Coffee } from 'lucide-react';

import { useToast } from '@/app/providers';
import { Alert } from '@/components/feedback';
import { Button, Input, Switch } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { cn } from '@/utils/cn';

import { AsyncSection, Panel } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { adminRefusal } from '../refusal';
import type { OwnedSectionProps } from '../rooms/rooms';

import {
  BREAK_LABEL_MAX,
  dayProblem,
  httpScheduleService as service,
  sameDay,
  scheduleKeys,
  UNSET_WEEK,
  type DayProblem,
  type Weekday,
  type WorkingDay,
} from './schedule';

/**
 * Working schedule, live — `GET/PUT /administration/working-days`.
 *
 * The demo screen saves every keystroke per day. The server takes only the
 * whole week in one `PUT` (no per-day route) and has no concurrency control,
 * so the live screen edits a day as a draft and saves it with a button. A save
 * re-reads the week, replaces only this day's row and sends all seven, so
 * another administrator's change to the other six days is not undone by a
 * stale copy; a failed save re-reads the week instead of guessing.
 *
 * Whose week it is (#261, D-261-06) is the server's decision from the caller,
 * not something this screen sends: a Hospital Admin reads and saves their own
 * hospital's (the platform default until the first save), a Platform Admin
 * the platform-wide default. `scope` only words that.
 */

const DAY_KEY: Record<Weekday, MessageKey> = {
  Mon: 'admin.schedule.day.Mon',
  Tue: 'admin.schedule.day.Tue',
  Wed: 'admin.schedule.day.Wed',
  Thu: 'admin.schedule.day.Thu',
  Fri: 'admin.schedule.day.Fri',
  Sat: 'admin.schedule.day.Sat',
  Sun: 'admin.schedule.day.Sun',
};

const PROBLEM_KEY: Record<DayProblem, MessageKey> = {
  time: 'admin.schedule.error.time',
  order: 'admin.schedule.error.order',
  break: 'admin.schedule.error.break',
};

function without<T>(
  record: Partial<Record<Weekday, T>>,
  day: Weekday,
): Partial<Record<Weekday, T>> {
  const copy = { ...record };
  delete copy[day];
  return copy;
}

export function LiveScheduleSection(props: OwnedSectionProps) {
  const { scope } = props;
  const weekKey = scheduleKeys.week(props.scope === 'hospital' ? props.ownHospitalId : null);
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: weekKey,
    queryFn: () => service.list(),
  });

  /** Unsaved edits, by weekday. A day with no entry shows the server's row. */
  const [drafts, setDrafts] = useState<Partial<Record<Weekday, WorkingDay>>>({});
  /** Days whose Save was pressed with a rule broken; the message shows until edited. */
  const [flagged, setFlagged] = useState<Partial<Record<Weekday, DayProblem>>>({});

  const save = useMutation({
    mutationFn: async (draft: WorkingDay) => {
      // Read-modify-write: the other six rows come from the server as it is
      // now, not from what this screen loaded earlier.
      const stored = await service.list();
      const latest = stored.length === 0 ? UNSET_WEEK : stored;
      return service.replace(latest.map((row) => (row.day === draft.day ? draft : row)));
    },
  });

  const edit = (row: WorkingDay, changes: Partial<WorkingDay>) => {
    setDrafts((current) => ({
      ...current,
      [row.day]: { ...(current[row.day] ?? row), ...changes },
    }));
    setFlagged((current) => without(current, row.day));
  };

  const discard = (day: Weekday) => {
    setDrafts((current) => without(current, day));
    setFlagged((current) => without(current, day));
  };

  const submit = (draft: WorkingDay) => {
    const trimmed = draft.breakLabel?.trim() ?? '';
    const next: WorkingDay = { ...draft, breakLabel: trimmed === '' ? null : trimmed };
    const problem = dayProblem(next);
    if (problem !== null) {
      setFlagged((current) => ({ ...current, [draft.day]: problem }));
      return;
    }
    save.mutate(next, {
      onSuccess: (week) => {
        queryClient.setQueryData(weekKey, week);
        discard(draft.day);
        toast({
          variant: 'success',
          title: t('admin.schedule.toast.saved', { day: t(DAY_KEY[draft.day]) }),
        });
      },
      onError: (error) => {
        toast({
          variant: 'error',
          title: t('admin.schedule.toast.saveFailed'),
          description: adminRefusal(error),
        });
        // A failure does not prove nothing was stored: show the server's week,
        // and keep the draft so the administrator can try again.
        void query.refetch();
      },
    });
  };

  const unset = query.data?.length === 0;

  return (
    <SectionShell slug="schedule">
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        <p className="mb-4 text-caption text-text-secondary">
          {t(
            scope === 'hospital'
              ? 'admin.schedule.scope.hospital'
              : 'admin.schedule.scope.platform',
          )}
        </p>
        {unset ? (
          <Alert variant="info" title={t('admin.schedule.unset.title')} className="mb-4">
            {t('admin.schedule.unset.body')}
          </Alert>
        ) : null}
        <Panel
          title={t('admin.schedule.panel.title')}
          description={t('admin.schedule.panel.description')}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {(unset ? UNSET_WEEK : (query.data ?? [])).map((row) => {
              const draft = drafts[row.day];
              const shown = draft ?? row;
              const dirty = draft !== undefined && !sameDay(draft, row);
              const problem = flagged[row.day];
              const dayName = t(DAY_KEY[row.day]);
              return (
                <div
                  key={row.day}
                  data-testid={`schedule-day-${row.day}`}
                  className={cn(
                    'flex flex-col gap-2 rounded-surface border p-3',
                    shown.open ? 'border-border bg-surface' : 'border-border bg-surface-sunken',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-body-sm font-semibold text-text-primary">{dayName}</span>
                    <Switch
                      checked={shown.open}
                      onCheckedChange={(open) => edit(row, { open })}
                      disabled={save.isPending}
                      aria-label={t('admin.schedule.open', { day: dayName })}
                    />
                  </div>
                  {shown.open ? (
                    <>
                      <div className="flex items-center gap-1.5" dir="ltr">
                        <Input
                          type="time"
                          value={shown.startTime}
                          aria-label={t('admin.schedule.start', { day: dayName })}
                          onChange={(event) => edit(row, { startTime: event.target.value })}
                          disabled={save.isPending}
                        />
                        <span aria-hidden="true" className="text-text-secondary">
                          –
                        </span>
                        <Input
                          type="time"
                          value={shown.endTime}
                          aria-label={t('admin.schedule.end', { day: dayName })}
                          onChange={(event) => edit(row, { endTime: event.target.value })}
                          disabled={save.isPending}
                        />
                      </div>
                      <div className="flex items-center gap-1.5 text-caption text-text-secondary">
                        <Coffee aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <Input
                          value={shown.breakLabel ?? ''}
                          maxLength={BREAK_LABEL_MAX}
                          placeholder={t('admin.schedule.noBreak')}
                          aria-label={t('admin.schedule.break', { day: dayName })}
                          onChange={(event) => edit(row, { breakLabel: event.target.value })}
                          disabled={save.isPending}
                        />
                      </div>
                    </>
                  ) : (
                    <span className="text-caption text-text-secondary">
                      {t(unset ? 'admin.schedule.unset.day' : 'admin.schedule.closed')}
                    </span>
                  )}
                  {problem === undefined ? null : (
                    <p role="alert" className="text-caption text-error">
                      {t(PROBLEM_KEY[problem])}
                    </p>
                  )}
                  {dirty ? (
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        onClick={() => submit(shown)}
                        disabled={save.isPending}
                        aria-label={t('admin.schedule.saveDay', { day: dayName })}
                      >
                        {t('admin.schedule.save')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => discard(row.day)}
                        disabled={save.isPending}
                        aria-label={t('admin.schedule.discardDay', { day: dayName })}
                      >
                        {t('admin.schedule.discard')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </Panel>
      </AsyncSection>
    </SectionShell>
  );
}
