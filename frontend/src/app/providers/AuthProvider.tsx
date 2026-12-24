import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';

import { useQueryClient, type Query } from '@tanstack/react-query';

import { apiClient } from '@/api/client';
import { activeHospitalKeys } from '@/api/endpoints/session';
import { clearSessionMemory, clearSessionScreens } from '@/api/session-memory';
import { sessionPolicy } from '@/configs/session';
import { authService } from '@/features/auth/service';
import {
  clearAiSessionData,
  removeLegacyAiStorage,
} from '@/features/doctor/ai/model/session-storage';
import {
  clearConversationsSession,
  lockConversationsSession,
  removeLegacyConversationsStorage,
  setConversationsOwner,
  unlockConversationsSession,
} from '@/features/shared-domain/conversations/session-boundary';
import { clearUserPreferences } from '@/services/preferences';
import {
  claimSession,
  forgetSignOut,
  markSession,
  readLastActivity,
  readSessionMarker,
  recordActivity,
  watchSessionMarker,
} from '@/services/session-marker';
import { isApiError } from '@/types/api';
import { AuthError, UnsupportedRoleError } from '@/types/auth';
import type {
  AuthSession,
  AuthStatus,
  Permission,
  PendingSignIn,
  RegisterInput,
  SessionUser,
  SignOutOutcome,
} from '@/types/auth';

import { AuthContext, type AuthContextValue } from './auth-context';

/**
 * Auth provider — session lifecycle over the DP-04 seam.
 *
 * The original login/logout/lock/unlock signatures are preserved so
 * guards, `useCan` and `RootRedirect` are untouched; `login` additionally
 * *returns* the signed-in user, so `LoginPage` can resolve its
 * destination from the real session instead of looking the email up in
 * the mock's seed list.
 *
 * ## What lives here, and what does not
 *
 * Here: session state, the pending-sign-in handoff between login and the
 * OTP/verification screens, the idle auto-lock (A-11), and the
 * registration of `ApiClient`'s 401 refresh handler.
 *
 * Not here: any knowledge of *where* a session comes from. This file
 * imports `@/features/auth/service` — the seam — and nothing from
 * `mock/`. Swapping backends is `VITE_ENABLE_MOCKS`, not an edit.
 *
 * ## No client-only sessions
 *
 * Every session this provider holds was issued by the active auth backend
 * — the live API, or the mock adapter when `VITE_ENABLE_MOCKS` is on. The
 * development demo-doctor button (`features/auth/dev/`) used
 * to mint a session here with no server behind it and an empty bearer
 * token, so against the live API every request it made was a 401. It now
 * signs in through `login` with the seeded demo account instead
 * (`backend/docs/LOCAL_DEMO_ACCOUNTS.md`), and the client-only path is gone.
 */

const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'scroll', 'touchstart'] as const;
/** How often activity is written down for the other tabs, at most. */
const ACTIVITY_WRITE_MS = 1_000;
/** How often a sign-out the server did not confirm is tried again. */
const SIGN_OUT_RETRY_MS = 10_000;

/**
 * Whether the browser has gone unused for the idle limit, open or not. A time
 * as far ahead means the clock was changed, and one that is missing beside a
 * session record says nothing: neither shows that somebody is there.
 */
function browserLeftIdle(): boolean {
  const last = readLastActivity();
  return last === null || Math.abs(Date.now() - last) >= sessionPolicy.idleLockMs;
}

/** The active hospital and the admin scope: both keys start `['session', …]`. */
function isSessionContext(query: Pick<Query, 'queryKey'>): boolean {
  const key: readonly unknown[] = query.queryKey;
  return key[0] === activeHospitalKeys.all[0];
}

/** Order-insensitive: the server owes no particular order of permissions. */
function samePermissionSet(a: readonly Permission[], b: readonly Permission[]): boolean {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((permission) => right.has(permission));
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('booting');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [previousUserId, setPreviousUserId] = useState<string | null>(null);
  const pendingRef = useRef<PendingSignIn | null>(null);
  /** Remember Me for the live session, so a refresh can re-persist it. */
  const rememberRef = useRef(false);
  /**
   * Who this tab's session belongs to, for the 401 handler below — which is
   * registered once and so cannot read `user` from its closure.
   */
  const userIdRef = useRef<string | null>(null);
  /** The whole user, for the same handler's role/permission comparison. */
  const userRef = useRef<SessionUser | null>(null);
  /** The refs change with the session itself, not a render later. */
  const holdUser = useCallback((next: SessionUser | null) => {
    userIdRef.current = next?.id ?? null;
    userRef.current = next;
    setUser(next);
  }, []);
  /** Whose sign-out the server has yet to confirm. */
  const [unconfirmedFor, setUnconfirmedFor] = useState<string | null>(null);
  /**
   * The query cache is PHI held in memory, so it ends with the session that
   * fetched it (FRONTEND_ARCHITECTURE.md §6.3, §12.5) — on logout, on a
   * refresh the server refuses (which is also how an ended employment
   * reaches this tab, OD-12), and on lock, so a walked-away workstation
   * holds nothing behind the lock screen. Without it a second account
   * signing in on the same tab was served the first one's cached lists.
   */
  const queryClient = useQueryClient();
  /**
   * Whether this tab holds a session (or is still restoring one at boot), and
   * how many have started or ended. A ref, not state: the 401 handler has to
   * see a sign-out made while its refresh was in flight.
   */
  const heldRef = useRef(true);
  const sessionSeqRef = useRef(0);

  // ── Session lifecycle helpers ───────────────────────────────────────────
  const finalize = useCallback(
    (session: AuthSession, rememberMe: boolean, opts?: { resumingLock?: boolean }): SessionUser => {
      // A sign-in starts from an empty cache, whoever held the tab before: the
      // cached lists are another session's patient data, never this one's.
      heldRef.current = true;
      sessionSeqRef.current += 1;
      // Whatever lock or sign-out this browser remembered ends with a sign-in.
      claimSession(session.user.id);
      setUnconfirmedFor(null);
      queryClient.clear();
      clearAiSessionData();
      // Unsaved drafts survive a lock for the user who locked, and no one else.
      // Nor do messages held behind the lock screen: they can name a patient.
      if (!opts?.resumingLock || session.user.id !== userIdRef.current) {
        clearSessionMemory();
        clearSessionScreens();
      }
      if (opts?.resumingLock) {
        // An unlock through the `/auth/login` fallback: the user who locked
        // gets their own mock messaging back; anyone else starts fresh.
        unlockConversationsSession(session.user.id);
      } else {
        // Mock messaging is per user: the previous holder's copy goes, and the
        // store is pointed at this session's user.
        clearConversationsSession();
        setConversationsOwner(session.user.id);
      }
      authService.persist(session, rememberMe);
      pendingRef.current = null;
      rememberRef.current = rememberMe;
      setSessionEnded(false);
      holdUser(session.user);
      setStatus('authenticated');
      return session.user;
    },
    [queryClient, holdUser],
  );

  const endSession = useCallback(() => {
    const endingUserId = userIdRef.current;
    if (endingUserId !== null) setPreviousUserId(endingUserId);
    heldRef.current = false;
    sessionSeqRef.current += 1;
    authService.clear();
    queryClient.clear();
    clearSessionScreens();
    // The assistant's conversations are PHI held in memory too (S1).
    clearAiSessionData();
    // So are the live adapters' unsaved drafts.
    clearSessionMemory();
    clearConversationsSession();
    pendingRef.current = null;
    holdUser(null);
    setStatus('unauthenticated');
  }, [queryClient, holdUser]);

  /** Locks this tab. `lock` below is the user's or the idle timer's, for all tabs. */
  const lockTab = useCallback(() => {
    // The lock screen replaces the routed tree, so nothing mounted still
    // reads what this drops; unlocking refetches what the next page needs.
    queryClient.clear();
    clearSessionScreens();
    clearAiSessionData();
    // Mock messaging is taken off disk and held in memory, not wiped: only the
    // same user's unlock in this tab puts it back; logout, another user or a
    // closed tab loses it.
    lockConversationsSession();
    setStatus((prev) => (prev === 'authenticated' ? 'locked' : prev));
  }, [queryClient]);

  /**
   * Ends an account's session on the server, after it has ended here. `kept`
   * is whether this browser remembers the sign-out; where it does, another tab
   * may settle it first, and then there is nothing left to want.
   */
  const endOnServer = useCallback(
    async (
      userId: string,
      kept: boolean,
      step: 'logout' | 'finishLogout',
    ): Promise<SignOutOutcome> => {
      // Never once someone has signed in: that session is not this one.
      const wanted = () => {
        if (heldRef.current) return false;
        const marker = readSessionMarker();
        return !kept || (marker?.state === 'signed-out' && marker.userId === userId);
      };
      const outcome = await authService[step](userId, wanted).catch(
        (): SignOutOutcome => 'unconfirmed',
      );
      if (outcome !== 'unconfirmed') forgetSignOut(userId);
      if (!heldRef.current) setUnconfirmedFor(outcome === 'unconfirmed' ? userId : null);
      return outcome;
    },
    [],
  );

  // Boot: restore whatever the active backend can restore — the persisted
  // snapshot on the mock path, a silent `POST /auth/refresh` against the
  // httpOnly cookie on the HTTP one. Either way an absent or expired
  // session lands on login rather than hanging on the splash.
  useEffect(() => {
    // Pre-S1 builds kept assistant chats under global keys no logout
    // cleared; whatever a browser still holds there goes on first load.
    removeLegacyAiStorage();
    removeLegacyConversationsStorage();
    let cancelled = false;

    const restore = async () => {
      const seq = sessionSeqRef.current;
      const session = await authService.restore().catch(() => null);
      // A sign-in, or another tab's sign-out, came first.
      if (cancelled || sessionSeqRef.current !== seq) return;
      if (!session) {
        heldRef.current = false;
        setStatus('unauthenticated');
        return;
      }
      const { id } = session.user;
      const marker = readSessionMarker();
      const own = marker?.userId === id ? marker.state : null;
      if (own === 'signed-out') {
        // Signed out in another tab while this one was starting.
        heldRef.current = false;
        void endOnServer(id, true, 'logout');
        authService.clear();
        setStatus('unauthenticated');
        return;
      }
      heldRef.current = true;
      setConversationsOwner(id);
      holdUser(session.user);
      // Left idle counts as locked: with every tab closed no timer ran, and a
      // lock made just before the browser was killed may not have been kept.
      if (own === 'locked' || (own === 'active' && browserLeftIdle())) {
        markSession('locked', id);
        lockConversationsSession();
        setStatus('locked');
        return;
      }
      claimSession(id);
      setStatus('authenticated');
    };

    const marker = readSessionMarker();
    if (marker?.state === 'signed-out') {
      // The cookie may still be good, but its user has signed out: finish that
      // instead. If it turns out to be someone else's by now, it is restored.
      heldRef.current = false;
      setStatus('unauthenticated');
      void endOnServer(marker.userId, true, 'finishLogout').then((outcome) =>
        outcome === 'superseded' && !cancelled && !heldRef.current ? restore() : undefined,
      );
    } else {
      void restore();
    }
    return () => {
      cancelled = true;
    };
  }, [endOnServer, holdUser]);

  // ── The other tabs (§6.4) ───────────────────────────────────────────────
  useEffect(
    () =>
      watchSessionMarker((marker) => {
        // Confirmed, or overtaken by a sign-in, in another tab.
        if (marker?.state !== 'signed-out') setUnconfirmedFor(null);
        if (marker === null || !heldRef.current) return;
        const userId = userIdRef.current;
        if (marker.state === 'signed-out') {
          // Still starting, a tab does not know its user: what it was about to
          // restore is what has just been signed out.
          if (userId !== null && userId !== marker.userId) return;
          setSessionEnded(false);
          endSession();
        } else if (marker.state === 'locked') {
          if (userId === marker.userId) lockTab();
        } else if (userId !== null && userId !== marker.userId && authService.tabsShareSession) {
          // The cookie is the new account's now, so this session is over.
          setSessionEnded(true);
          endSession();
        }
      }),
    [endSession, lockTab],
  );

  useEffect(() => {
    if (unconfirmedFor === null) return;
    let running = false;
    const retry = () => {
      if (running) return;
      running = true;
      const marker = readSessionMarker();
      void endOnServer(unconfirmedFor, marker !== null, 'finishLogout').finally(() => {
        running = false;
      });
    };
    const timer = window.setInterval(retry, SIGN_OUT_RETRY_MS);
    window.addEventListener('online', retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [unconfirmedFor, endOnServer]);

  // ── The 401 → refresh → replay handler (F-07, backend M6.3) ─────────────
  // Registered once, for the lifetime of the provider. `ApiClient` owns the
  // single-flight guarantee; this only supplies the exchange and decides
  // what a failed one means. That guarantee is not a nicety here: the
  // backend rotates the refresh token on every use and treats a replay of
  // the previous one as theft, revoking the whole session family. Two
  // concurrent refreshes would present the same token twice and log the
  // user out — so the shared promise is what keeps a burst of parallel
  // 401s from destroying the session it is trying to save.
  useEffect(() => {
    apiClient.setUnauthorizedHandler(async () => {
      // Signed out: there is no session to refresh, and none is started here.
      if (!heldRef.current) return null;
      const seq = sessionSeqRef.current;
      let session: Awaited<ReturnType<typeof authService.restore>>;
      try {
        session = await authService.restore();
      } catch (error) {
        if (sessionSeqRef.current !== seq) return null;
        // A network failure is not a refused refresh: the cookie may still
        // be valid. Keep the session (and any unsaved work); this request
        // fails with its own 401 and the next one tries the refresh again.
        // Only the server's answer ends the session (Phase 3 QA H2).
        if (isApiError(error) && error.kind === 'network') return null;
        if (error instanceof UnsupportedRoleError) {
          // The account's role is now one this client has no workspace for,
          // and the adapter has signed it out. What the old role cached goes
          // with it, rather than staying up until the next request fails.
          setSessionEnded(true);
          endSession();
          return null;
        }
        throw error;
      }
      // The session this refresh was for ended while it was in flight: its
      // answer says nothing about whoever has signed in since.
      if (sessionSeqRef.current !== seq) return null;
      if (!session) {
        // Refresh failed: the session is gone (expired, revoked, or a
        // detected reuse). Terminal by contract — hard log out, and say so.
        setSessionEnded(true);
        endSession();
        return null;
      }
      if (userIdRef.current !== null && session.user.id !== userIdRef.current) {
        // The refresh cookie is shared by every tab, so it now belongs to an
        // account signed in from another one. This tab's session — and the
        // patient data it cached and still shows — was the previous
        // account's: end it here, fail closed, rather than carry that data
        // into the new account or replay the request under its token (the
        // MED-SEC-014 review). The other tab's session is untouched:
        // `endSession` drops only this tab's token and cache.
        setSessionEnded(true);
        endSession();
        return null;
      }
      const current = userRef.current;
      if (
        current !== null &&
        (session.user.role !== current.role ||
          !samePermissionSet(session.user.permissions, current.permissions))
      ) {
        // The same account, with a different role or capabilities — an
        // administrator changed them mid-session, which reaches this tab here
        // because the server refuses a token whose role claim is stale
        // (ADR-046). What was cached was fetched under the old grant, so it
        // goes, as on a sign-in; the session itself is still valid, so it is
        // adopted rather than ended. The guards re-read the new user.
        queryClient.clear();
        clearAiSessionData();
        clearSessionMemory({ sameAccount: true });
      }
      authService.persist(session, rememberRef.current);
      holdUser(session.user);
      // The active hospital is session context the refresh body does not
      // carry. Starting an employment does not revoke the session, so a
      // hospital gained mid-session would otherwise show only when the
      // sidebar's stale time ran out; re-read it now (#35). Ending or
      // transferring an employment revokes the session, so that path never
      // reaches here — it ends above with the cache.
      void queryClient.invalidateQueries({ queryKey: activeHospitalKeys.all });
      return session.accessToken;
    });
    return () => {
      apiClient.setUnauthorizedHandler(null);
    };
  }, [endSession, holdUser, queryClient]);

  // ── A hospital change inside one session ────────────────────────────────
  // The server scopes a session's reads by the hospital it resolves for the
  // account, and query keys do not name one. Losing a hospital revokes the
  // session, but gaining one does not: a second employment, say, leaves a
  // doctor with no single active hospital. When a re-read of `GET /auth/session`
  // answers differently, what was fetched under the old answer goes: unused
  // data is dropped, and what is on screen is fetched again.
  useEffect(() => {
    const answers = new Map<string, string>();
    return queryClient.getQueryCache().subscribe((event) => {
      const { query } = event;
      if (!isSessionContext(query)) return;
      if (event.type === 'removed') {
        answers.delete(query.queryHash);
        return;
      }
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      const answer = JSON.stringify(query.state.data ?? null);
      const previous = answers.get(query.queryHash);
      answers.set(query.queryHash, answer);
      if (previous === undefined || previous === answer) return;
      const scoped = { predicate: (each: Query) => !isSessionContext(each) };
      queryClient.removeQueries({ ...scoped, type: 'inactive' });
      void queryClient.invalidateQueries(scoped);
    });
  }, [queryClient]);

  // ── Auth operations ─────────────────────────────────────────────────────
  const login = useCallback(
    async (email: string, password: string, opts?: { rememberMe?: boolean }) => {
      const rememberMe = opts?.rememberMe ?? false;
      pendingRef.current = null;
      try {
        const outcome = await authService.login({ email, password, rememberMe });

        if (outcome.kind === 'otp') {
          // A second factor is a suspended sign-in, not a failure — but
          // the pages branch on a thrown code, so the outcome becomes one
          // here. The challenge handle rides along for `verifyOtp`.
          pendingRef.current = { email, rememberMe, otpToken: outcome.otpToken || null };
          throw new AuthError('otp_required');
        }

        return finalize(outcome.session, rememberMe);
      } catch (error) {
        if (
          error instanceof AuthError &&
          (error.code === 'otp_required' || error.code === 'email_unverified')
        ) {
          // Stash the in-flight sign-in so verifyOtp/verifyEmail can
          // complete it. `otp_required` already set it above, with a token.
          pendingRef.current ??= { email, rememberMe, otpToken: null };
        }
        throw error;
      }
    },
    [finalize],
  );

  const logout = useCallback(() => {
    const leaving = userIdRef.current;
    // Here first, and without waiting: a user who pressed "Log out" must not
    // stay signed in, or leave a patient on screen, while the server is slow
    // or out of reach. The record goes before the call, so that a page closed
    // in between still remembers it.
    const kept = leaving !== null && markSession('signed-out', leaving);
    // The call takes the session's credential, which `endSession` then drops.
    if (leaving !== null) void endOnServer(leaving, kept, 'logout');
    setSessionEnded(false);
    endSession();
    if (leaving !== null) clearUserPreferences(leaving);
    return Promise.resolve();
  }, [endSession, endOnServer]);

  const lock = useCallback(() => {
    if (userIdRef.current !== null) markSession('locked', userIdRef.current);
    lockTab();
  }, [lockTab]);

  const unlock = useCallback(
    async (password: string) => {
      if (!user) throw new AuthError('invalid_credentials');
      const seq = sessionSeqRef.current;
      const session = await authService.reauthenticate(user.email, password);
      // `null` — the server verified the password for the held session
      // (`/me/password/verify`, or the mock) — and it simply resumes. A
      // session comes back only from the `/auth/login` fallback against an
      // API without the verify route.
      if (session) finalize(session, rememberRef.current, { resumingLock: true });
      else if (sessionSeqRef.current === seq) {
        // Unless the session was signed out while the password was checked.
        markSession('active', user.id);
        unlockConversationsSession(user.id);
        setStatus('authenticated');
      }
    },
    [user, finalize],
  );

  const register = useCallback(async (input: RegisterInput) => {
    pendingRef.current = null;
    const result = await authService.register(input);
    // Registration does not sign anyone in, but the address it returns is
    // what a later resend-verification needs.
    pendingRef.current = { email: result.email, rememberMe: false, otpToken: null };
    return result;
  }, []);

  const forgotPassword = useCallback((email: string) => authService.forgotPassword(email), []);

  const resetPassword = useCallback(
    (token: string, password: string) => authService.resetPassword(token, password),
    [],
  );

  const verifyEmail = useCallback(
    async (token: string) => {
      const session = await authService.verifyEmail(token, pendingRef.current);
      // Only the mock signs the user straight in; the backend requires a
      // fresh sign-in afterwards and returns no session.
      if (session) finalize(session, pendingRef.current?.rememberMe ?? false);
    },
    [finalize],
  );

  const verifyOtp = useCallback(
    async (code: string) => {
      const pending = pendingRef.current;
      const session = await authService.verifyOtp(code, pending);
      if (session) finalize(session, pending?.rememberMe ?? false);
    },
    [finalize],
  );

  const redeemRecoveryCode = useCallback(
    async (recoveryCode: string) => {
      const pending = pendingRef.current;
      const session = await authService.redeemRecoveryCode(recoveryCode, pending);
      if (session) finalize(session, pending?.rememberMe ?? false);
    },
    [finalize],
  );

  const resendOtp = useCallback(() => authService.resendOtp(pendingRef.current), []);
  const resendVerification = useCallback(
    () => authService.resendVerification(pendingRef.current),
    [],
  );

  // ── Idle auto-lock ──────────────────────────────────────────────────────
  // Only armed while authenticated. Activity in any tab counts for all of them:
  // each writes down when it was last used, and a tab whose own countdown runs
  // out looks there before it locks, however late a background timer fires.
  useEffect(() => {
    if (status !== 'authenticated') return;

    let lastActive = Date.now();
    // The same moment on a clock that nobody can set.
    let lastTick = performance.now();
    let written = lastActive;
    recordActivity(lastActive);

    const onActivity = () => {
      lastActive = Date.now();
      lastTick = performance.now();
      // Written at once when the clock has been set back, too.
      if (lastActive >= written && lastActive - written < ACTIVITY_WRITE_MS) return;
      written = lastActive;
      recordActivity(lastActive);
    };

    let timer: number;
    const check = () => {
      const now = Date.now();
      const here = Math.max(now - lastActive, performance.now() - lastTick);
      // A time still to come is a changed clock, not activity.
      const elsewhere = readLastActivity() ?? 0;
      const idleFor = elsewhere > now ? here : Math.min(here, now - elsewhere);
      if (idleFor >= sessionPolicy.idleLockMs) lock();
      else timer = window.setTimeout(check, sessionPolicy.idleLockMs - idleFor);
    };
    timer = window.setTimeout(check, sessionPolicy.idleLockMs);

    ACTIVITY_EVENTS.forEach((event) =>
      window.addEventListener(event, onActivity, { passive: true }),
    );
    return () => {
      window.clearTimeout(timer);
      ACTIVITY_EVENTS.forEach((event) => window.removeEventListener(event, onActivity));
    };
  }, [status, lock]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      sessionEnded,
      previousUserId,
      // `logout` clears `sessionEnded`; every other end of a session sets it.
      signedOut: previousUserId !== null && !sessionEnded,
      signOutUnconfirmed: unconfirmedFor !== null,
      login,
      logout,
      lock,
      unlock,
      register,
      forgotPassword,
      resetPassword,
      verifyEmail,
      verifyOtp,
      redeemRecoveryCode,
      resendOtp,
      resendVerification,
    }),
    [
      status,
      user,
      sessionEnded,
      previousUserId,
      unconfirmedFor,
      login,
      logout,
      lock,
      unlock,
      register,
      forgotPassword,
      resetPassword,
      verifyEmail,
      verifyOtp,
      redeemRecoveryCode,
      resendOtp,
      resendVerification,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

/** Capability check — FRONTEND_ARCHITECTURE.md §6.5. */
export function useCan(): (permission: Permission) => boolean {
  const { user } = useAuth();
  return useCallback(
    (permission: Permission) => user?.permissions.includes(permission) ?? false,
    [user],
  );
}
