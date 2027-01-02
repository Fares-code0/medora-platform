import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ArrowRight, ClipboardList, Info, RotateCw } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Skeleton } from '@/components/feedback';
import { Button } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';
import { cn } from '@/utils/cn';

import { oversightKeys, oversightService } from '../communications/live/oversight-service';
import { Panel } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { useDoctorsDocument } from '../doctors/api/useDoctorsQueries';
import { loadFailureDescription } from '../refusal';

import { deriveActionQueue } from './overview';
import type { ActionQueueKind } from './overview.types';

/**
 * The Administrator Overview, live: the work waiting on a platform
 * administrator, counted from the two live sources the platform tier may read
 * (`GET /doctors`: verifications and licences; `GET /admin/message-flags`:
 * open safety flags). The roster rows use the same `deriveActionQueue` as the
 * demo dashboard, so a row and the screen it opens cannot disagree.
 *
 * Each row stands on its own source: one that fails says so, with a Retry,
 * and never shows a zero or takes the other rows down with it.
 *
 * What it deliberately leaves out, and says so:
 *
 * - **Stuck appointments**: `GET /admin/appointments` is a hospital function
 *   and answers a Platform Admin with 403 `hospital_scope_required`
 *   (`appointment-oversight.service.ts`). Not called.
 * - **Hospital figures** (today's patients, appointments, queue, waiting room):
 *   `GET /administration/overview` answers each of them as not available,
 *   because no read across hospitals is approved (#536). Not called.
 *   Dependency: a hospital-scoped session or an approved platform-wide read.
 * - **Patient account issues** (the `patient-flags` row): the platform has no
 *   patient roster (`/admin/patients` is Blocked).
 * - **Platform telemetry, service health and the live user count**: the demo
 *   dashboard's signals are generated; no API serves them.
 */

type Source = 'doctors' | 'flags';

const ROWS: Partial<Record<ActionQueueKind, { label: MessageKey; source: Source }>> = {
  verifications: { label: 'admin.overviewLive.row.verifications', source: 'doctors' },
  'licence-expiries': { label: 'admin.overviewLive.row.licence', source: 'doctors' },
  'flagged-communications': { label: 'admin.overviewLive.row.flags', source: 'flags' },
};

export function LiveAdminOverviewSection() {
  const t = useT();
  const doctors = useDoctorsDocument();
  // The open-flag count is the server's own total for `GET /admin/message-flags?status=open`.
  const flags = useQuery({
    queryKey: oversightKeys.flags('open', 1),
    queryFn: () => oversightService.listFlags('open', 1),
  });
  const sources = { doctors, flags } as const;

  // One clock for every row, as the demo dashboard does.
  const queue = deriveActionQueue(doctors.data?.doctors ?? [], [], [], Date.now());
  const countOf = (row: (typeof queue)[number]) =>
    ROWS[row.kind]?.source === 'flags' ? flags.data?.totalItems : row.count;
  // Work that is waiting comes first. Only once both sources have settled, so
  // no row moves under a pointer while the other is still loading; a source
  // that failed keeps its place among the work, because nobody knows it is zero.
  const settled = !doctors.isLoading && !flags.isLoading;
  const isClear = (row: (typeof queue)[number]) => countOf(row) === 0;
  const ordered = settled
    ? [...queue.filter((row) => !isClear(row)), ...queue.filter(isClear)]
    : queue;

  return (
    <SectionShell slug="overview">
      <div className="flex flex-col gap-4">
        <Panel
          title={t('admin.overviewLive.work.title')}
          description={t('admin.overviewLive.work.basis')}
          icon={ClipboardList}
          tone="warning"
          bodyClassName="p-0"
        >
          <ul className="flex flex-col divide-y divide-border">
            {ordered.map((row) => {
              const meta = ROWS[row.kind];
              if (meta === undefined) return null;
              const source = sources[meta.source];
              return (
                <WorkRow
                  key={row.kind}
                  label={t(meta.label)}
                  to={row.to}
                  count={countOf(row)}
                  isLoading={source.isLoading}
                  error={source.isError ? source.error : null}
                  isRetrying={source.isFetching}
                  onRetry={() => void source.refetch()}
                />
              );
            })}
          </ul>
        </Panel>

        <Panel title={t('admin.overviewLive.hospital.title')} icon={Info} tone="info">
          <div className="flex flex-col gap-2 text-body-sm text-text-secondary">
            <p>{t('admin.overviewLive.hospital.body')}</p>
            <p>{t('admin.overviewLive.appointments.body')}</p>
            <p>{t('admin.overviewLive.patients.body')}</p>
          </div>
        </Panel>
      </div>
    </SectionShell>
  );
}

/** One count and the screen it opens; or that the count is loading or unavailable. */
function WorkRow({
  label,
  to,
  count,
  isLoading,
  error,
  isRetrying,
  onRetry,
}: {
  label: string;
  to: string;
  count: number | undefined;
  isLoading: boolean;
  error: Error | null;
  isRetrying: boolean;
  onRetry: () => void;
}) {
  const t = useT();

  if (error !== null) {
    return (
      <li className="flex flex-wrap items-center gap-3 px-5 py-3">
        <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-error" />
        <div role="alert" className="min-w-0 flex-1 text-body-sm">
          <p className="text-text-primary">{label}</p>
          <p className="text-caption text-text-secondary">
            {loadFailureDescription(error) ?? t('admin.overviewLive.row.failed')}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          leadingIcon={RotateCw}
          loading={isRetrying}
          onClick={onRetry}
          aria-label={t('admin.overviewLive.row.retry', { label })}
        >
          {t('ui.retry')}
        </Button>
      </li>
    );
  }

  if (isLoading || count === undefined) {
    return (
      <li aria-busy="true" className="flex items-center gap-3 px-5 py-3">
        <Skeleton className="h-9 w-9 rounded-surface" />
        <span className="min-w-0 flex-1 truncate text-body-sm text-text-primary">{label}</span>
      </li>
    );
  }

  return (
    <li>
      <Link
        to={to}
        className="flex items-center gap-3 px-5 py-3 transition-colors duration-fast hover:bg-surface-sunken focus-visible:bg-surface-sunken"
      >
        <span
          className={cn(
            'inline-flex h-9 min-w-9 shrink-0 items-center justify-center rounded-surface px-2 text-h3 font-bold tabular-nums',
            count === 0
              ? 'bg-surface-sunken text-text-secondary'
              : 'bg-warning-subtle text-warning',
          )}
        >
          {count}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 text-body-sm',
            count === 0 ? 'text-text-secondary' : 'font-medium text-text-primary',
          )}
        >
          {label}
        </span>
        <ArrowRight aria-hidden="true" className="h-4 w-4 text-text-secondary rtl:rotate-180" />
      </Link>
    </li>
  );
}
