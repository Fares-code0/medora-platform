import { HttpStatus } from '@nestjs/common';
import { z } from 'zod';

import { AppException } from '../errors/app.exception';

/**
 * Paging for a list that was first published as a bare array (#282).
 *
 * - With `page` or `pageSize`, the route answers the standard page:
 *   `{ items, page, pageSize, totalItems, totalPages }`.
 * - With neither, it answers the complete array existing clients read. That
 *   body has no room for a total, so past {@link UNPAGED_ROW_LIMIT} rows it
 *   is refused with `page_required` and never cut short: a chart that looks
 *   complete and is not is worse than an error the screen shows.
 */
export const UNPAGED_ROW_LIMIT = 1000;

export const optionalPageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});

export type OptionalPageQuery = z.infer<typeof optionalPageQuerySchema>;

export interface PageRequest {
  readonly page: number;
  readonly pageSize: number;
}

/** The page asked for, or `null` when the caller sent no paging parameter. */
export function pageRequestOf(query: OptionalPageQuery): PageRequest | null {
  if (query.page === undefined && query.pageSize === undefined) return null;
  return { page: query.page ?? 1, pageSize: query.pageSize ?? 20 };
}

/** How many rows an unpaged read asks for: one past the limit, to tell full from too long. */
export const UNPAGED_TAKE = UNPAGED_ROW_LIMIT + 1;

/** `rows` when it is the whole list; otherwise the refusal. */
export function requireComplete<T>(rows: readonly T[]): readonly T[] {
  if (rows.length <= UNPAGED_ROW_LIMIT) return rows;
  throw new AppException(HttpStatus.UNPROCESSABLE_ENTITY, {
    message: 'This list is too long to load at once. Request it with page and pageSize.',
    code: 'page_required',
  });
}
