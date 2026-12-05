import { apiClient } from '@/api/client';
import {
  asRecord,
  malformedResponse,
  readArray,
  readBoolean,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readString,
} from '@/api/http';

/**
 * The audit ledger over HTTP — API §14.1–§14.2
 * (`backend/src/modules/audit/controllers/audit.controller.ts`), guarded by
 * `can:logs.view` and hospital-scoped server-side (a Hospital Admin sees
 * their hospital's events; another hospital's event id answers 404).
 *
 * Read-only for everyone: there is no route that changes an event. The list
 * is keyset-paginated (`cursor` → `nextCursor`, absent on the last page),
 * the first page carries the `pivot` (counts by category and severity over
 * the whole filtered set, never the page), and `meta.retentionDays` says how
 * far back the ledger reaches — so an empty answer for last year can be told
 * apart from a deleted one.
 */

export const AUDIT_CATEGORIES = [
  'authentication',
  'security',
  'user_action',
  'admin_activity',
  'system',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_SEVERITIES = ['info', 'warning', 'critical'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const AUDIT_ACTOR_ROLES = ['doctor', 'admin', 'system'] as const;
export type AuditActorRole = (typeof AUDIT_ACTOR_ROLES)[number];

export interface AuditFilters {
  /** Summary full-text; the server needs at least two characters. */
  readonly q: string;
  readonly category: AuditCategory | 'all';
  readonly severity: AuditSeverity | 'all';
  readonly actorRole: AuditActorRole | 'all';
  /** `datetime-local` values; sent as ISO instants. */
  readonly from: string;
  readonly to: string;
}

export const EMPTY_AUDIT_FILTERS: AuditFilters = {
  q: '',
  category: 'all',
  severity: 'all',
  actorRole: 'all',
  from: '',
  to: '',
};

export interface AuditEvent {
  readonly id: string;
  readonly occurredAt: string;
  readonly actorId: string | null;
  readonly actorRole: string | null;
  readonly category: AuditCategory;
  readonly eventType: string;
  readonly severity: AuditSeverity;
  readonly summary: string;
  readonly target: string | null;
  readonly hospitalId: string | null;
  readonly ipAddress: string | null;
  readonly device: string | null;
  readonly sessionId: string | null;
  readonly incidentRef: string | null;
}

export interface AuditPivot {
  readonly byCategory: Readonly<Record<string, number>>;
  readonly bySeverity: Readonly<Record<string, number>>;
}

export interface AuditPage {
  readonly items: readonly AuditEvent[];
  readonly nextCursor: string | null;
  readonly pivot: AuditPivot | null;
  readonly retentionDays: number;
}

export interface AuditEventDetail extends AuditEvent {
  readonly payload: Readonly<Record<string, unknown>>;
  readonly correlated: readonly AuditEvent[];
}

export function toAuditEvent(value: unknown): AuditEvent {
  const what = 'audit event';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    occurredAt: readString(record, 'occurredAt', what),
    actorId: readOptionalString(record, 'actorId', what),
    actorRole: readOptionalString(record, 'actorRole', what),
    category: readEnum(record, 'category', AUDIT_CATEGORIES, what),
    eventType: readString(record, 'eventType', what),
    severity: readEnum(record, 'severity', AUDIT_SEVERITIES, what),
    summary: readString(record, 'summary', what),
    target: readOptionalString(record, 'target', what),
    hospitalId: readOptionalString(record, 'hospitalId', what),
    ipAddress: readOptionalString(record, 'ipAddress', what),
    device: readOptionalString(record, 'device', what),
    sessionId: readOptionalString(record, 'sessionId', what),
    incidentRef: readOptionalString(record, 'incidentRef', what),
  };
}

function readCounts(value: unknown, what: string): Readonly<Record<string, number>> {
  const record = asRecord(value, what);
  const counts: Record<string, number> = {};
  for (const key of Object.keys(record)) counts[key] = readNumber(record, key, what);
  return counts;
}

export function toAuditPage(body: unknown): AuditPage {
  const what = 'audit events';
  const record = asRecord(readData(body, what), what);
  const hasMore = readBoolean(record, 'hasMore', what);
  const nextCursor = readOptionalString(record, 'nextCursor', what);
  if (hasMore && nextCursor === null) throw malformedResponse(`${what}.nextCursor`);
  const pivot =
    record['pivot'] === undefined
      ? null
      : (() => {
          const value = asRecord(record['pivot'], `${what}.pivot`);
          return {
            byCategory: readCounts(value['byCategory'], `${what}.pivot.byCategory`),
            bySeverity: readCounts(value['bySeverity'], `${what}.pivot.bySeverity`),
          };
        })();
  return {
    items: readArray(record, 'items', what).map(toAuditEvent),
    nextCursor: hasMore ? nextCursor : null,
    pivot,
    retentionDays: readNumber(asRecord(record['meta'], `${what}.meta`), 'retentionDays', what),
  };
}

export function toAuditEventDetail(body: unknown): AuditEventDetail {
  const what = 'audit event detail';
  const record = asRecord(readData(body, what), what);
  return {
    ...toAuditEvent(record),
    payload: asRecord(record['payload'], `${what}.payload`),
    correlated: readArray(record, 'correlated', what).map(toAuditEvent),
  };
}

/** A `datetime-local` value as the ISO instant the API's `datetime({ offset })` takes. */
function toInstant(local: string): string | undefined {
  if (local === '') return undefined;
  const instant = new Date(local);
  return Number.isNaN(instant.getTime()) ? undefined : instant.toISOString();
}

/** The query string for a filter set — only the filters actually set. */
export function auditParams(filters: AuditFilters): Record<string, string> {
  const params: Record<string, string> = {};
  const q = filters.q.trim();
  if (q.length >= 2) params['q'] = q;
  if (filters.category !== 'all') params['category'] = filters.category;
  if (filters.severity !== 'all') params['severity'] = filters.severity;
  if (filters.actorRole !== 'all') params['actorRole'] = filters.actorRole;
  const from = toInstant(filters.from);
  const to = toInstant(filters.to);
  if (from !== undefined) params['from'] = from;
  if (to !== undefined) params['to'] = to;
  return params;
}

export const AUDIT_PAGE_SIZE = 50;

export const auditService = {
  async list(filters: AuditFilters, cursor?: string): Promise<AuditPage> {
    return toAuditPage(
      await apiClient.get('/audit-events', {
        ...auditParams(filters),
        pageSize: AUDIT_PAGE_SIZE,
        ...(cursor === undefined ? {} : { cursor }),
      }),
    );
  },
  async detail(id: string): Promise<AuditEventDetail> {
    return toAuditEventDetail(await apiClient.get(`/audit-events/${encodeURIComponent(id)}`));
  },
};

export const auditKeys = {
  all: ['admin', 'audit-events'] as const,
  list: (filters: AuditFilters) => ['admin', 'audit-events', 'list', filters] as const,
  detail: (id: string) => ['admin', 'audit-events', 'detail', id] as const,
};
