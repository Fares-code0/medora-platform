import { useDeferredValue, useState } from 'react';

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';

import { EmptyState } from '@/components/feedback';
import { Badge, Button, Drawer, Input, Select, type BadgeVariant } from '@/components/ui';
import { formatDateTime, formatNumber, useT, type MessageKey } from '@/i18n';

import { AsyncSection, Panel } from '../../components/primitives';
import { SectionShell } from '../../components/SectionShell';

import {
  AUDIT_ACTOR_ROLES,
  AUDIT_CATEGORIES,
  AUDIT_SEVERITIES,
  EMPTY_AUDIT_FILTERS,
  auditKeys,
  auditService,
  type AuditCategory,
  type AuditEvent,
  type AuditFilters,
  type AuditSeverity,
} from './audit-service';

/**
 * System Logs in a live build — the audit ledger (API §14.1–§14.2).
 *
 * Read-only: filters narrow the server's query (never a page already
 * loaded), "Load more" walks the keyset cursor, the counts come from the
 * server's pivot over the whole filtered set, and a row opens the event's
 * full payload and its correlated events. The export (§14.3) answers a file
 * rather than JSON, which this client's transport does not read yet, so it is
 * not offered here.
 *
 * ── Two mounts, one screen (#120) ───────────────────────────────────
 *
 * The platform tier mounts it at `/admin/logs`, the Hospital Admin workspace
 * at `/hospital-admin/audit`. The requests are the same: `GET /audit-events`
 * and `/:eventId` are `@HospitalScope()`, and the SERVER confines a Hospital
 * Admin to its own hospital's events (another hospital's event answers 404).
 * The client sends no hospital of its own.
 */

const CATEGORY_LABEL: Record<AuditCategory, MessageKey> = {
  authentication: 'admin.audit.category.authentication',
  security: 'admin.audit.category.security',
  user_action: 'admin.audit.category.userAction',
  admin_activity: 'admin.audit.category.adminActivity',
  system: 'admin.audit.category.system',
};

const SEVERITY_LABEL: Record<AuditSeverity, MessageKey> = {
  info: 'admin.audit.severity.info',
  warning: 'admin.audit.severity.warning',
  critical: 'admin.audit.severity.critical',
};

const SEVERITY_VARIANT: Record<AuditSeverity, BadgeVariant> = {
  info: 'neutral',
  warning: 'warning',
  critical: 'error',
};

function oneOf<T extends string>(allowed: readonly T[], value: string): T | 'all' {
  return (allowed as readonly string[]).includes(value) ? (value as T) : 'all';
}

export function LiveSystemLogsSection() {
  const t = useT();
  const [draft, setDraft] = useState<AuditFilters>(EMPTY_AUDIT_FILTERS);
  // The free-text filter queries the server; deferring it keeps typing from
  // issuing a request per keystroke.
  const filters = useDeferredValue(draft);
  const [selected, setSelected] = useState<string | null>(null);

  const query = useInfiniteQuery({
    queryKey: auditKeys.list(filters),
    queryFn: ({ pageParam }) => auditService.list(filters, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });

  const first = query.data?.pages[0];
  const events = query.data?.pages.flatMap((page) => page.items) ?? [];
  const all = t('admin.audit.filter.all');

  return (
    <SectionShell slug="logs">
      <div className="flex flex-col gap-4">
        <Panel
          title={t('admin.audit.filters')}
          icon={ScrollText}
          description={
            first === undefined
              ? undefined
              : t('admin.audit.retention', { days: formatNumber(first.retentionDays) })
          }
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Input
              label={t('admin.audit.filter.search')}
              helperText={t('admin.audit.filter.searchHelp')}
              value={draft.q}
              onChange={(event) => setDraft({ ...draft, q: event.target.value })}
            />
            <Select
              label={t('admin.audit.filter.category')}
              options={[
                { value: 'all', label: all },
                ...AUDIT_CATEGORIES.map((value) => ({ value, label: t(CATEGORY_LABEL[value]) })),
              ]}
              value={draft.category}
              onChange={(value) => setDraft({ ...draft, category: oneOf(AUDIT_CATEGORIES, value) })}
            />
            <Select
              label={t('admin.audit.filter.severity')}
              options={[
                { value: 'all', label: all },
                ...AUDIT_SEVERITIES.map((value) => ({ value, label: t(SEVERITY_LABEL[value]) })),
              ]}
              value={draft.severity}
              onChange={(value) => setDraft({ ...draft, severity: oneOf(AUDIT_SEVERITIES, value) })}
            />
            <Select
              label={t('admin.audit.filter.actorRole')}
              options={[
                { value: 'all', label: all },
                ...AUDIT_ACTOR_ROLES.map((value) => ({ value, label: value })),
              ]}
              value={draft.actorRole}
              onChange={(value) =>
                setDraft({ ...draft, actorRole: oneOf(AUDIT_ACTOR_ROLES, value) })
              }
            />
            <Input
              type="datetime-local"
              label={t('admin.audit.filter.from')}
              value={draft.from}
              onChange={(event) => setDraft({ ...draft, from: event.target.value })}
            />
            <Input
              type="datetime-local"
              label={t('admin.audit.filter.to')}
              value={draft.to}
              onChange={(event) => setDraft({ ...draft, to: event.target.value })}
            />
          </div>
          <div className="mt-3">
            <Button size="sm" variant="ghost" onClick={() => setDraft(EMPTY_AUDIT_FILTERS)}>
              {t('admin.audit.filter.clear')}
            </Button>
          </div>
        </Panel>

        <AsyncSection
          isLoading={query.isLoading}
          isError={query.isError}
          error={query.error}
          onRetry={() => void query.refetch()}
        >
          {first?.pivot ? (
            <div className="flex flex-wrap gap-2" aria-label={t('admin.audit.pivot')}>
              {AUDIT_SEVERITIES.map((severity) => (
                <Badge key={severity} variant={SEVERITY_VARIANT[severity]}>
                  {t(SEVERITY_LABEL[severity])}:{' '}
                  {formatNumber(first.pivot?.bySeverity[severity] ?? 0)}
                </Badge>
              ))}
              {AUDIT_CATEGORIES.map((category) => (
                <Badge key={category} variant="neutral">
                  {t(CATEGORY_LABEL[category])}:{' '}
                  {formatNumber(first.pivot?.byCategory[category] ?? 0)}
                </Badge>
              ))}
            </div>
          ) : null}
          <Panel title={t('admin.audit.events')} icon={ScrollText}>
            {events.length === 0 ? (
              <EmptyState
                title={t('admin.audit.empty')}
                description={t('admin.audit.emptyBody')}
                headingLevel="h3"
              />
            ) : (
              <>
                <div className="overflow-x-auto">
                  <table className="w-full text-body-sm">
                    <thead>
                      <tr className="text-caption text-text-secondary">
                        <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                          {t('admin.audit.col.time')}
                        </th>
                        <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                          {t('admin.audit.col.severity')}
                        </th>
                        <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                          {t('admin.audit.col.event')}
                        </th>
                        <th scope="col" className="py-1.5 pe-3 text-start font-medium">
                          {t('admin.audit.col.summary')}
                        </th>
                        <th scope="col" className="py-1.5 text-start font-medium">
                          {t('admin.audit.col.actor')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.map((event) => (
                        <EventRow key={event.id} event={event} onOpen={setSelected} />
                      ))}
                    </tbody>
                  </table>
                </div>
                {query.hasNextPage ? (
                  <div className="mt-3 flex justify-center">
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={query.isFetchingNextPage}
                      onClick={() => void query.fetchNextPage()}
                    >
                      {t('admin.audit.loadMore')}
                    </Button>
                  </div>
                ) : null}
              </>
            )}
          </Panel>
        </AsyncSection>
      </div>
      <EventDrawer eventId={selected} onClose={() => setSelected(null)} />
    </SectionShell>
  );
}

function EventRow({ event, onOpen }: { event: AuditEvent; onOpen: (id: string) => void }) {
  const t = useT();
  return (
    <tr className="border-t border-border">
      <td className="whitespace-nowrap py-1.5 pe-3">{formatDateTime(event.occurredAt)}</td>
      <td className="py-1.5 pe-3">
        <Badge variant={SEVERITY_VARIANT[event.severity]}>
          {t(SEVERITY_LABEL[event.severity])}
        </Badge>
      </td>
      <td className="py-1.5 pe-3">
        <button
          type="button"
          className="font-mono text-primary hover:underline"
          dir="ltr"
          onClick={() => onOpen(event.id)}
        >
          {event.eventType}
        </button>
        <span className="block text-caption text-text-secondary">
          {t(CATEGORY_LABEL[event.category])}
        </span>
      </td>
      <td className="py-1.5 pe-3 text-text-primary">{event.summary}</td>
      <td className="py-1.5 font-mono text-caption text-text-secondary" dir="ltr">
        {event.actorRole ?? '—'} · {event.actorId?.slice(0, 8) ?? '—'}
      </td>
    </tr>
  );
}

function EventDrawer({ eventId, onClose }: { eventId: string | null; onClose: () => void }) {
  const t = useT();
  const detail = useQuery({
    queryKey: auditKeys.detail(eventId ?? ''),
    queryFn: () => auditService.detail(eventId ?? ''),
    enabled: eventId !== null,
  });

  return (
    <Drawer open={eventId !== null} onClose={onClose} title={t('admin.audit.detail')} size="lg">
      <AsyncSection
        isLoading={detail.isLoading}
        isError={detail.isError}
        error={detail.error}
        onRetry={() => void detail.refetch()}
      >
        {detail.data ? (
          <div className="flex flex-col gap-4 text-body-sm">
            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  ['admin.audit.col.time', formatDateTime(detail.data.occurredAt)],
                  ['admin.audit.col.event', detail.data.eventType],
                  [
                    'admin.audit.col.actor',
                    `${detail.data.actorRole ?? '—'} · ${detail.data.actorId ?? '—'}`,
                  ],
                  ['admin.audit.detail.target', detail.data.target ?? '—'],
                  ['admin.audit.detail.ip', detail.data.ipAddress ?? '—'],
                  ['admin.audit.detail.device', detail.data.device ?? '—'],
                  ['admin.audit.detail.session', detail.data.sessionId ?? '—'],
                  ['admin.audit.detail.incident', detail.data.incidentRef ?? '—'],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-caption text-text-secondary">{t(label)}</dt>
                  <dd className="break-all text-text-primary" dir="auto">
                    {value}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="text-text-primary">{detail.data.summary}</p>
            <div>
              <p className="mb-1 text-caption font-semibold text-text-secondary">
                {t('admin.audit.detail.payload')}
              </p>
              <pre
                className="max-h-72 overflow-auto rounded-surface bg-surface-sunken p-2 font-mono text-caption"
                dir="ltr"
              >
                {JSON.stringify(detail.data.payload, null, 2)}
              </pre>
            </div>
            <div>
              <p className="mb-1 text-caption font-semibold text-text-secondary">
                {t('admin.audit.detail.correlated')}
              </p>
              {detail.data.correlated.length === 0 ? (
                <p className="text-text-secondary">{t('admin.audit.detail.noCorrelated')}</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border">
                  {detail.data.correlated.map((event) => (
                    <li key={event.id} className="py-1.5">
                      <span className="font-mono" dir="ltr">
                        {event.eventType}
                      </span>{' '}
                      · {formatDateTime(event.occurredAt)} · {event.summary}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : null}
      </AsyncSection>
    </Drawer>
  );
}
