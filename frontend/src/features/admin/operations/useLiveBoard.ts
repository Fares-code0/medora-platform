import { useQuery, type QueryKey } from '@tanstack/react-query';

import { isApiError } from '@/types/api';

/** There is no push channel (#133), so an open board re-reads itself. */
export const BOARD_POLL_MS = 30_000;

/**
 * An answer that asking again cannot change: this session may not read the
 * board. Not a 401: a session that has ended closes the board itself, so one
 * seen here is a token whose refresh was lost, and the next read tries again.
 */
function isRefusal(error: unknown): boolean {
  return isApiError(error) && error.kind === 'forbidden';
}

export interface BoardFreshness {
  /** When the rows on screen were read; `null` before the first answer. */
  readonly updatedAt: Date | null;
  readonly refreshing: boolean;
  /** Why the rows on screen may be old, if they may. */
  readonly stale: 'failed' | 'offline' | null;
  readonly refresh: () => void;
}

/**
 * One hospital board (queue or waiting room), kept current while it is open.
 *
 * A failed refresh keeps the last rows and reports them as stale; a refusal
 * does not, because the session may no longer read them. Both stop short of
 * showing an empty board that was never answered.
 */
export function useLiveBoard<T>(queryKey: QueryKey, read: () => Promise<readonly T[]>) {
  const query = useQuery({
    queryKey,
    queryFn: read,
    refetchInterval: (current) => (isRefusal(current.state.error) ? false : BOARD_POLL_MS),
  });
  const offline = query.fetchStatus === 'paused';
  const freshness: BoardFreshness = {
    updatedAt: query.dataUpdatedAt === 0 ? null : new Date(query.dataUpdatedAt),
    refreshing: query.isFetching,
    stale: offline ? 'offline' : query.isError ? 'failed' : null,
    refresh: () => void query.refetch(),
  };
  return {
    rows: query.data,
    isLoading: query.isPending,
    isError: query.isError && (query.data === undefined || isRefusal(query.error)),
    error: query.error,
    freshness,
  };
}
