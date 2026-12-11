import { z } from 'zod';

import { RESCHEDULE_REQUEST_STATUSES } from '../services/patient-appointment.policy';

/** A sane ceiling on `page` (no other list bounds it; a bare 10^9 is an OFFSET scan). */
export const MAX_QUEUE_PAGE = 10_000;

/**
 * Staff: `GET /appointments/reschedule-requests?status=&page=&pageSize=`.
 * `page` / `pageSize` are the bounds every other list uses (1-based,
 * default 20, at most 100).
 *
 * Pagination is always on: the response is the standard page envelope
 * (`{ items, page, pageSize, totalItems, totalPages }`), and a request with
 * neither parameter is page 1 of `STAFF_QUEUE_DEFAULT_PAGE_SIZE`.
 */
export const staffRescheduleRequestListSchema = z.object({
  status: z.enum(RESCHEDULE_REQUEST_STATUSES).default('pending'),
  page: z.coerce.number().int().min(1).max(MAX_QUEUE_PAGE).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

/** Default page size when only `page` is sent. */
export const STAFF_QUEUE_DEFAULT_PAGE_SIZE = 20;

export type StaffRescheduleRequestListQuery = z.infer<typeof staffRescheduleRequestListSchema>;
