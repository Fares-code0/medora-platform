import { useEffect, useState } from 'react';

import { Navigate, Outlet, useLocation, useSearchParams } from 'react-router-dom';

import { useAuth, useCan } from '@/app/providers';
import { resolveDestination } from '@/features/auth';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { workspaceFor } from '@/routes/workspaces';
import { Logo } from '@/shared/components/branding';
import type { Permission, Role } from '@/types/auth';

import { ForbiddenPage } from '../error-boundary/ErrorPages';

/**
 * Route guards — FRONTEND_ARCHITECTURE.md §5.2.
 * Three composable layers implemented as layout routes. Guards are UX
 * only; the server re-enforces every rule on each request (§12.1).
 */

/** Layer 1 — authentication. Unauthenticated users go to login with returnTo. */
export function RequireAuth() {
  const { status, signedOut } = useAuth();
  const location = useLocation();
  const t = useT();

  if (status === 'booting') {
    // Full-app bootstrap pattern (DS 8.32) — replaced with the branded
    // splash in Phase 4 when silent refresh exists.
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-5 bg-background">
        <Logo size="lg" label="Medora" />
        <p className="animate-pulse text-body-sm text-text-tertiary">{t('state.loading')}</p>
      </div>
    );
  }

  if (status === 'locked') {
    return <Navigate to={routes.lockScreen} state={{ from: location }} replace />;
  }

  if (status === 'unauthenticated') {
    // A sign-out the user asked for leaves nothing to come back to: the
    // address they were on is theirs, and the next person at this tab must
    // not be walked onto it — a patient's record, its id in the URL (A-W1).
    if (signedOut) return <Navigate to={routes.login} replace />;
    const returnTo = encodeURIComponent(location.pathname + location.search);
    return <Navigate to={`${routes.login}?returnTo=${returnTo}`} replace />;
  }

  return <Outlet />;
}

/**
 * Layer 2 — role.
 *
 * A role change mid-session never signs the user out (the session is adopted,
 * `AuthProvider`): when the account this guard has already let in comes back
 * with another role, it is taken to the new role's home instead of being left
 * on a 403 for an area it was using a moment ago. A wrong role that was never
 * let in here — a URL typed or followed into another role's area — still
 * renders the 403 in place (no redirect loop, and the user is told why).
 *
 * "Let in" is remembered per account *and* per role, so the same guard
 * instance reused by the router for another role's branch does not turn a
 * typed URL into a redirect.
 */
export function RequireRole({ role }: { role: Role }) {
  const { user } = useAuth();
  const admits = user?.role === role;
  const admission = user === null ? null : `${user.id}:${role}`;
  const [admitted, setAdmitted] = useState<string | null>(null);

  useEffect(() => {
    if (admits) setAdmitted(admission);
  }, [admits, admission]);

  if (!admits) {
    if (user !== null && admitted === admission) {
      return <Navigate to={workspaceFor(user.role).home} replace />;
    }
    return <ForbiddenPage />;
  }

  return <Outlet />;
}

/**
 * Guest-only guard — the inverse of RequireAuth for the public auth surface.
 * Authenticated users never see login/signup/recovery screens; they bounce
 * to their role dashboard (mirrors RootRedirect). A `locked` session still
 * reaches the standalone lock screen, so only `authenticated` redirects here.
 */
export function RequireGuest() {
  const { status, user, previousUserId } = useAuth();
  const [params] = useSearchParams();

  if (status === 'authenticated' && user) {
    // Honour returnTo with the SAME rule LoginPage uses. On a cold boot
    // straight onto /login the two race; when this guard ignored returnTo it
    // won and silently dropped every deep link that required signing in.
    // The account check is part of that rule: this guard also renders the
    // moment a sign-in completes on /login.
    const destination = resolveDestination(params.get('returnTo'), user.role, {
      userId: user.id,
      previousUserId,
    });
    const fallback = workspaceFor(user.role).home;
    return <Navigate to={destination === routes.root ? fallback : destination} replace />;
  }

  return <Outlet />;
}

/** Layer 3 — capability, for sensitive leaf routes (e.g. content access). */
export function RequirePermission({ permission }: { permission: Permission }) {
  const can = useCan();

  if (!can(permission)) {
    return <ForbiddenPage />;
  }

  return <Outlet />;
}
