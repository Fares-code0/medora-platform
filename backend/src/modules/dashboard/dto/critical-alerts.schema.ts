import { z } from 'zod';

import { isDatabaseInstant } from '../../../common/validation/database-instant';

/** The three sources in the banner's order, as a cursor spells them. */
export const ALERT_SOURCES = ['lab', 'alert', 'apt'] as const;
export type AlertSource = (typeof ALERT_SOURCES)[number];

/** The last alert of a page: its source, the instant it sorts by, its unique id. */
export interface AlertPosition {
  readonly source: AlertSource;
  readonly at: Date;
  readonly id: string;
}

const PUBLIC_ID = /^[A-Za-z0-9-]{1,20}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** `source|instant|id`, the audit feed's `instant|id` form with the source first. */
export function alertCursor(last: AlertPosition): string {
  return `${last.source}|${last.at.toISOString()}|${last.id}`;
}

export function parseAlertCursor(cursor: string): AlertPosition | null {
  const [source, instant, id, ...rest] = cursor.split('|');
  if (instant === undefined || id === undefined || rest.length > 0) return null;

  const known = ALERT_SOURCES.find((candidate) => candidate === source);
  if (known === undefined) return null;
  // `patient_clinical_alerts` is keyed by uuid; the other two by public id.
  if (!(known === 'alert' ? UUID : PUBLIC_ID).test(id)) return null;

  const at = new Date(instant);
  if (!isDatabaseInstant(at) || at.toISOString() !== instant) return null;

  return { source: known, at, id };
}

/**
 * `GET /dashboard/doctor/critical-alerts` (#282). With neither parameter the
 * answer is every alert. An unreadable cursor is a 422, not the first page:
 * a client walking the pages must learn that the walk broke.
 */
export const criticalAlertsQuerySchema = z.object({
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z
    .string()
    .max(80)
    .refine((value) => parseAlertCursor(value) !== null, 'Send a nextCursor this endpoint returned')
    .optional(),
});

export type CriticalAlertsQuery = z.infer<typeof criticalAlertsQuerySchema>;
