import { z } from 'zod';

import { RESCHEDULE_REQUEST_STATUSES } from '../services/patient-appointment.policy';

/** A sane ceiling on `page` (no other list bounds it; a bare 10^9 is an OFFSET scan). */
export const MAX_QUEUE_PAGE = 10_000;

/**
 * Staff: `GET /appointments/reschedule-requests?status=&page=&pageSize=`.
 * `page` / `pageSize` are the bounds every other list uses (1-based,
 * default 20, at most 100).
 *
 * Pagination is opt-in during the client migration (#83): with neither
 * `page` nor `pageSize` the route keeps its original contract — a bare
 * array, newest first, at most `LEGACY_QUEUE_LIMIT` rows — so the web
 * queue page shipped in PR #92 keeps working. Sending either parameter
 * returns the standard page envelope.
 */
export const staffRescheduleRequestListSchema = z.object({
  status: z.enum(RESCHEDULE_REQUEST_STATUSES).default('pending'),
  page: z.coerce.number().int().min(1).max(MAX_QUEUE_PAGE).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/** Default page size when only `page` is sent. */
export const STAFF_QUEUE_DEFAULT_PAGE_SIZE = 20;

/** Row cap of the legacy, unpaginated array response (the original `take: 200`). */
export const LEGACY_QUEUE_LIMIT = 200;

export type StaffRescheduleRequestListQuery = z.infer<typeof staffRescheduleRequestListSchema>;
