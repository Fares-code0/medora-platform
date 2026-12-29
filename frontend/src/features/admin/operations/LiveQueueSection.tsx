import { useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCheck, DoorOpen, Flag, ListOrdered, Timer, X } from 'lucide-react';

import { useAuth, useToast } from '@/app/providers';
import { StatisticCard, TILE_GRID_CLASS } from '@/components/patterns';
import { Badge, Button, ConfirmationDialog, SearchInput, Select } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { QUEUE_PRIORITY_VARIANT } from '../administration.meta';
import { AsyncSection, Overline } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { adminRefusal } from '../refusal';
import { ROOM_STATUS_KEY, httpRoomsService, roomKeys } from '../rooms/rooms';

import { BoardStatus } from './BoardStatus';
import { minutesLabel, waitingPhrase } from './format';
import {
  httpOperationsService as service,
  operationsKeys,
  type LiveQueueEntry,
  type QueuePriority,
} from './operations';
import { matchesSearch } from './search';
import { useLiveBoard } from './useLiveBoard';

/**
 * The hospital queue, live: `GET /administration/queue` for admin and
 * reception, and, for an admin session only, the two writes the server offers
 * for a queue row (`advance`, `remove`). Hospital-scoped on the server: see
 * `operations.ts`.
 *
 * Reception reads the board and is shown no control the server would refuse
 * (the writes are `@Roles('admin')`). Each write sits behind a confirmation and
 * is the server's call: a refusal is reported in its own words and the board is
 * re-read, so a second attempt is not a blind retry.
 *
 * An admin session can also put a patient in a room
 * (`POST …/queue/:id/assign-room`), chosen from this hospital's own rooms
 * (`GET /administration/rooms`, which the server confines to the caller's
 * hospital). The room list is read only by a session that may write: reception
 * is refused it. While it cannot be read, no room is offered or named. The
 * server checks the room is this hospital's (422 otherwise), and the row shows
 * the entry the server answered.
 */

const PRIORITY_KEY: Record<QueuePriority, MessageKey> = {
  routine: 'admin.clinic.queuePriority.routine',
  priority: 'admin.clinic.queuePriority.priority',
  urgent: 'admin.clinic.queuePriority.urgent',
};

type Filter = 'all' | QueuePriority;
type Pending = { readonly kind: 'advance' | 'remove'; readonly entry: LiveQueueEntry };
type Assigning = { readonly entry: LiveQueueEntry; readonly roomId: string };

export function LiveQueueSection() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // The writes are administrator-only on the server; reception is shown none.
  const canOperate = useAuth().user?.role === 'admin';

  const board = useLiveBoard(operationsKeys.queue, () => service.queue());
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [pending, setPending] = useState<Pending | null>(null);
  const [assigning, setAssigning] = useState<Assigning | null>(null);
  const [roomError, setRoomError] = useState(false);

  // This hospital's rooms: only an operator may read them (the route is admin-only).
  const rooms = useQuery({
    queryKey: roomKeys.filtered(null),
    queryFn: () => httpRoomsService.list(),
    enabled: canOperate,
  });
  const roomName = useMemo(() => {
    const names = new Map((rooms.data ?? []).map((room) => [room.id, room.name] as const));
    return (id: string | null) => (id === null ? undefined : names.get(id));
  }, [rooms.data]);
  const canAssign = canOperate && rooms.data !== undefined && rooms.data.length > 0;

  // A read sent before the write would put the old row back when it answers.
  const dropReadInFlight = () => queryClient.cancelQueries({ queryKey: operationsKeys.queue });

  const assign = useMutation({
    mutationFn: ({ entry, roomId }: Assigning) => service.assignRoom(entry.id, roomId),
    onSuccess: async (updated) => {
      await dropReadInFlight();
      queryClient.setQueryData<readonly LiveQueueEntry[]>(operationsKeys.queue, (current) =>
        (current ?? []).map((row) => (row.id === updated.id ? updated : row)),
      );
    },
  });

  const leave = useMutation({
    mutationFn: ({ kind, entry }: Pending) =>
      kind === 'advance' ? service.advance(entry.id) : service.remove(entry.id),
    onSuccess: async (_void, { entry }) => {
      await dropReadInFlight();
      queryClient.setQueryData<readonly LiveQueueEntry[]>(operationsKeys.queue, (current) =>
        (current ?? []).filter((row) => row.id !== entry.id),
      );
    },
  });

  const all = useMemo(() => board.rows ?? [], [board.rows]);
  const next = all[0];
  const averageWait =
    all.length === 0
      ? 0
      : Math.round(all.reduce((sum, row) => sum + row.waitingMinutes, 0) / all.length);
  const delayedCount = all.filter((row) => row.delayed).length;
  const priorityCount = all.filter((row) => row.priority !== 'routine').length;
  const rows = all.filter(
    (row) =>
      (filter === 'all' || row.priority === filter) &&
      matchesSearch(search, [row.ticket, row.patientName, row.patientMrn]),
  );

  const confirm = () => {
    const action = pending;
    if (action === null) return;
    leave.mutate(action, {
      onSuccess: () => {
        setPending(null);
        toast({
          variant: 'success',
          title: t(
            action.kind === 'advance' ? 'admin.queue.toast.advanced' : 'admin.queue.toast.removed',
            { ticket: action.entry.ticket },
          ),
        });
      },
      onError: (error) => {
        setPending(null);
        toast({
          variant: 'error',
          title: t('admin.queue.toast.failed', { ticket: action.entry.ticket }),
          description: adminRefusal(error),
        });
        // A refusal can mean someone else already moved this ticket.
        board.freshness.refresh();
      },
    });
  };

  const confirmAssign = () => {
    const action = assigning;
    if (action === null || assign.isPending) return;
    if (action.roomId === '') {
      setRoomError(true);
      return;
    }
    // The room the operator chose, named as it was offered: the list may be
    // re-read (and the room gone from it) before the answer arrives.
    const chosen = (rooms.data ?? []).find((room) => room.id === action.roomId)?.name;
    assign.mutate(action, {
      onSuccess: (updated) => {
        setAssigning(null);
        toast({
          variant: 'success',
          title:
            chosen === undefined
              ? t('admin.queue.toast.assignedUnnamed', { ticket: updated.ticket })
              : t('admin.queue.toast.assigned', { ticket: updated.ticket, room: chosen }),
        });
      },
      onError: (error) => {
        setAssigning(null);
        toast({
          variant: 'error',
          title: t('admin.queue.toast.failed', { ticket: action.entry.ticket }),
          description: adminRefusal(error),
        });
        // The room list or the ticket may have changed under us: read both again.
        board.freshness.refresh();
        void rooms.refetch();
      },
    });
  };

  return (
    <SectionShell
      slug="queue"
      toolbar={
        <>
          <SearchInput
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onClear={() => setSearch('')}
            aria-label={t('admin.queue.search.label')}
            placeholder={t('admin.queue.search.placeholder')}
            containerClassName="sm:w-72"
          />
          <Select
            options={[
              { value: 'all', label: t('admin.queue.filter.all') },
              { value: 'urgent', label: t(PRIORITY_KEY.urgent) },
              { value: 'priority', label: t(PRIORITY_KEY.priority) },
              { value: 'routine', label: t(PRIORITY_KEY.routine) },
            ]}
            value={filter}
            onChange={(value) => setFilter(value as Filter)}
            aria-label={t('admin.queue.filter.label')}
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
              label={t('admin.queue.stat.inQueue')}
              value={all.length}
              icon={ListOrdered}
              tone="primary"
            />
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.queue.stat.averageWait')}
              value={minutesLabel(t, averageWait)}
              icon={Timer}
              tone="info"
            />
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.queue.stat.delayed')}
              value={delayedCount}
              icon={AlertTriangle}
              tone="warning"
            />
            <StatisticCard
              layout="stacked"
              size="lg"
              labelVoice="overline"
              label={t('admin.queue.stat.priority')}
              value={priorityCount}
              icon={Flag}
              tone="error"
            />
          </div>

          {rows.length === 0 ? (
            <p className="rounded-surface border border-dashed border-border px-4 py-10 text-center text-body-sm text-text-secondary">
              {t(
                all.length === 0
                  ? 'admin.queue.empty.none'
                  : search.trim() === ''
                    ? 'admin.queue.empty.filtered'
                    : 'admin.board.empty.search',
              )}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {rows.map((entry) => (
                <li
                  key={entry.id}
                  className="flex flex-wrap items-center gap-4 rounded-surface border border-border bg-surface p-4"
                >
                  <span className="inline-flex h-9 min-w-9 items-center justify-center rounded-surface bg-surface-sunken px-2 text-body-sm font-semibold text-text-secondary tabular-nums">
                    {entry.ticket}
                  </span>
                  <div className="min-w-0 flex-1 basis-40">
                    <div className="truncate text-body-sm font-semibold text-text-primary">
                      {entry.patientName}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 text-caption text-text-secondary">
                      {entry.patientMrn === null ? null : (
                        <span>{t('admin.queue.mrn', { mrn: entry.patientMrn })}</span>
                      )}
                      <span>
                        {t('admin.queue.estimated', {
                          minutes: minutesLabel(t, entry.estimatedMinutes),
                        })}
                      </span>
                      {roomName(entry.roomId) === undefined ? null : (
                        <span>{t('admin.queue.room', { room: roomName(entry.roomId) ?? '' })}</span>
                      )}
                    </div>
                  </div>
                  <div className="text-end">
                    <Overline>{t('admin.queue.waiting')}</Overline>
                    <div className="text-body-sm font-semibold text-text-primary tabular-nums">
                      {waitingPhrase(t, entry.waitingMinutes)}
                    </div>
                  </div>
                  {entry.id === next?.id ? (
                    <Badge variant="info">{t('admin.queue.next')}</Badge>
                  ) : null}
                  {entry.delayed ? (
                    <Badge variant="warning">{t('admin.queue.delayed')}</Badge>
                  ) : null}
                  <Badge variant={QUEUE_PRIORITY_VARIANT[entry.priority]} dot>
                    {t(PRIORITY_KEY[entry.priority])}
                  </Badge>
                  {canOperate ? (
                    <div className="flex items-center gap-1">
                      {canAssign ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          leadingIcon={DoorOpen}
                          aria-label={t('admin.queue.assign.aria', { ticket: entry.ticket })}
                          onClick={() => {
                            assign.reset();
                            setRoomError(false);
                            setAssigning({ entry, roomId: entry.roomId ?? '' });
                          }}
                        >
                          {t('admin.queue.assign')}
                        </Button>
                      ) : null}
                      <Button
                        variant="secondary"
                        size="sm"
                        leadingIcon={CheckCheck}
                        aria-label={t('admin.queue.advance.aria', { ticket: entry.ticket })}
                        onClick={() => setPending({ kind: 'advance', entry })}
                      >
                        {t('admin.queue.advance')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        leadingIcon={X}
                        aria-label={t('admin.queue.remove.aria', { ticket: entry.ticket })}
                        onClick={() => setPending({ kind: 'remove', entry })}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </AsyncSection>

      <ConfirmationDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        onConfirm={confirm}
        title={t(
          pending?.kind === 'advance' ? 'admin.queue.advance.title' : 'admin.queue.remove.title',
          { ticket: pending?.entry.ticket ?? '' },
        )}
        description={t(
          pending?.kind === 'advance'
            ? 'admin.queue.advance.description'
            : 'admin.queue.remove.description',
        )}
        confirmLabel={t(
          pending?.kind === 'advance'
            ? 'admin.queue.advance.confirm'
            : 'admin.queue.remove.confirm',
        )}
        tone={pending?.kind === 'advance' ? 'primary' : 'destructive'}
        loading={leave.isPending}
      />

      <ConfirmationDialog
        open={assigning !== null}
        onClose={() => setAssigning(null)}
        onConfirm={confirmAssign}
        title={t('admin.queue.assign.title', { ticket: assigning?.entry.ticket ?? '' })}
        description={t('admin.queue.assign.description')}
        confirmLabel={t('admin.queue.assign.confirm')}
        tone="primary"
        loading={assign.isPending}
      >
        <Select
          label={t('admin.queue.assign.room')}
          placeholder={t('admin.queue.assign.choose')}
          options={(rooms.data ?? []).map((room) => ({
            value: room.id,
            label: `${room.name} · ${t(ROOM_STATUS_KEY[room.status])}`,
          }))}
          value={assigning?.roomId ?? ''}
          onChange={(value) => {
            setRoomError(false);
            setAssigning((current) => (current === null ? null : { ...current, roomId: value }));
          }}
          error={roomError ? t('admin.queue.assign.required') : undefined}
        />
      </ConfirmationDialog>
    </SectionShell>
  );
}
