import { useQuery } from '@tanstack/react-query';
import { Activity, AlertTriangle, Server } from 'lucide-react';

import { Alert, EmptyState } from '@/components/feedback';
import { Badge, type BadgeVariant } from '@/components/ui';
import { formatDateTime, formatNumber, useT, type MessageKey } from '@/i18n';

import { AsyncSection, Panel } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';

import {
  jobsKeys,
  jobsService,
  type DeadLetter,
  type JobsOverview,
  type QueueHealth,
  type QueueReason,
  type QueueStatus,
} from './jobs';

/**
 * Background jobs (#137): three areas that fail independently and must not
 * be read as one.
 *
 * 1. **This instance** — the counters of the process that answered.
 * 2. **Queue and broker** — the broker as observed now. "Broker
 *    unavailable" is an infrastructure state the API *reported* (a 200);
 *    an API that could not be reached at all is the ordinary error state
 *    of `AsyncSection` instead, with Retry.
 * 3. **Durable failed jobs** — the dead letters in PostgreSQL, the same on
 *    every replica.
 */

const STATUS_VARIANT: Record<QueueStatus, BadgeVariant> = {
  ok: 'success',
  degraded: 'warning',
  unavailable: 'error',
  not_applicable: 'neutral',
};

const STATUS_LABEL: Record<QueueStatus, MessageKey> = {
  ok: 'admin.jobs.queue.status.ok',
  degraded: 'admin.jobs.queue.status.degraded',
  unavailable: 'admin.jobs.queue.status.unavailable',
  not_applicable: 'admin.jobs.queue.status.notApplicable',
};

const REASON_LABEL: Record<QueueReason, MessageKey> = {
  broker_unreachable: 'admin.jobs.queue.reason.brokerUnreachable',
  counts_unavailable: 'admin.jobs.queue.reason.countsUnavailable',
  no_workers: 'admin.jobs.queue.reason.noWorkers',
  backlog: 'admin.jobs.queue.reason.backlog',
};

export function JobsSection() {
  const overview = useQuery({
    queryKey: jobsKeys.overview,
    queryFn: () => jobsService.overview(),
    refetchInterval: 30_000,
  });
  const deadLetters = useQuery({
    queryKey: jobsKeys.deadLetters,
    queryFn: () => jobsService.deadLetters(),
  });

  return (
    <SectionShell slug="jobs">
      <div className="flex flex-col gap-4">
        <AsyncSection
          isLoading={overview.isLoading}
          isError={overview.isError}
          error={overview.error}
          onRetry={() => void overview.refetch()}
        >
          {overview.data ? (
            <>
              <ProcessPanel overview={overview.data} />
              <QueuePanel queue={overview.data.queue} />
            </>
          ) : null}
        </AsyncSection>
        <AsyncSection
          isLoading={deadLetters.isLoading}
          isError={deadLetters.isError}
          error={deadLetters.error}
          onRetry={() => void deadLetters.refetch()}
        >
          <DeadLettersPanel entries={deadLetters.data ?? []} />
        </AsyncSection>
      </div>
    </SectionShell>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption text-text-secondary">{label}</dt>
      <dd className="text-body-sm font-semibold text-text-primary">{value}</dd>
    </div>
  );
}

function ProcessPanel({ overview }: { overview: JobsOverview }) {
  const t = useT();

  return (
    <Panel
      title={t('admin.jobs.process.title')}
      description={t('admin.jobs.process.description')}
      icon={Activity}
      tone="info"
    >
      <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Fact label={t('admin.jobs.driver')} value={overview.driver} />
        <Fact
          label={t('admin.jobs.process.firing')}
          value={t(
            overview.enabled ? 'admin.jobs.process.firingOn' : 'admin.jobs.process.firingOff',
          )}
        />
      </dl>
      <div className="overflow-x-auto">
        <table className="w-full text-body-sm">
          <thead>
            <tr className="text-start text-caption text-text-secondary">
              <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                {t('admin.jobs.process.job')}
              </th>
              <th scope="col" className="py-1.5 pe-3 text-end font-medium">
                {t('admin.jobs.process.started')}
              </th>
              <th scope="col" className="py-1.5 pe-3 text-end font-medium">
                {t('admin.jobs.process.succeeded')}
              </th>
              <th scope="col" className="py-1.5 pe-3 text-end font-medium">
                {t('admin.jobs.process.failedAttempts')}
              </th>
              <th scope="col" className="py-1.5 text-end font-medium">
                {t('admin.jobs.process.deadLettered')}
              </th>
            </tr>
          </thead>
          <tbody>
            {overview.jobs.map((job) => (
              <tr key={job.name} className="border-t border-border">
                <td className="py-1.5 pe-3 font-mono text-text-primary" dir="ltr">
                  {job.name}
                </td>
                <td className="py-1.5 pe-3 text-end">{formatNumber(job.started)}</td>
                <td className="py-1.5 pe-3 text-end">{formatNumber(job.succeeded)}</td>
                <td className="py-1.5 pe-3 text-end">{formatNumber(job.failedAttempts)}</td>
                <td className="py-1.5 text-end">{formatNumber(job.deadLettered)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function QueuePanel({ queue }: { queue: QueueHealth }) {
  const t = useT();
  const unknown = t('admin.jobs.unknown');
  const count = (value: number | undefined) =>
    value === undefined ? unknown : formatNumber(value);

  return (
    <Panel
      title={t('admin.jobs.queue.title')}
      description={t('admin.jobs.queue.description')}
      icon={Server}
      tone={queue.status === 'unavailable' ? 'error' : 'primary'}
      action={
        <Badge variant={STATUS_VARIANT[queue.status]} dot>
          {t(STATUS_LABEL[queue.status])}
        </Badge>
      }
    >
      {queue.status === 'unavailable' ? (
        <Alert variant="warning" title={t('admin.jobs.queue.unavailable.title')} className="mb-4">
          {t('admin.jobs.queue.unavailable.body')}
        </Alert>
      ) : null}
      {queue.status === 'not_applicable' ? (
        <p className="text-body-sm text-text-secondary">{t('admin.jobs.queue.notApplicable')}</p>
      ) : (
        <>
          {queue.status === 'degraded' && queue.reasons.length > 0 ? (
            <ul className="mb-4 list-disc ps-5 text-body-sm text-text-secondary">
              {queue.reasons.map((reason) => (
                <li key={reason}>{t(REASON_LABEL[reason])}</li>
              ))}
            </ul>
          ) : null}
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Fact label={t('admin.jobs.driver')} value={queue.driver} />
            <Fact
              label={t('admin.jobs.queue.workers')}
              value={queue.workers === null ? unknown : formatNumber(queue.workers)}
            />
            <Fact
              label={t('admin.jobs.queue.latency')}
              value={
                queue.brokerLatencyMs === null
                  ? unknown
                  : t('admin.jobs.queue.ms', { value: formatNumber(queue.brokerLatencyMs) })
              }
            />
            <Fact
              label={t('admin.jobs.queue.oldestWaiting')}
              value={
                queue.oldestWaitingAgeMs === null
                  ? t('admin.jobs.queue.none')
                  : t('admin.jobs.queue.seconds', {
                      value: formatNumber(Math.round(queue.oldestWaitingAgeMs / 1000)),
                    })
              }
            />
            <Fact label={t('admin.jobs.queue.waiting')} value={count(queue.counts?.waiting)} />
            <Fact label={t('admin.jobs.queue.active')} value={count(queue.counts?.active)} />
            <Fact label={t('admin.jobs.queue.delayed')} value={count(queue.counts?.delayed)} />
            <Fact label={t('admin.jobs.queue.failed')} value={count(queue.counts?.failed)} />
          </dl>
        </>
      )}
    </Panel>
  );
}

function DeadLettersPanel({ entries }: { entries: readonly DeadLetter[] }) {
  const t = useT();

  return (
    <Panel
      title={t('admin.jobs.deadLetters.title')}
      description={t('admin.jobs.deadLetters.description')}
      icon={AlertTriangle}
      tone="warning"
    >
      {entries.length === 0 ? (
        <EmptyState title={t('admin.jobs.deadLetters.empty')} headingLevel="h3" />
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-0.5 py-2 text-body-sm">
              <span className="font-mono text-text-primary" dir="ltr">
                {entry.job}
              </span>
              <span className="text-caption text-text-secondary">
                {t('admin.jobs.deadLetters.meta', {
                  time: formatDateTime(entry.failedAt),
                  attempts: formatNumber(entry.attempts),
                })}
              </span>
              <span className="font-mono text-caption text-text-secondary" dir="ltr">
                {entry.error} · {entry.correlationId}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
