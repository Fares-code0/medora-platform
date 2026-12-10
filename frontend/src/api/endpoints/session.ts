import { apiClient } from '@/api/client';

/**
 * `GET /auth/session` — WEB-1 (CLIENTS_CHECKLIST, DR-02).
 *
 * Read for one field only: the doctor's active hospital, for display in the
 * shell. The session itself (user, role, permissions) still comes from
 * `POST /auth/refresh` and the sign-in routes in `auth.ts`; nothing here
 * changes `SessionUser` or the auth lifecycle.
 *
 * `activeHospital` is non-null only for a doctor with exactly one active
 * employment. `null` is ambiguous (no employment, more than one, suspended,
 * a failed lookup) and the API gives no reason, so the client renders
 * nothing rather than guessing. It is display information, not an
 * authorization boundary (backend Phase 22 shadow mode).
 *
 * `adminScope` is read for one purpose only: routing an administrator to the
 * Platform Admin (`/admin`) or the Hospital Admin (`/hospital-admin`)
 * workspace (#120; #16 is decided). It is not displayed as the doctor's
 * active hospital is, and it is never an authorization boundary: the server
 * refuses a platform route to a Hospital Admin and confines a hospital route
 * to its own hospital whatever this client does.
 */

export interface ActiveHospital {
  readonly id: string;
  readonly name: string;
}

/**
 * Query keys for the active hospital. They live here, beside the read, so
 * `AuthProvider` can re-sync the answer after a token refresh (#35) without
 * importing the sidebar hook that reads `useAuth`, which would be a cycle.
 */
export const activeHospitalKeys = {
  all: ['session', 'active-hospital'] as const,
  forUser: (userId: string) => ['session', 'active-hospital', userId] as const,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The active hospital from a `{ data: … }` body, or `null`. Strict: anything
 * but an object with a non-empty string `id` and `name` is treated as no
 * hospital, so a malformed answer can never render a made-up name.
 */
export function readActiveHospital(body: unknown): ActiveHospital | null {
  if (!isRecord(body) || !isRecord(body['data'])) return null;
  const hospital = body['data']['activeHospital'];
  if (!isRecord(hospital)) return null;
  const { id, name } = hospital;
  if (!nonEmptyString(id) || !nonEmptyString(name)) return null;
  return { id, name };
}

/**
 * An administrator's server-resolved scope. `null` is the server's answer for
 * an administrator with no resolvable scope (none assigned, or an ambiguous
 * assignment); the server refuses every administrative route to such an
 * account, so the client routes it nowhere either.
 */
export type AdminScope =
  { readonly type: 'platform' } | { readonly type: 'hospital'; readonly hospital: ActiveHospital };

/**
 * The admin scope from a `{ data: … }` body. Strict in the same way as
 * `readActiveHospital`: an unknown `type`, or a hospital scope without a
 * well-formed hospital, reads as `null` — no scope — and never as platform.
 * Failing closed here keeps a malformed answer from opening the wider tier.
 */
export function readAdminScope(body: unknown): AdminScope | null {
  if (!isRecord(body) || !isRecord(body['data'])) return null;
  const scope = body['data']['adminScope'];
  if (!isRecord(scope)) return null;
  if (scope['type'] === 'platform') return { type: 'platform' };
  if (scope['type'] !== 'hospital' || !isRecord(scope['hospital'])) return null;
  const { id, name } = scope['hospital'];
  if (!nonEmptyString(id) || !nonEmptyString(name)) return null;
  return { type: 'hospital', hospital: { id, name } };
}

export async function fetchAdminScope(signal?: AbortSignal): Promise<AdminScope | null> {
  const body = await apiClient.get<unknown>(
    '/auth/session',
    undefined,
    signal === undefined ? {} : { signal },
  );
  return readAdminScope(body);
}

export async function fetchActiveHospital(signal?: AbortSignal): Promise<ActiveHospital | null> {
  const body = await apiClient.get<unknown>(
    '/auth/session',
    undefined,
    signal === undefined ? {} : { signal },
  );
  return readActiveHospital(body);
}
