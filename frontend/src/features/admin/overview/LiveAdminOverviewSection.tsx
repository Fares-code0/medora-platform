import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ClipboardList, Info } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Badge } from '@/components/ui';
import { useT, type MessageKey } from '@/i18n';

import { useOversightDocument } from '../appointments/api/useOversightQueries';
import { oversightKeys, oversightService } from '../communications/live/oversight-service';
import { AsyncSection, Panel } from '../components/primitives';
import { SectionShell } from '../components/SectionShell';
import { useDoctorsDocument } from '../doctors/api/useDoctorsQueries';

import { deriveActionQueue } from './overview';
import type { ActionQueueKind } from './overview.types';

/**
 * The Administrator Overview, live: the work waiting on a platform
 * administrator, counted from the three live documents it can act on (doctor
 * verifications and licences, appointment oversight, conversation safety
 * flags). The same `deriveActionQueue` the demo dashboard uses, so a row and
 * the screen it opens cannot disagree.
 *
 * What it deliberately leaves out, and says so:
 *
 * - **Hospital figures** (today's patients, appointments, queue, waiting room):
 *   `GET /administration/overview` counts rows that the database hides from
 *   platform scope, so it would answer zeros. Not called. Dependency: a
 *   hospital-scoped session or a platform-wide aggregate endpoint.
 * - **Patient account issues** (the `patient-flags` row): the platform has no
 *   patient roster (`/admin/patients` is Blocked).
 * - **Platform telemetry, service health and the live user count**: the demo
 *   dashboard's signals are generated; no API serves them.
 */

const ROW_KEY: Partial<Record<ActionQueueKind, MessageKey>> = {
  verifications: 'admin.overviewLive.row.verifications',
  'licence-expiries': 'admin.overviewLive.row.licence',
  'stuck-appointments': 'admin.overviewLive.row.stuck',
  'flagged-communications': 'admin.overviewLive.row.flags',
};

export function LiveAdminOverviewSection() {
  const t = useT();
  const doctors = useDoctorsDocument();
  const oversight = useOversightDocument();
  // The open-flag count is the server's own total for `GET /admin/message-flags?status=open`.
  const communications = useQuery({
    queryKey: oversightKeys.flags('open', 1),
    queryFn: () => oversightService.listFlags('open', 1),
  });

  const sources = [doctors, oversight, communications];
  const isLoading = sources.some((source) => source.isLoading);
  const failed = sources.find((source) => source.isError);

  // One clock for every row, as the demo dashboard does.
  const rows = deriveActionQueue(
    doctors.data?.doctors ?? [],
    [],
    oversight.data?.appointments ?? [],
    Date.now(),
  )
    .filter((row) => ROW_KEY[row.kind] !== undefined)
    .map((row) =>
      row.kind === 'flagged-communications'
        ? { ...row, count: communications.data?.totalItems ?? 0 }
        : row,
    );

  return (
    <SectionShell slug="overview">
      <div className="flex flex-col gap-4">
        <Panel
          title={t('admin.overviewLive.work.title')}
          description={t('admin.overviewLive.work.description')}
          icon={ClipboardList}
          tone="warning"
          bodyClassName={failed === undefined ? 'p-0' : undefined}
        >
          <AsyncSection
            isLoading={isLoading}
            isError={failed !== undefined}
            error={failed?.error}
            onRetry={() => sources.forEach((source) => void source.refetch())}
          >
            <ul className="flex flex-col divide-y divide-border">
              {rows.map((row) => {
                const key = ROW_KEY[row.kind];
                if (key === undefined) return null;
                return (
                  <li key={row.kind}>
                    <Link
                      to={row.to}
                      className="flex items-center gap-3 px-5 py-3 transition-colors duration-fast hover:bg-surface-sunken focus-visible:bg-surface-sunken"
                    >
                      <Badge variant={row.count === 0 ? 'neutral' : 'warning'}>
                        <span className="tabular-nums">{row.count}</span>
                      </Badge>
                      <span className="min-w-0 flex-1 truncate text-body-sm text-text-primary">
                        {t(key)}
                      </span>
                      <ArrowRight
                        aria-hidden="true"
                        className="h-4 w-4 text-text-secondary rtl:rotate-180"
                      />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </AsyncSection>
        </Panel>

        <Panel title={t('admin.overviewLive.hospital.title')} icon={Info} tone="info">
          <div className="flex flex-col gap-2 text-body-sm text-text-secondary">
            <p>{t('admin.overviewLive.hospital.body')}</p>
            <p>{t('admin.overviewLive.patients.body')}</p>
          </div>
        </Panel>
      </div>
    </SectionShell>
  );
}
