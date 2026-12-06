import { useMemo } from 'react';

import type { QueryClient } from '@tanstack/react-query';

import { usePagedQuery, type PagedQuery } from '@/api/paged';
import { createKeyFactory } from '@/api/query-keys';

import {
  filterComparisons,
  groupByHospital,
  sortComparisons,
  type ComparisonFilters,
  type ComparisonSort,
  type HospitalComparison,
} from './model';
import { discoveryService } from './service';

export const discoveryKeys = createKeyFactory('discovery');

export interface ComparisonRequest {
  readonly q: string;
  readonly hospitalId: string | undefined;
  /** Coarse `"lat,lng"`, only while Nearby is on. */
  readonly near: string | undefined;
  readonly sort: ComparisonSort;
  readonly filters: ComparisonFilters;
  readonly locale: string;
}

/**
 * The order asked of the SERVER, which is not always the order shown.
 *
 * The server sorts doctors, not hospitals. Ordered by next free slot, a
 * hospital's first doctor row is its earliest slot, and a hospital first
 * seen with no slot really has none — every row with a slot came before
 * it. So "next available" AND "hospital name" both ask for
 * `nextAvailable` (the name order is applied here), which keeps each
 * card's next slot true on every page. Only "nearest" asks for
 * `distance`, and only with a position.
 */
export function serverSortFor(sort: ComparisonSort, near: string | undefined): ComparisonSort {
  return sort === 'distance' && near !== undefined ? 'distance' : 'nextAvailable';
}

/**
 * The comparison as a paged list of HOSPITALS, over the server's paged
 * list of doctors. "Load more" fetches the next page of doctors and the
 * hospitals are re-grouped.
 *
 * `near` is part of the query key, so results computed for one position
 * are never shown for another. Those entries are removed when Nearby is
 * turned off or the screen closes (`forgetNearbyResults`), and the whole
 * `discovery` domain is swept on sign-out (PHI_QUERY_DOMAINS).
 */
export function useHospitalComparison(request: ComparisonRequest): PagedQuery<HospitalComparison> {
  const q = request.q.trim();
  const serverSort = serverSortFor(request.sort, request.near);
  const rows = usePagedQuery({
    queryKey: discoveryKeys.list({
      q,
      hospitalId: request.hospitalId,
      near: request.near,
      sort: serverSort,
    }),
    queryFn: (page) =>
      discoveryService.search({
        ...(q === '' ? {} : { q }),
        hospitalId: request.hospitalId,
        near: request.near,
        sort: serverSort,
        page,
      }),
  });

  const { availableOnly, coveredOnly } = request.filters;
  const items = useMemo(() => {
    if (rows.data === undefined) return undefined;
    return sortComparisons(
      filterComparisons(groupByHospital(rows.data.items), { availableOnly, coveredOnly }),
      request.sort,
      request.locale,
    );
  }, [rows.data, availableOnly, coveredOnly, request.sort, request.locale]);

  return {
    ...rows,
    data:
      rows.data === undefined || items === undefined
        ? undefined
        : { items, totalItems: items.length, hasMore: rows.data.hasMore },
  };
}

/** Drops every cached comparison that was computed from a position. */
export function forgetNearbyResults(queryClient: QueryClient): void {
  queryClient.removeQueries({
    queryKey: discoveryKeys.lists(),
    predicate: (query) => {
      const params = query.queryKey[2] as { near?: unknown } | undefined;
      return params?.near !== undefined;
    },
  });
}
