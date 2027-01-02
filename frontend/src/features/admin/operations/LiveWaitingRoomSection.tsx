import { useMemo, useState } from 'react';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Armchair, BellRing, DoorClosed, Timer } from 'lucide-react';

import { useAuth, useToast } from '@/app/providers';
import { StatisticCard, TILE_GRID_CLASS } from '@/components/patterns';
import { Badge, Button, ConfirmationDialog, SearchInput, Select } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { AsyncSection, Overline } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { adminRefusal } from '../refusal';

import { BoardStatus } from './BoardStatus';
import { clockTime, minutesLabel, waitingPhrase } from './format';
import {
  httpOperationsService as service,
  operationsKeys,
  type LiveWaitingEntry,
  type WaitingStatus,
} from './operations';
import { matchesSearch } from './search';
import { useLiveBoard } from './useLiveBoard';

/**
 * The hospital waiting room, live: `GET /administration/waiting-room` for admin
 * and reception, and, for an admin session only, `POST …/call` (waiting to
 * called) and `POST …/seat` (called to in room). Hospital-scoped on the server:
 * see `operations.ts`.
 *
 * Both moves sit behind a confirmation. The server enforces the order
 * (a 409 `invalid_status_transition` for any other move, including when another
 * operator moved the patient first); that refusal is reported in the server's
 * words and the board is re-read rather than guessed at. Reception reads the
 * board and is shown no control the server would refuse. There is no check-in
 * or check-out: the API has no route for either.
 */

const STATUS_META: Record<
  WaitingStatus,
  { readonly key: MessageKey; readonly variant: 'info' | 'warning' | 'success' }
> = {
  waiting: { key: 'admin.waitingRoom.status.waiting', variant: 'warning' },
  called: { key: 'admin.waitingRoom.status.called', variant: 'info' },
  'in-room': { key: 'admin.waitingRoom.status.inRoom', variant: 'success' },
};

type Filter = 'all' | WaitingStatus;
type Move = 'call' | 'seat';
type Pending = { readonly move: Move; readonly entry: LiveWaitingEntry };

export function LiveWaitingRoomSection() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // The moves are administrator-only on the server; reception is shown none.
  const canOperate = useAuth().user?.role === 'admin';

  const board = useLiveBoard(operationsKeys.waiting, () => service.waiting());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [pending, setPending] = useState<Pending | null>(null);

  const move = useMutation({
    mutationFn: ({ move: kind, entry }: Pending) =>
      kind === 'call' ? service.call(entry.id) : service.seat(entry.id),
    onSuccess: async (updated) => {
      // A read sent before the write would put the old row back when it answers.
      await queryClient.cancelQueries({ queryKey: operationsKeys.waiting });
      queryClient.setQueryData<readonly LiveWaitingEntry[]>(operationsKeys.waiting, (current) =>
        (current ?? []).map((row) => (row.id === updated.id ? updated : row)),
      );
    },
  });

  const all = useMemo(() => board.rows ?? [], [board.rows]);
  const longest = all.reduce((max, row) => Math.max(max, row.waitingMinutes), 0);
  const waitingCount = all.filter((row) => row.status === 'waiting').length;
  const inRoomCount = all.filter((row) => row.status === 'in-room').length;
  const rows = all.filter(
    (row) =>
      (filter === 'all' || row.status === filter) &&
      matchesSearch(search, [row.patientName, row.patientMrn, row.area]),
  );

  const confirm = () => {
    const action = pending;
    if (action === null) return;
    move.mutate(action, {
      onSuccess: () => {
        setPending(null);
        toast({
          variant: 'success',
          title: t(
            action.move === 'call'
              ? 'admin.waitingRoom.toast.called'
              : 'admin.waitingRoom.toast.seated',
          ),
        });
      },
      onError: (error) => {
        setPending(null);
        toast({
          variant: 'error',
          title: t('admin.waitingRoom.toast.failed'),
          description: adminRefusal(error),
        });
        // A 409 means the patient is no longer where this board showed them.
        board.freshness.refresh();
      },
    });
  };

  return (
    <SectionShell
      slug="waiting-room"
      toolbar={
        <>
          <SearchInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            aria-label={t('admin.waitingRoom.search.label')}
            placeholder={t('admin.waitingRoom.search.placeholder')}
            containerClassName="sm:w-72"
          />
          <Select
            options={[
              { value: 'all', label: t('admin.waitingRoom.filter.all') },
              { value: 'waiting', label: t(STATUS_META.waiting.key) },
              { value: 'called', label: t(STATUS_META.called.key) },
              { value: 'in-room', label: t(STATUS_META['in-room'].key) },
            ]}
            value={filter}
            onChange={(value) => setFilter(value as Filter)}
            aria-label={t('admin.waitingRoom.filter.label')}
            containerClassName="sm:w-48"
          />
        </>
      }
    >
      {board.isError ? null : <BoardStatus freshness={board.freshness} />}
      <AsyncSection
        isLoading={board.isLoading}
        isError={board.isError}
        error={board.error}
        onRetry={board.freshness.refresh}
      >
        <div className="flex flex-col gap-4">
          <div className={`${TILE_GRID_CLASS} gap-4`}>
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.waitingRoom.stat.checkedIn')}
              value={all.length}
              icon={Armchair}
              tone="primary"
            />
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.waitingRoom.stat.waiting')}
              value={waitingCount}
              icon={BellRing}
              tone="warning"
            />
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.waitingRoom.stat.inRoom')}
              value={inRoomCount}
              icon={DoorClosed}
              tone="success"
            />
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.waitingRoom.stat.longest')}
              value={minutesLabel(t, longest)}
              icon={Timer}
              tone="error"
            />
          </div>

          {rows.length === 0 ? (
            <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
              {t(
                all.length === 0
                  ? 'admin.waitingRoom.empty.none'
                  : search.trim() === ''
                    ? 'admin.waitingRoom.empty.filtered'
                    : 'admin.board.empty.search',
              )}
            </p>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2">
              {rows.map((entry) => {
                const meta = STATUS_META[entry.status];
                const action: Move | null =
                  entry.status === 'waiting' ? 'call' : entry.status === 'called' ? 'seat' : null;
                return (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center gap-4 rounded-surface border border-border bg-surface p-4"
                  >
                    <div className="min-w-0 flex-1 basis-40">
                      <div className="truncate text-body-sm font-semibold text-text-primary">
                        {entry.patientName}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-caption text-text-secondary">
                        {entry.appointmentTime === null ? null : (
                          <span>
                            {t('admin.waitingRoom.appointment', {
                              time: clockTime(entry.appointmentTime),
                            })}
                          </span>
                        )}
                        <span>
                          {t('admin.waitingRoom.checkedIn', { time: clockTime(entry.checkedInAt) })}
                        </span>
                        <span>{entry.area}</span>
                      </div>
                    </div>
                    <div className="text-end">
                      <Overline>{t('admin.waitingRoom.waited')}</Overline>
                      <div className="text-body-sm font-semibold text-text-primary tabular-nums">
                        {waitingPhrase(t, entry.waitingMinutes)}
                      </div>
                    </div>
                    <Badge variant={meta.variant} dot>
                      {t(meta.key)}
                    </Badge>
                    {canOperate && action !== null ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={t(
                          action === 'call'
                            ? 'admin.waitingRoom.call.aria'
                            : 'admin.waitingRoom.seat.aria',
                          { area: entry.area },
                        )}
                        onClick={() => setPending({ move: action, entry })}
                      >
                        {t(action === 'call' ? 'admin.waitingRoom.call' : 'admin.waitingRoom.seat')}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </AsyncSection>

      <ConfirmationDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={confirm}
        title={t(
          pending?.move === 'seat'
            ? 'admin.waitingRoom.seat.title'
            : 'admin.waitingRoom.call.title',
        )}
        description={t(
          pending?.move === 'seat'
            ? 'admin.waitingRoom.seat.description'
            : 'admin.waitingRoom.call.description',
          { area: pending?.entry.area ?? '' },
        )}
        confirmLabel={t(
          pending?.move === 'seat'
            ? 'admin.waitingRoom.seat.confirm'
            : 'admin.waitingRoom.call.confirm',
        )}
        tone="primary"
        loading={move.isPending}
      />
    </SectionShell>
  );
}
