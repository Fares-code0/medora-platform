import { assertMockTransportAllowed } from '@/configs/demo-isolation';
import { env } from '@/configs/env';

import { normalizeHttpError, normalizeNetworkError } from './errors';
import { malformedResponse } from './http';

/**
 * ApiClient — FRONTEND_ARCHITECTURE.md §10.1.
 * fetch-based transport with auth-header injection and normalized errors.
 * The access token lives in memory only (§6.2) and is set by the auth
 * feature via `setAccessToken`; no other module may read or store it.
 *
 * The 401 → single-flight refresh → replay interceptor is registered by the
 * auth feature via `setUnauthorizedHandler`.
 */

type UnauthorizedHandler = () => Promise<string | null>;

/** `sentAt` is the refused request's own start, on `performance.now()`. */
type SessionLockedHandler = (sentAt: number) => void;

/** Per-request options a caller may pass alongside the path. */
export interface RequestOptions {
  /** Cancels the request — TanStack Query passes one to every `queryFn`. */
  readonly signal?: AbortSignal;
  /**
   * Sent as `Idempotency-Key` (API §0.5, ADR-014; RM M39.3). On a route the
   * server marks `@Idempotent()`, a repeat of the same request with the same
   * key returns the stored result instead of executing again. The caller
   * owns the key's lifetime: one key per *intent*, reused when that intent
   * is retried, never shared with a different request (the server answers
   * 422 `idempotency_key_reused`). A server that does not implement it
   * ignores the header, so the request behaves exactly as without it.
   */
  readonly idempotencyKey?: string;
  /**
   * Sent as `If-Match` (ADR-055): the version this write was prepared
   * against (`ifVersion` in `api/http.ts`). The server refuses it with 412
   * `precondition_failed` when the row has changed since.
   */
  readonly ifMatch?: string;
  /**
   * Overrides the default 30 s timeout for this one request, in ms. Meant for
   * a request that is slow by nature — a multipart upload — not to paper over
   * a slow endpoint. A timeout ends the request exactly as before: aborted,
   * then reported as a network error.
   */
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The timeout for a multipart upload (`PUT /me/profile/photo`, `POST /files`;
 * the server accepts up to 10 MB). 30 s suits JSON but not a 10 MB body on a
 * slow uplink: at 1 Mbit/s the body alone takes ~84 s, so the default aborted
 * an upload that was still progressing. 120 s covers that case with headroom
 * and still ends a request that has truly stalled.
 */
export const UPLOAD_TIMEOUT_MS = 120_000;

interface TransportOptions {
  params?: Record<string, unknown>;
  body?: unknown;
  signal?: AbortSignal;
  idempotencyKey?: string;
  ifMatch?: string;
  timeoutMs?: number;
}

/** The caller's options, minus the keys it left unset (exactOptionalPropertyTypes). */
function transportOptions(options: RequestOptions): TransportOptions {
  return {
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
    ...(options.ifMatch === undefined ? {} : { ifMatch: options.ifMatch }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
  };
}

/**
 * The 401 codes that mean "the access token is missing, expired or
 * revoked" — the only 401s a refresh can fix.
 *
 * The backend also answers 401 for ordinary business rejections: a wrong
 * password at `/auth/login` or `/me/password` (`invalid_credentials`) and a
 * wrong TOTP code (`otp_invalid`). Refreshing on those spent a rotation for
 * nothing and *replayed* the rejected POST, so a mistyped current password
 * reached the server twice. Its access-token guard throws
 * `AppException.unauthorized()`, whose code is `unauthorized`; a body with
 * no code at all (a proxy, or an older server) is treated the same way,
 * because assuming expiry is the safe reading when nothing says otherwise.
 */
const TOKEN_FAILURE_CODES: ReadonlySet<string> = new Set(['unauthorized']);

/**
 * The 401 of a session that went unused past the server's idle limit. It is
 * alive, so a refresh changes nothing: only the lock screen's password does.
 */
const SESSION_LOCKED_CODE = 'session_locked';

async function isTokenFailure(response: Response): Promise<boolean> {
  try {
    const body = (await response.clone().json()) as { readonly code?: unknown };
    return typeof body.code !== 'string' || TOKEN_FAILURE_CODES.has(body.code);
  } catch {
    return true;
  }
}

/**
 * A success body, read so that every failure still leaves as an `ApiError`
 * (FRONTEND_ARCHITECTURE §10.2). An empty body is `undefined`, as a 204 is —
 * the strict readers in `api/http.ts` refuse it where data was expected. A
 * body that is not JSON is `malformed_response`: an SPA host's catch-all
 * rewrite answers a mistyped `VITE_API_BASE_URL` with `200 index.html`, and
 * that used to escape as a raw `SyntaxError` no error state recognises. The
 * `ref` names no path, so no patient handle reaches an error report.
 */
async function readJsonBody<T>(response: Response): Promise<T> {
  let text: string;
  try {
    text = await response.text();
  } catch {
    // Cut off mid-body: the server answered 2xx, so a write was applied.
    throw malformedResponse('response body');
  }
  if (text.trim() === '') return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw malformedResponse('response body');
  }
}

/**
 * The answer to a request whose session has since ended: none. Resolving
 * would let a save made before sign-out write its patient data into the cache
 * after `AuthProvider` cleared it, and rejecting would tell whoever signs in
 * next that someone else's change failed. The request itself is not aborted:
 * the server may still be applying it.
 */
function abandoned(): Promise<never> {
  return new Promise<never>(() => undefined);
}

/**
 * Requests that start or end a session rather than belong to one. Their answer
 * is always delivered: an older refresh landing beside them moves the session
 * counter, and dropping theirs would leave the sign-in form, or a sign-out,
 * waiting for good.
 */
const SESSION_BOUNDARY = /^\/auth\/(login|logout|otp\/)/;

interface Credential {
  readonly token: string | null;
  readonly session: number;
}

export class ApiClient {
  private accessToken: string | null = null;
  /** Counts sessions, so a late answer is matched to the session that asked. */
  private session = 0;
  /** The session just signed out of, for what was asked in the same instant. */
  private leaving: Credential | null = null;
  private onUnauthorized: UnauthorizedHandler | null = null;
  private onSessionLocked: SessionLockedHandler | null = null;
  private refreshInFlight: Promise<string | null> | null = null;

  constructor(private readonly baseUrl: string) {}

  /** Called exclusively by the auth feature. */
  setAccessToken(token: string | null): void {
    // Dropping a held token is how a session ends here (sign-out, a refused
    // refresh); a rotated token is the same session continuing.
    if (token === null && this.accessToken !== null) {
      this.session += 1;
      // Whoever comes next does not wait for this session's refresh.
      this.refreshInFlight = null;
    }
    if (token !== null && this.accessToken === null) {
      this.leaving = null;
      // Nor may anything sent between two sessions, without a token. Before
      // the first one there is nobody to confuse it with, and a refresh asked
      // for by a request here continues the session it belongs to.
      if (this.session > 0 && this.refreshInFlight === null) this.session += 1;
    }
    this.accessToken = token;
  }

  /** Whether someone is signed in here, also before the app has said so. */
  get holdsSession(): boolean {
    return this.accessToken !== null;
  }

  /**
   * Lets the session go at the user's own sign-out, and returns its credential
   * on a client of its own, or `null` without one. That is for the sign-out
   * call, whose answer must neither refresh nor replay anything under whichever
   * account signs in next. Called by the auth feature only.
   */
  leave(): ApiClient | null {
    if (!this.accessToken) return null;
    const client = new ApiClient(this.baseUrl);
    client.accessToken = this.accessToken;
    // A save asked for just before the sign-out only reaches `fetch` a moment
    // after it. It is still that session's, and must not pass for the next's.
    const leaving = { token: this.accessToken, session: this.session };
    this.leaving = leaving;
    setTimeout(() => {
      if (this.leaving === leaving) this.leaving = null;
    });
    this.setAccessToken(null);
    return client;
  }

  /** Registers the single-flight refresh handler (Phase 4). */
  setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
    this.onUnauthorized = handler;
  }

  /** Registers what locks the screen when the server says the session is locked. */
  setSessionLockedHandler(handler: SessionLockedHandler | null): void {
    this.onSessionLocked = handler;
  }

  get<T>(path: string, params?: Record<string, unknown>, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('GET', path, {
      ...(params === undefined ? {} : { params }),
      ...transportOptions(options),
    });
  }

  post<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, { body, ...transportOptions(options) });
  }

  put<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PUT', path, { body, ...transportOptions(options) });
  }

  patch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('PATCH', path, { body, ...transportOptions(options) });
  }

  /**
   * A body on `DELETE` is unusual but deliberate where the API uses it: a
   * removal that must carry its reason (BR-DEC-003) keeps its verb.
   */
  delete<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('DELETE', path, {
      ...(body === undefined ? {} : { body }),
      ...transportOptions(options),
    });
  }

  private async request<T>(
    method: string,
    path: string,
    options: TransportOptions,
    isRetry = false,
  ): Promise<T> {
    // M1: a mock-only build (the public demo) sends nothing, ever. Checked
    // before the URL exists, so no request — and no refresh replay — can start.
    assertMockTransportAllowed(method);
    const { token, session } = this.credentialFor(path);
    const sentAt = performance.now();
    const outlived = () => session !== this.session && !SESSION_BOUNDARY.test(path);
    const url = new URL(path.replace(/^\//, ''), `${this.baseUrl.replace(/\/?$/, '/')}`);
    if (options.params) {
      for (const [key, value] of Object.entries(options.params)) {
        if (
          (typeof value === 'string' && value !== '') ||
          typeof value === 'number' ||
          typeof value === 'boolean'
        ) {
          url.searchParams.set(key, String(value));
        }
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const { signal } = options;
    const cancel = (): void => controller.abort();
    signal?.addEventListener('abort', cancel);

    let response: Response;
    try {
      // A request the caller cancelled is not a network failure: rethrow the
      // AbortError so TanStack Query treats it as a cancellation and never
      // renders an error state for a query nobody is waiting on any more.
      if (signal?.aborted === true) throw signal.reason;
      response = await fetch(url, {
        method,
        credentials: 'include', // httpOnly refresh cookie (§6.2)
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'X-Correlation-Id': crypto.randomUUID(),
          // A multipart body sets its own Content-Type, boundary included;
          // naming one here would drop the boundary and the server could
          // not read the parts.
          ...(options.body !== undefined && !(options.body instanceof FormData)
            ? { 'Content-Type': 'application/json' }
            : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          // Replayed unchanged by the 401 → refresh → retry path below, which
          // is what makes that retry safe on a route that already executed.
          ...(options.idempotencyKey === undefined
            ? {}
            : { 'Idempotency-Key': options.idempotencyKey }),
          ...(options.ifMatch === undefined ? {} : { 'If-Match': options.ifMatch }),
        },
        ...(options.body === undefined
          ? {}
          : {
              body: options.body instanceof FormData ? options.body : JSON.stringify(options.body),
            }),
      });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      if (outlived()) return await abandoned();
      throw normalizeNetworkError();
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }

    // Before the 401 handling below, so that a late 401 neither refreshes nor
    // replays under whichever account has signed in since.
    if (outlived()) return abandoned();

    if (
      response.status === 401 &&
      this.onUnauthorized &&
      !isRetry &&
      (await isTokenFailure(response))
    ) {
      const newToken = await this.refreshOnce();
      // A refused refresh ends the session itself, and a token with another
      // session means a new sign-in. Either way the screen that asked is gone.
      if (outlived()) return abandoned();
      if (newToken) {
        return this.request<T>(method, path, options, true);
      }
    }

    if (!response.ok) {
      const failure = await normalizeHttpError(response);
      if (outlived()) return abandoned();
      if (response.status === 401 && failure.code === SESSION_LOCKED_CODE) {
        this.onSessionLocked?.(sentAt);
      }
      throw failure;
    }

    if (response.status === 204) {
      return undefined as T;
    }
    const body = await readJsonBody<T>(response);
    return outlived() ? abandoned() : body;
  }

  private credentialFor(path: string): Credential {
    // The auth routes are what the sign-in page itself calls.
    if (this.leaving !== null && !path.startsWith('/auth/')) return this.leaving;
    return { token: this.accessToken, session: this.session };
  }

  /** Single-flight refresh: concurrent 401s share one refresh promise. */
  private async refreshOnce(): Promise<string | null> {
    if (!this.onUnauthorized) return null;
    if (this.refreshInFlight === null) {
      const refresh = this.onUnauthorized().finally(() => {
        if (this.refreshInFlight === refresh) this.refreshInFlight = null;
      });
      this.refreshInFlight = refresh;
    }
    return this.refreshInFlight;
  }
}

export const apiClient = new ApiClient(env.apiBaseUrl);
