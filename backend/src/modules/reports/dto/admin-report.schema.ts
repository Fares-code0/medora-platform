import { z } from 'zod';

import { CUSTOM_RANGE_CAP_ISSUE, customRangeWithinCap, isoDate } from './analytics.schema';

/**
 * A day PostgreSQL's `date` accepts too. `isoDate` alone lets through what
 * `Date.parse` rolls over (`2026-02-30`) and the year 0000.
 */
const reportDay = isoDate.refine((value) => {
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === value && value >= '0001-01-01';
}, 'Not a real date');

/**
 * `GET /admin/reports/*` (#289). The date range is the only filter, on
 * purpose: a department, doctor or demographic filter would let a caller
 * narrow a count towards one person. It is required and capped like every
 * other report range (#273). Any other key, `hospitalId` included, is dropped.
 */
export const adminReportQuerySchema = z
  .object({ from: reportDay, to: reportDay })
  .refine((value) => value.from <= value.to, { message: '`from` must not be after `to`', path: ['from'] })
  .refine(customRangeWithinCap, CUSTOM_RANGE_CAP_ISSUE);

export type AdminReportQuery = z.infer<typeof adminReportQuerySchema>;
