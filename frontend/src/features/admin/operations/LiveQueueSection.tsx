import { useMemo, useState } from 'react';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCheck, Flag, ListOrdered, Timer, X } from 'lucide-react';

import { useAuth, useToast } from '@/app/providers';
import { StatisticCard } from '@/components/patterns';
import { Badge, Button, ConfirmationDialog, Select } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { QUEUE_PRIORITY_VARIANT } from '../administration.meta';
import { AsyncSection, Overline } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { adminRefusal } from '../refusal';

import { minutesLabel, waitingPhrase } from './format';
import {
  httpOperationsService as service,
  operationsKeys,
  type LiveQueueEntry,
  type QueuePriority,
} from './operations';

/**
 * The hospital queue, live: `GET /administration/queue` for admin and
 * reception, and, for an admin session only, the two writes the server offers
 * for a queue row (`advance`, `remove`). Hospital-scoped on the server: see
 * `operations.ts`.
 *
 * Reception reads the board and is shown no control the server would refuse
 * (the writes are `@Roles('admin')`). Each write sits behind a confirmation and
 * is the server's call: a refusal is reported in its own words and the board is
 * re-read, so a second attempt is not a blind retry. There is no assign-room
 * here: it needs a room list this screen does not own.
 */

const PRIORITY_KEY: Record<QueuePriority, MessageKey> = {
  routine: 'admin.clinic.queuePriority.routine',
  priority: 'admin.clinic.queuePriority.priority',
  urgent: 'admin.clinic.queuePriority.urgent',
};

type Filter = 'all' | QueuePriority;
type Pending = { readonly kind: 'advance' | 'remove'; readonly entry: LiveQueueEntry };

export function LiveQueueSection() {
  const t = useT();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  // The writes are administrator-only on the server; reception is shown none.
  const canOperate = useAuth().user?.role === 'admin';

  const query = useQuery({ queryKey: operationsKeys.queue, queryFn: () => service.queue() });
  const [filter, setFilter] = useState<Filter>('all');
  const [pending, setPending] = useState<Pending | null>(null);

  const leave = useMutation({
    mutationFn: ({ kind, entry }: Pending) =>
      kind === 'advance' ? service.advance(entry.id) : service.remove(entry.id),
    onSuccess: (_void, { entry }) =>
      queryClient.setQueryData<readonly LiveQueueEntry[]>(operationsKeys.queue, (current) =>
        (current ?? []).filter((row) => row.id !== entry.id),
      ),
  });

  const all = useMemo(() => query.data ?? [], [query.data]);
  const next = all[0];
  const averageWait =
    all.length === 0
      ? 0
      : Math.round(all.reduce((sum, row) => sum + row.waitingMinutes, 0) / all.length);
  const delayedCount = all.filter((row) => row.delayed).length;
  const priorityCount = all.filter((row) => row.priority !== 'routine').length;
  const rows = all.filter((row) => filter === 'all' || row.priority === filter);

  const confirm = () => {
    const action = pending;
    if (action === null) return;
    leave.mutate(action, {
      onSuccess: () => {
        setPending(null);
        toast({
          variant: 'success',
          title: t(
            action.kind === 'advance'
              ? 'admin.queue.toast.advanced'
              : 'admin.queue.toast.removed',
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
        void query.refetch();
      },
    });
  };

  return (
    <SectionShell
      slug="queue"
      toolbar={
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
      }
    >
      <AsyncSection
        isLoading={query.isLoading}
        isError={query.isError}
        error={query.error}
        onRetry={() => void query.refetch()}
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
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
              {t(all.length === 0 ? 'admin.queue.empty.none' : 'admin.queue.empty.filtered')}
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
                    </div>
                  </div>
                  <div className="text-end">
                    <Overline>{t('admin.queue.waiting')}</Overline>
                    <div className="text-body-sm font-semibold text-text-primary tabular-nums">
                      {waitingPhrase(t, entry.waitingMinutes)}
                    </div>
                  </div>
                  {entry.id === next?.id ? <Badge variant="info">{t('admin.queue.next')}</Badge> : null}
                  {entry.delayed ? <Badge variant="warning">{t('admin.queue.delayed')}</Badge> : null}
                  <Badge variant={QUEUE_PRIORITY_VARIANT[entry.priority]} dot>
                    {t(PRIORITY_KEY[entry.priority])}
                  </Badge>
                  {canOperate ? (
                    <div className="flex items-center gap-1">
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
          pending?.kind === 'advance' ? 'admin.queue.advance.confirm' : 'admin.queue.remove.confirm',
        )}
        tone={pending?.kind === 'advance' ? 'primary' : 'destructive'}
        loading={leave.isPending}
      />
    </SectionShell>
  );
}
