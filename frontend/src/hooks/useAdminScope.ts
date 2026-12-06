import { useCallback } from 'react';

import { useQuery, useQueryClient } from '@tanstack/react-query';

import { fetchAdminScope, type AdminScope } from '@/api/endpoints/session';
import { selectService } from '@/api/seam';
import { useAuth } from '@/app/providers';

/**
 * The signed-in administrator's scope, as `GET /auth/session` reports it
 * (#120). It decides which administrator workspace the client opens:
 * `/admin` for the platform tier, `/hospital-admin` for one hospital.
 *
 * It is routing, not authorization. Whatever this returns, the server
 * refuses platform routes to a Hospital Admin, confines hospital routes to
 * that Hospital Admin's own hospital, and refuses every administrative route
 * to an administrator with no scope.
 *
 * - Keyed by the user's id, like the doctor's active hospital, so one
 *   account never reads another's answer; `AuthProvider` also clears the
 *   whole cache on every sign-in, sign-out and account change.
 * - A live API only. The mock backend (demo and development builds, which a
 *   production build strips) has no hospital assignments; it answers the
 *   platform tier, which is the administration area that demo has always
 *   shown. It never invents a hospital.
 * - A failed read is an error with a retry, never a guessed scope: the
 *   guard renders neither workspace until the server has answered.
 * - Refetched when the window regains focus and on `invalidate()`, which a
 *   hospital screen calls on a 403 — the scope may have been revoked or
 *   moved since the page loaded, and the guard then re-routes.
 */

export const adminScopeKeys = {
  all: ['session', 'admin-scope'] as const,
  forUser: (userId: string) => ['session', 'admin-scope', userId] as const,
};

export type AdminScopeState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly retry: () => void }
  | { readonly status: 'ready'; readonly scope: AdminScope | null };

interface AdminScopeSource {
  readonly live: boolean;
  readonly fetch: (signal: AbortSignal) => Promise<AdminScope | null>;
}

const PLATFORM: AdminScope = { type: 'platform' };

const ADMIN_SCOPE_STALE_MS = 60_000;

export function useAdminScope(): AdminScopeState {
  const { status, user } = useAuth();
  const source = selectService<AdminScopeSource>({
    mock: { live: false, fetch: () => Promise.resolve(PLATFORM) },
    http: { live: true, fetch: fetchAdminScope },
  });
  const userId = user?.id ?? '';
  const enabled = status === 'authenticated' && user?.role === 'admin' && userId !== '';

  const query = useQuery({
    queryKey: adminScopeKeys.forUser(userId),
    queryFn: ({ signal }) => source.fetch(signal),
    enabled,
    staleTime: source.live ? ADMIN_SCOPE_STALE_MS : Infinity,
    // An answer that is wrong is worse than none: no retries hide a refusal.
    retry: false,
  });

  if (!enabled) return { status: 'ready', scope: null };
  if (query.data !== undefined) return { status: 'ready', scope: query.data };
  if (query.isError) return { status: 'error', retry: () => void query.refetch() };
  return { status: 'loading' };
}

/** Marks the cached scope stale, so the scope guard re-reads it and re-routes. */
export function useInvalidateAdminScope(): () => void {
  const queryClient = useQueryClient();
  return useCallback(
    () => void queryClient.invalidateQueries({ queryKey: adminScopeKeys.all }),
    [queryClient],
  );
}
