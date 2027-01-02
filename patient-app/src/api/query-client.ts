import { onlineManager, QueryClient } from '@tanstack/react-query';

import { clearAllDrafts } from '@/drafts/draft-store';
import { isApiError } from '@/types/api';

import { abortAllAiTurns } from './ai-turns';
import { PHI_QUERY_DOMAINS } from './query-keys';
import { EndpointNotImplementedError } from './seam';

/**
 * The query client, and the app's entire retry policy.
 *
 * ── Why the retry policy lives here and not in `ApiClient` ────────────
 * Only this layer knows whether a call is a safe read or a booking. A
 * transport that retries everything issues a second appointment when the
 * first response is lost on a train.
 *
 * ── What is deliberately never retried ───────────────────────────────
 * - `validation`, `forbidden`, `not_found`, `conflict` — the answer will
 *   not change, and a retried 409 is a race the patient loses twice.
 * - `auth` — `ApiClient` has already refreshed once; a retry here would
 *   send a second refresh with a rotated token and revoke the session
 *   family (backend ADR-026).
 * - `rate_limited` — hammering a rate limiter is how a client earns a
 *   longer ban. `Retry-After` is surfaced to the patient as a countdown
 *   (`ErrorState`) instead.
 * - `cancelled` — the patient navigated away.
 * - `EndpointNotImplementedError` — the endpoint will not appear between
 *   two attempts.
 * - `501` / `not_implemented` — the server's own way of saying the same
 *   thing (`reports/services/analytics.service.ts`). It arrives as
 *   `kind: 'server'`, which is otherwise retried, so it is named here.
 *
 * ── Offline, and why `networkMode` is pinned ─────────────────────────
 * `NetworkProvider` tells `onlineManager` what NetInfo reports, so
 * `refetchOnReconnect` below is real rather than decorative — a browser's
 * `online` event does not exist in React Native, and without that wiring
 * the cache believed it was online forever (see the provider's docblock).
 *
 * That makes `networkMode` load-bearing, so it is stated rather than
 * defaulted. The default, `'online'`, PAUSES work while offline: a first
 * read would sit in `isPending` with no data behind it, which every
 * `AsyncBoundary` renders as an endless skeleton instead of the offline
 * error state R-04 specifies — and a mutation would be *held and
 * replayed on reconnect*, which is precisely the queue audit §12.4
 * forbids. `'always'` keeps both halves: reads fail and say why, writes
 * fail and say why, and the only thing connectivity changes is that what
 * is on screen re-asks when the signal comes back.
 *
 * ── PHI and the cache ────────────────────────────────────────────────
 * There is NO query persistence and there will not be one. The cache is
 * memory, it dies with the process, and `clearPhiCache` / `resetPhiCache`
 * empty it early on logout, session loss and background timeout (audit R-8).
 */

const MAX_RETRIES = 2;

export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_RETRIES) return false;
  if (error instanceof EndpointNotImplementedError) return false;
  if (!isApiError(error)) return false;

  switch (error.kind) {
    case 'network':
      // Offline, a retry cannot succeed and only delays the offline error
      // state by the back-off. `refetchOnReconnect` re-asks when the
      // signal comes back.
      return onlineManager.isOnline();
    case 'timeout':
      return true;
    case 'server':
      return error.code !== 'not_implemented' && error.status !== 501;
    case 'validation':
    case 'auth':
    case 'forbidden':
    case 'not_found':
    case 'conflict':
    case 'rate_limited':
    case 'cancelled':
      return false;
  }
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // See "Offline" above: never paused, so an offline read reaches
        // its error state instead of an endless skeleton.
        networkMode: 'always',
        retry: shouldRetry,
        retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
        // A patient reopening the app expects today's appointment to be
        // current, not the copy from this morning.
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
      },
      // Mutations are NEVER retried automatically, and never paused. A
      // booking replayed against a slot that no longer exists is worse
      // than a clear failure the patient can act on (audit §12.4) —
      // `networkMode: 'always'` is what keeps `onlineManager` from
      // turning an offline write into exactly that replay.
      mutations: { networkMode: 'always', retry: false },
    },
  });
}

/**
 * Removes every cached byte of PHI.
 *
 * Called on logout, on a failed refresh, and on a background timeout that
 * raises the lock: the screens are about to go. A background timeout that
 * leaves them mounted calls `resetPhiCache` below instead.
 * It also empties the in-memory drafts (`drafts/draft-store.ts`).
 * It removes the listed domains explicitly *and then* clears the whole
 * cache — the explicit pass is what makes the guarantee testable per
 * domain, the clear is what covers a domain someone forgot to list.
 */
export function clearPhiCache(client: QueryClient): void {
  // An assistant reply may be streaming from a screen that is already
  // gone; it must not keep reading after the session that asked for it.
  abortAllAiTurns();
  for (const domain of PHI_QUERY_DOMAINS) {
    client.removeQueries({ queryKey: [domain] });
  }
  client.clear();
  // Unsent text is PHI too, and it lives in memory beside the cache.
  clearAllDrafts();
}

/**
 * The background sweep when the screens stay mounted (biometric unlock
 * off): the same guarantee as `clearPhiCache` — every query, listed or
 * not, every recorded write and every draft — for a session that goes on.
 *
 * A query a screen is showing is RESET rather than removed, for the reason
 * `clearLinkedPhiCache` gives: removed, its observer keeps the old data on
 * screen and no later invalidation reaches it. Reset, the data goes at
 * once and the screen asks again. "Showing" is having an observer, not
 * `type: 'active'`: a mounted query that is switched off holds data too.
 */
export function resetPhiCache(client: QueryClient): void {
  abortAllAiTurns();
  client.removeQueries({ predicate: (query) => query.getObserversCount() === 0 });
  void client.resetQueries();
  client.getMutationCache().clear();
  clearAllDrafts();
}

/** The one PHI domain a link change keeps: it is what reported the change. */
const LINK_STATE_DOMAIN = 'patient-link';

/**
 * Removes every cached byte of the PREVIOUS linked record's PHI, when the
 * desk unlinks the account or links it to a different record while the
 * patient stays signed in.
 *
 * The same `PHI_QUERY_DOMAINS` list the sign-out sweep walks, minus
 * `patient-link` itself — the session goes on, so the link state that
 * just arrived is the one thing in the cache that is current. Unlike a
 * sign-out the screens stay mounted, so a query a screen is showing is
 * RESET (its data dropped, its in-flight fetch cancelled, then asked
 * again for the record linked now) rather than only removed: a removed
 * query leaves its observer holding the old data until a remount.
 */
export function clearLinkedPhiCache(client: QueryClient): void {
  // A reply still streaming into the previous record's thread, from a
  // screen that has since been left, is that record's too.
  abortAllAiTurns();
  for (const domain of PHI_QUERY_DOMAINS) {
    if (domain === LINK_STATE_DOMAIN) continue;
    client.removeQueries({ queryKey: [domain], type: 'inactive' });
    void client.resetQueries({ queryKey: [domain] });
  }
  // A half-written message or reschedule note was written about the
  // previous record.
  clearAllDrafts();
}
