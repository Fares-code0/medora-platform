import { ApiClient, apiClient } from '@/api/client';
import { env } from '@/configs/env';
import { isApiError } from '@/types/api';
import { AuthError, ReauthLockoutError, ROLES, UnsupportedRoleError } from '@/types/auth';
import type {
  AuthErrorCode,
  AuthService,
  AuthSession,
  LoginInput,
  LoginOutcome,
  Permission,
  PendingSignIn,
  RegisterInput,
  RegisterResult,
  Role,
  SessionUser,
  SignOutOutcome,
} from '@/types/auth';

/**
 * The auth service over HTTP — FRONTEND_CHECKLIST §2 A-12, §6 DP-04.
 *
 * The live half of the seam, against `backend/src/modules/auth`. Read
 * `docs/handoff/auth-seam.md` for the contract mismatches this file
 * absorbs; the three that shape the code here are:
 *
 *  1. **The success envelope.** Every 2xx body is `{ data: … }` (the
 *     backend's `ResponseInterceptor`), and `ApiClient` does *not*
 *     unwrap it — `client.test.ts` asserts raw bodies. So the unwrap
 *     happens here, in `unwrap`, rather than in the shared transport
 *     where it would break every other feature's fixtures at once.
 *  2. **`code`, not status.** 401 `invalid_credentials` and 403
 *     `email_unverified` are both ordinary login failures, and their
 *     statuses normalize to two different `ApiError.kind`s — one of
 *     which every permission failure in the app also uses. `toAuthError`
 *     branches on the envelope's machine code instead.
 *  3. **A 2FA login is a success.** `POST /auth/login` answers
 *     `{ requiresOtp: true, otpToken }` with 200 and no cookie. The
 *     pages branch on a thrown `otp_required`, so `login` returns the
 *     outcome and `AuthProvider` does the throwing — see `LoginOutcome`.
 */

// ── The transport ───────────────────────────────────────────────────────

/**
 * A second, handler-free client used for `POST /auth/refresh` alone.
 *
 * **This is not a duplicate — it is what stops a deadlock.** `ApiClient`
 * routes any 401 through `refreshOnce()`, which memoizes the in-flight
 * refresh promise before awaiting it. If the refresh request itself went
 * through the same client and answered 401 (an expired or replayed
 * cookie — the common case), it would re-enter `refreshOnce()`, find the
 * promise it is *itself* the body of, and await it forever. The session
 * would hang rather than log out.
 *
 * Handler-free is also correct on its own terms: a failed refresh is
 * terminal by definition (backend ADR-013), so there is nothing a retry
 * could recover.
 */
const refreshClient = new ApiClient(env.apiBaseUrl);

/** Every successful body is `{ data: … }` (backend API §0.2). */
interface Envelope<T> {
  readonly data: T;
}

function unwrap<T>(envelope: Envelope<T>): T {
  return envelope.data;
}

// ── Response DTOs, transcribed from the backend ─────────────────────────

/** `LoginService.SessionUserPayload` — `role`/`permissions` are loose strings. */
interface SessionUserDto {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: string;
  /** The staff role a custom role derives from, else null. Not used yet (#128). */
  readonly baseRole?: string | null;
  readonly permissions: readonly string[];
}

/** `LoginService.AuthenticatedPayload` — login, otp/verify and refresh all return it. */
interface AuthenticatedPayloadDto {
  readonly user: SessionUserDto;
  readonly accessToken: string;
  readonly expiresIn: number;
}

interface OtpChallengeDto {
  readonly requiresOtp: true;
  readonly otpToken: string;
}

type LoginResponseDto = AuthenticatedPayloadDto | OtpChallengeDto;

function isOtpChallenge(body: LoginResponseDto): body is OtpChallengeDto {
  return 'requiresOtp' in body;
}

// ── Narrowing the backend's strings onto the frontend's unions ──────────

/**
 * The full `Permission` union (`types/auth`). Kept as a Set so an unknown
 * permission is *dropped* rather than fatal: the backend seeds 23 and the
 * frontend may name fewer, and a capability the UI cannot render is a feature
 * that has not shipped yet, not a reason to refuse the sign-in.
 */
const PERMISSIONS: ReadonlySet<string> = new Set<Permission>([
  'patients.view',
  'patients.revealIdentity',
  'patients.insurance.view_full',
  'records.view',
  'records.edit',
  'prescriptions.create',
  'labs.review',
  'appointments.manageOwn',
  'appointments.reassign',
  'appointments.cancelAdministratively',
  'messages.send',
  'communications.viewMetadata',
  'communications.viewContent',
  'communications.resolveFlags',
  'doctors.manage',
  'doctors.verify',
  'patients.manageAccounts',
  'roles.manage',
  'settings.manageSystem',
  'integrations.manage',
  'logs.view',
  'logs.export',
  'ai.use',
]);

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

/**
 * An unknown *role*, unlike an unknown permission, is fatal: the whole
 * route tree is selected by it, so there is no safe way to render a
 * session we cannot place. It is refused as `UnsupportedRoleError`, which
 * the login page names (DEC-013), and `adoptOrRefuse` closes the server
 * session the refusal would otherwise leave open.
 */
function toSessionUser(dto: SessionUserDto): SessionUser {
  if (!isRole(dto.role)) throw new UnsupportedRoleError(dto.role);
  return {
    id: dto.id,
    name: dto.name,
    email: dto.email,
    role: dto.role,
    permissions: dto.permissions.filter((p): p is Permission => PERMISSIONS.has(p)),
  };
}

function toSession(dto: AuthenticatedPayloadDto): AuthSession {
  return {
    user: toSessionUser(dto.user),
    accessToken: dto.accessToken,
    expiresIn: dto.expiresIn,
  };
}

// ── Error mapping ───────────────────────────────────────────────────────

const AUTH_CODES: ReadonlySet<string> = new Set<AuthErrorCode>([
  'invalid_credentials',
  'email_unverified',
  'otp_required',
  'otp_invalid',
  'email_taken',
  'token_invalid',
  'weak_password',
  'rate_limited',
  // ADR-035. Without these three the pages fall through to their generic
  // message and a suspended clinician is told "something went wrong",
  // which is exactly the case where a specific message matters.
  'account_inactive',
  'two_factor_required',
  'professional_number_taken',
]);

/**
 * Normalized `ApiError` → the coded `AuthError` the pages branch on.
 *
 * Errors already leave `ApiClient` normalized through `api/errors.ts`;
 * this only re-labels the ones the auth screens have a specific message
 * for. Anything else (network, server, an unrecognised code) is rethrown
 * untouched so the pages fall through to their generic message — the
 * same behaviour they have on the mock path for an unexpected throw.
 *
 * Exported for `endpoints/invitations.ts` (ADR-035 §5), which is a second
 * adapter over the same error vocabulary — a `token_invalid` from an
 * invitation must reach the page as the same `AuthError` a reset link
 * produces, and a second copy of this mapping would be a second thing to
 * keep in step.
 */
export function toAuthError(error: unknown): unknown {
  if (!isApiError(error)) return error;

  if (error.code !== undefined && AUTH_CODES.has(error.code)) {
    return new AuthError(error.code as AuthErrorCode);
  }

  // A validation failure on a password field is the policy talking
  // (backend `passwordPolicyErrors`); the reset screen renders it as a
  // weak-password error rather than as a generic one.
  if (error.kind === 'validation' && 'password' in error.fieldErrors) {
    return new AuthError('weak_password');
  }

  if (error.kind === 'rate_limited') return new AuthError('rate_limited');

  return error;
}

/** Runs `call`, mapping any auth-shaped failure onto an `AuthError`. */
async function mapErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toAuthError(error);
  }
}

// ── The service ─────────────────────────────────────────────────────────

/**
 * Adopts a session for the rest of the app: the access token goes into
 * `ApiClient`'s memory (FE §6.2 — nowhere else may hold it) so every
 * subsequent request carries it.
 */
function adopt(session: AuthSession): AuthSession {
  apiClient.setAccessToken(session.accessToken);
  return session;
}

/**
 * `adopt(toSession(dto))`, except for a role this client cannot place. The
 * server has already issued a session for it — an access token and the
 * httpOnly refresh cookie — so refusing it on screen and leaving it open
 * would keep a refresh cookie alive for a sign-in the user was told failed.
 * It is signed out, best-effort, before the refusal is thrown.
 */
async function adoptOrRefuse(dto: AuthenticatedPayloadDto): Promise<AuthSession> {
  try {
    return adopt(toSession(dto));
  } catch (error) {
    if (error instanceof UnsupportedRoleError) await postLogout(sessionClient(dto.accessToken));
    throw error;
  }
}

// ── Ending a session on the server ──────────────────────────────────────

/** Short, because a sign-in made meanwhile waits for it (`withRefreshCookie`). */
const SIGN_OUT_TIMEOUT_MS = 10_000;

/** A client that carries one session's token and touches no other session. */
function sessionClient(accessToken: string): ApiClient {
  const client = new ApiClient(env.apiBaseUrl);
  client.setAccessToken(accessToken);
  return client;
}

/**
 * The session a sign-out has yet to end, by its own token: the server clears
 * the cookie even when it could not revoke the session, and then a retry has
 * nothing else to name it with. In memory only, and gone at the next sign-in.
 */
let ending: { readonly userId: string | null; readonly client: ApiClient } | null = null;

/**
 * Whether a refused refresh means that the session is over: a 401, or the 403
 * a staff account gets once its time to set up two-factor has run out (#404),
 * which ends its session on the server. Any other failure says nothing.
 */
function sessionOver(error: unknown): boolean {
  return isApiError(error) && (error.kind === 'auth' || error.code === 'two_factor_required');
}

/** `null` is the server saying that this token no longer opens anything. */
async function postLogout(client: ApiClient): Promise<'ended' | 'unconfirmed' | null> {
  try {
    await client.post<void>('/auth/logout', undefined, { timeoutMs: SIGN_OUT_TIMEOUT_MS });
    return 'ended';
  } catch (error) {
    return isApiError(error) && error.kind === 'auth' ? null : 'unconfirmed';
  }
}

/**
 * Ends the session behind the refresh cookie, if it is still `userId`'s. The
 * cookie does not say whose it is, so it is exchanged first; `wanted` is asked
 * again after that, because a sign-in may have replaced the session meanwhile.
 */
async function endCookieSession(
  userId: string | null,
  stillWanted: () => boolean,
): Promise<SignOutOutcome> {
  // A sign-in holds its token a moment before the app counts it as one.
  const wanted = () => !apiClient.holdsSession && stillWanted();
  if (!wanted()) return 'superseded';
  let dto: AuthenticatedPayloadDto;
  try {
    dto = unwrap(
      await refreshClient.post<Envelope<AuthenticatedPayloadDto>>('/auth/refresh', undefined, {
        timeoutMs: SIGN_OUT_TIMEOUT_MS,
      }),
    );
  } catch (error) {
    if (!sessionOver(error)) return 'unconfirmed';
    if (ending === null || ending.userId !== userId) return 'ended';
    if (!wanted()) return 'superseded';
    return (await postLogout(ending.client)) ?? 'ended';
  }
  if (dto.user.id !== userId || !wanted()) return 'superseded';
  return (await postLogout(sessionClient(dto.accessToken))) ?? 'ended';
}

let cookieTurn: Promise<unknown> = Promise.resolve();

/** A turn passes on after this, finished or not: an answer can stall half-way. */
const TURN_LIMIT_MS = 30_000;

/**
 * Runs what signs in and what signs out one at a time. Both answer with a
 * `Set-Cookie`, so a sign-out still on its way when the next user signs in
 * could take the new session's cookie with it. Across tabs where the browser
 * has Web Locks, within this tab where it does not.
 */
async function withRefreshCookie<T>(run: () => Promise<T>): Promise<T> {
  let result: Promise<T> | undefined;
  const turn = () =>
    new Promise<void>((done) => {
      const limit = setTimeout(done, TURN_LIMIT_MS);
      const finish = () => {
        clearTimeout(limit);
        done();
      };
      result = run();
      result.then(finish, finish);
    });
  if ('locks' in navigator) {
    // A browser may refuse the lock itself; that must not refuse a sign-in.
    await navigator.locks.request('medora.refresh-cookie', turn).catch(() => undefined);
  }
  if (result === undefined) {
    const mine = cookieTurn.then(turn);
    cookieTurn = mine;
    await mine;
  }
  return result as unknown as Promise<T>;
}

/**
 * A sign-in, as opposed to a refresh: one over a session that is still held (a
 * locked one) ends it, so a late answer to the previous account's request
 * reaches nobody.
 */
function startSession(dto: AuthenticatedPayloadDto): Promise<AuthSession> {
  dropSession();
  ending = null;
  return adoptOrRefuse(dto);
}

/** `mapErrors`, for a call that may answer with a new refresh cookie. */
function signingIn<T>(call: () => Promise<T>): Promise<T> {
  return mapErrors(() => withRefreshCookie(call));
}

/** The shared in-flight refresh — see `restore` for why it must be shared. */
let restoreInFlight: {
  readonly answer: Promise<AuthSession | null>;
  readonly abort: AbortController;
} | null = null;

/**
 * Lets go of the session this tab holds: its token, and a refresh still on its
 * way, whose late answer would otherwise put that session's token, and its
 * cookie, in place of the next one's.
 */
function dropSession(): void {
  restoreInFlight?.abort.abort();
  restoreInFlight = null;
  apiClient.setAccessToken(null);
}

async function runRestore(signal: AbortSignal): Promise<AuthSession | null> {
  try {
    const body = await refreshClient.post<Envelope<AuthenticatedPayloadDto>>(
      '/auth/refresh',
      undefined,
      { signal },
    );
    return signal.aborted ? null : await adoptOrRefuse(unwrap(body));
  } catch (error) {
    if (signal.aborted) return null;
    // Only the server's refusal means "no session". A network failure is
    // transient — the refresh cookie may still be valid — so it rejects and
    // the caller decides: boot shows the sign-in screen (a reload recovers),
    // the 401 handler keeps the session (Phase 3 QA H2).
    if (sessionOver(error)) return null;
    throw error;
  }
}

export const httpAuthService: AuthService = {
  /**
   * Boot restore is a refresh: the access token lives in memory and did
   * not survive the reload, but the httpOnly cookie did. A 401 here is
   * the ordinary "no session" answer, not an error worth surfacing.
   *
   * Single-flight, and that is load-bearing rather than an optimization.
   * The backend rotates the refresh token on every use and treats the
   * previous one, re-presented, as theft — revoking the whole session
   * family. So two *concurrent* restores do not merely waste a request:
   * the second replays the token the first just retired and logs the user
   * out. React's `StrictMode` double-invokes the provider's boot effect in
   * development, which is exactly that scenario, and it was observed
   * against the live API before this guard existed.
   */
  restore(): Promise<AuthSession | null> {
    if (restoreInFlight === null) {
      const abort = new AbortController();
      const flight = {
        abort,
        answer: runRestore(abort.signal).finally(() => {
          if (restoreInFlight === flight) restoreInFlight = null;
        }),
      };
      restoreInFlight = flight;
    }
    return restoreInFlight.answer;
  },

  async login(input: LoginInput): Promise<LoginOutcome> {
    return signingIn(async () => {
      const body = await apiClient.post<Envelope<LoginResponseDto>>('/auth/login', {
        email: input.email,
        password: input.password,
        rememberMe: input.rememberMe,
      });
      const payload = unwrap(body);

      if (isOtpChallenge(payload)) {
        return { kind: 'otp', otpToken: payload.otpToken };
      }
      return { kind: 'session', session: await startSession(payload) };
    });
  },

  async verifyOtp(code: string, pending: PendingSignIn | null): Promise<AuthSession> {
    // The challenge handle, not the code, is what identifies the sign-in
    // being completed. Without it there is nothing to complete.
    if (!pending?.otpToken) throw new AuthError('otp_invalid', 'No challenge in progress');

    return signingIn(async () => {
      const body = await apiClient.post<Envelope<AuthenticatedPayloadDto>>('/auth/otp/verify', {
        otpToken: pending.otpToken,
        code,
      });
      return startSession(unwrap(body));
    });
  },

  /**
   * Owner decision R1 — served only by an API built from `backend`
   * (`8992a208`). The code is sent trimmed and otherwise as typed: the
   * server normalises case, spaces and the dash, and a value not shaped
   * like a code is an ordinary wrong code (401 `otp_invalid`), never a 422
   * that would tell a guesser which inputs are worth trying. Against an API
   * without the route the 404 reaches the page untouched, which names it
   * as a failure it could not complete, not as a wrong code.
   */
  async redeemRecoveryCode(
    recoveryCode: string,
    pending: PendingSignIn | null,
  ): Promise<AuthSession> {
    if (!pending?.otpToken) throw new AuthError('otp_invalid', 'No challenge in progress');

    return signingIn(async () => {
      const body = await apiClient.post<Envelope<AuthenticatedPayloadDto>>('/auth/otp/recovery', {
        otpToken: pending.otpToken,
        recoveryCode: recoveryCode.trim(),
      });
      return startSession(unwrap(body));
    });
  },

  async resendOtp(pending: PendingSignIn | null): Promise<void> {
    if (!pending?.otpToken) throw new AuthError('otp_invalid', 'No challenge in progress');
    await mapErrors(() => apiClient.post<void>('/auth/otp/resend', { otpToken: pending.otpToken }));
  },

  /**
   * Verification does not sign anyone in — the backend answers 204 and
   * the user signs in afterwards. Returning `null` is what routes
   * `VerifyEmailPage` to its "Continue to sign in" state.
   */
  async verifyEmail(token: string): Promise<AuthSession | null> {
    await mapErrors(() => apiClient.post<void>('/auth/verify-email', { token }));
    return null;
  },

  async resendVerification(pending: PendingSignIn | null): Promise<void> {
    // Takes an address, not a token: the user is on this page precisely
    // because they never opened the first message.
    if (!pending?.email) {
      throw new AuthError('token_invalid', 'No address to resend a verification to');
    }
    await mapErrors(() =>
      apiClient.post<void>('/auth/verification/resend', { email: pending.email }),
    );
  },

  /**
   * `POST /auth/register` (ADR-035 §4).
   *
   * The professional block is spread only on the doctor branch, and the
   * discriminant is what makes that safe — a patient body cannot carry a
   * registration number even by accident, because the union has no field
   * for one to come from.
   *
   * `registrationExpiresOn` is dropped when empty rather than sent as
   * `''`: the form's date input yields an empty string when untouched,
   * and the server's schema is `.optional()`, not "optional or blank".
   */
  async register(input: RegisterInput): Promise<RegisterResult> {
    return mapErrors(async () => {
      const body = await apiClient.post<Envelope<RegisterResult>>('/auth/register', {
        firstName: input.firstName,
        lastName: input.lastName,
        email: input.email,
        phone: input.phone,
        password: input.password,
        role: input.role,
        acceptTerms: input.acceptTerms,
        acceptPrivacy: input.acceptPrivacy,
        ...(input.role === 'doctor'
          ? {
              professionalRegistrationNumber: input.professionalRegistrationNumber,
              professionalCategory: input.professionalCategory,
              specialty: input.specialty,
              ...(input.registrationExpiresOn === undefined || input.registrationExpiresOn === ''
                ? {}
                : { registrationExpiresOn: input.registrationExpiresOn }),
            }
          : {}),
      });
      return unwrap(body);
    });
  },

  async forgotPassword(email: string): Promise<void> {
    await mapErrors(() =>
      apiClient.post<Envelope<{ accepted: true }>>('/auth/forgot-password', { email }),
    );
  },

  async resetPassword(token: string, password: string): Promise<void> {
    await mapErrors(() => apiClient.post<void>('/auth/reset-password', { token, password }));
  },

  /**
   * `POST /me/password/verify` — the lock screen's re-authentication
   * (A-12a, `docs/handoff/auth-seam.md` §4.1). Served only by an API built
   * from `backend` (commit `4c6458d9`).
   *
   * It checks the password **for the session that is already open** and
   * answers 204 with no token and no cookie, so it resolves `null` and the
   * held session resumes. A two-factor account unlocks in place: the
   * session already passed its second factor at sign-in.
   *
   *  · 401 `invalid_credentials` — a wrong password. It is not a token
   *    failure, so `ApiClient` does not spend a refresh on it (M39.4).
   *  · 429 — the guess reached the sign-in lockout, which this route
   *    shares, and the server **revoked this session**. The access token
   *    is dropped here and {@link ReauthLockoutError} tells the lock
   *    screen there is nothing left to unlock.
   *  · 404 — an API built from `main`, which has no such route. Unlocking
   *    falls back to what it spent before the route existed: a real
   *    `POST /auth/login`, which checks the password but mints a second
   *    session, and which cannot complete a two-factor account
   *    (`otp_required`). The fallback goes when `backend` reaches `main`.
   */
  async reauthenticate(email: string, password: string): Promise<AuthSession | null> {
    try {
      await apiClient.post<void>('/me/password/verify', { password });
      return null;
    } catch (error) {
      if (isApiError(error) && error.kind === 'not_found') {
        const outcome = await this.login({ email, password, rememberMe: false });
        if (outcome.kind === 'otp') throw new AuthError('otp_required');
        return outcome.session;
      }
      if (isApiError(error) && error.kind === 'rate_limited') {
        apiClient.setAccessToken(null);
        throw new ReauthLockoutError();
      }
      throw toAuthError(error);
    }
  },

  async reportActivity(secondsAgo: number): Promise<void> {
    await apiClient.post<void>('/me/sessions/activity', { secondsAgo });
  },

  logout(userId: string | null, wanted = () => true): Promise<SignOutOutcome> {
    const client = apiClient.leave();
    if (client !== null) ending = { userId, client };
    dropSession();
    return withRefreshCookie(async () => {
      const answer = client === null ? null : await postLogout(client);
      // An access token lives 15 minutes, so it may have expired unnoticed.
      if (client !== null && answer === null) ending = null;
      const outcome = answer ?? (await endCookieSession(userId, wanted));
      if (outcome !== 'unconfirmed') ending = null;
      return outcome;
    });
  },

  finishLogout(userId: string | null, wanted: () => boolean): Promise<SignOutOutcome> {
    return withRefreshCookie(async () => {
      const outcome = await endCookieSession(userId, wanted);
      if (outcome !== 'unconfirmed' && ending?.userId === userId) ending = null;
      return outcome;
    });
  },

  tabsShareSession: true,

  /**
   * Nothing to do: the httpOnly refresh cookie is the durable half of
   * the session and only the server can write it, and `rememberMe`
   * already reached it in the login body, where it chose the TTL.
   */
  persist(): void {},

  clear(): void {
    dropSession();
  },
};
