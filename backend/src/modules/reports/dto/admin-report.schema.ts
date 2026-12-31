import { z } from 'zod';

import { CUSTOM_RANGE_CAP_ISSUE, customRangeWithinCap, isoDate } from './analytics.schema';

/**
 * `GET /admin/reports/*` (#289). The date range is the only filter, on
 * purpose: a department, doctor or demographic filter would let a caller
 * narrow a count towards one person. It is required and capped like every
 * other report range (#273). Any other key, `hospitalId` included, is dropped.
 */
export const adminReportQuerySchema = z
  .object({ from: isoDate, to: isoDate })
  .refine((value) => value.from <= value.to, { message: '`from` must not be after `to`', path: ['from'] })
  .refine(customRangeWithinCap, CUSTOM_RANGE_CAP_ISSUE);

export type AdminReportQuery = z.infer<typeof adminReportQuerySchema>;
