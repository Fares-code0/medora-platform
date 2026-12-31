/**
 * Tenant context for Row-Level Security (multi-hospital §2.15, fix-list
 * item 21; RLS_BACKEND_CONTRACT.md).
 *
 * The context lives in an `AsyncLocalStorage` store opened per request (and
 * per job unit). `TenantContextAdapter` reads it and opens every database
 * transaction — explicit or the implicit one around a single statement —
 * with transaction-local `set_config(…, true)` calls, so a pooled
 * connection never carries one request's tenant into the next.
 *
 * No context means no settings, and the policies fail closed.
 *
 * **Signed context (D-01, security audit F-01 / F-08).** The settings are a
 * claim the database must not take on trust: any SQL running as the runtime
 * role can call `set_config` itself. So the application signs what it sets —
 * `app.ctx_sig = v1.<key id>.<expiry>.<HMAC-SHA256>` over every context
 * setting a policy reads — with `DATABASE_CONTEXT_KEY`, and a RESTRICTIVE
 * policy on every RLS table (`signed_tenant_context`, migration
 * 20261205190000) admits a statement only when `app_rls.context_ok()`
 * verifies that signature against the copy of the key in an owner-only
 * schema. A forged, tampered, expired or unsigned context sees and writes
 * nothing. See docs/multi-hospital/DATABASE_ROLES.md §6.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, createHmac } from 'node:crypto';

/**
 * `self`: a signed-in caller with no tenant (an administrator without a
 * scope, a doctor or staff member outside clinical standing). The database
 * treats it as no scope at all — every tenant clause is false — but knows
 * the user, so the rows that are theirs by identity (their own uploads,
 * notifications, conversations) still work.
 */
export type TenantScope = 'hospital' | 'platform' | 'patient' | 'system' | 'self';

export interface TenantContext {
  readonly scope: TenantScope;
  readonly hospitalId?: string | undefined;
  readonly userId?: string | undefined;
  readonly patientId?: string | undefined;
}

interface Store {
  context: TenantContext | undefined;
  /** Aborted: the work this store belongs to was abandoned (F-14); no further query may run. */
  readonly signal?: AbortSignal | undefined;
}

const storage = new AsyncLocalStorage<Store>();

/** Opens an empty, mutable store for one request; the guard fills it. */
export function runInTenantScope<T>(work: () => T): T {
  return storage.run({ context: undefined }, work);
}

/** Runs `work` under `context`, restoring the caller's afterwards. */
export function runWithTenantContext<T>(context: TenantContext, work: () => T): T {
  return storage.run({ context }, work);
}

/**
 * Trusted server-side lookups that establish *who the caller is* (their own
 * employment, affiliation, admin grant, a patient's record for DR-05) run
 * under `system` scope: they precede any tenant context and decide it.
 */
export function runAsSystem<T>(work: () => T): T {
  return runWithTenantContext({ scope: 'system' }, work);
}

/**
 * `runAsSystem` for work that can be abandoned (F-14): once `signal` aborts —
 * a job that exceeded its timeout — every further database statement the
 * work issues is refused before it reaches the database, so an abandoned
 * handler cannot keep writing under `system`.
 */
export function runAsSystemUntil<T>(signal: AbortSignal, work: () => T): T {
  return storage.run({ context: { scope: 'system' }, signal }, work);
}

/**
 * The two statements `runAsSystemWithin` sends. The adapter recognises
 * exactly these (and nothing else that writes a context setting) and
 * replaces them with a signed context: `system`, then the context the
 * transaction opened with. Without the adapter (tenant context off, an
 * owner connection RLS does not bind) they are harmless `set_config` calls.
 */
export const SYSTEM_WITHIN_SQL = "SELECT set_config('app.scope', 'system', true) /* medora:system-within */";
export const RESTORE_WITHIN_SQL = "SELECT set_config('app.scope', '', true) /* medora:restore-within */";

/** The part of a Prisma transaction client `runAsSystemWithin` uses. */
export interface RawExecutor {
  $executeRawUnsafe(query: string): PromiseLike<number>;
}

/**
 * Runs `work` on an open transaction `tx` under a signed `system` context,
 * then restores the context the transaction opened with (re-signed) â€” for a
 * reviewed write that must stay atomic with the caller's transaction yet
 * reach rows outside the caller's scope (audit XH-03: revoking a departing
 * user's cross-hospital grants inside the staffing transaction). A reviewed
 * call site, like `runAsSystem` (tenant-scope-callsites.spec.ts).
 *
 * On a failure the context is restored before the error propagates; the
 * caller's transaction normally rolls back with it.
 */
export async function runAsSystemWithin<T>(tx: RawExecutor, work: () => Promise<T>): Promise<T> {
  await tx.$executeRawUnsafe(SYSTEM_WITHIN_SQL);
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await Promise.resolve(tx.$executeRawUnsafe(RESTORE_WITHIN_SQL)).catch(() => undefined);
    throw error;
  }
  await tx.$executeRawUnsafe(RESTORE_WITHIN_SQL);
  return result;
}

/** Sets the current request's context (no-op outside a request store). */
export function setTenantContext(context: TenantContext | undefined): void {
  const store = storage.getStore();
  if (store !== undefined) store.context = context;
}

export function currentTenantContext(): TenantContext | undefined {
  return storage.getStore()?.context;
}

/** Thrown for a statement issued by work whose context was revoked (F-14). */
export class TenantContextRevokedError extends Error {
  constructor() {
    super('The tenant context of this work was revoked (it was abandoned, e.g. a job past its timeout); no further database statement may run under it.');
    this.name = 'TenantContextRevokedError';
  }
}

/**
 * The context a database statement runs under. Throws when the work it
 * belongs to was abandoned (F-14).
 */
export function contextForStatement(): TenantContext | undefined {
  const store = storage.getStore();
  if (store?.signal?.aborted === true) throw new TenantContextRevokedError();
  return store?.context;
}

// ── Signing (D-01) ────────────────────────────────────────────────────────

/** Bumped only together with `app_rls.context_ok()`. */
export const CONTEXT_SIGNATURE_VERSION = 'v1';
/**
 * How long a signature stays valid. Bounds the replay of a signature lifted
 * from a session (it never leaves the connection it was set on). Longer than
 * every interactive transaction the application opens (≤ 20 s: the
 * notification fan-out's `FAN_OUT_TX`; the schedule transactions are 15 s),
 * well inside the 900 s ceiling `context_ok()` accepts.
 */
export const CONTEXT_SIGNATURE_TTL_SECONDS = 300;
/** Unit separator: no context value (uuids, scope names, public ids) contains it. */
const FIELD_SEPARATOR = '\x1f';

/** Signs context settings with the application's `DATABASE_CONTEXT_KEY`. */
export interface ContextSigner {
  /** First 8 bytes of SHA-256(key), hex — the id `app_rls_private.context_key` derives too. */
  readonly keyId: string;
  sign(settings: ContextSettings, expiresAtEpochSeconds: number): string;
}

/** Every context setting a policy reads; the signature covers all of them. */
export interface ContextSettings {
  readonly scope: string;
  readonly hospitalId: string;
  readonly userId: string;
  readonly patientId: string;
  readonly registeringPatient: string;
}

export function contextKeyId(key: Buffer): string {
  return createHash('sha256').update(key).digest().subarray(0, 8).toString('hex');
}

export function createContextSigner(key: Buffer): ContextSigner {
  if (key.byteLength < 32) throw new Error('DATABASE_CONTEXT_KEY must be at least 32 bytes');
  const keyId = contextKeyId(key);
  return {
    keyId,
    sign(settings, expiresAt) {
      const exp = String(Math.trunc(expiresAt));
      const payload = [
        CONTEXT_SIGNATURE_VERSION,
        keyId,
        exp,
        settings.scope,
        settings.hospitalId,
        settings.userId,
        settings.patientId,
        settings.registeringPatient,
      ].join(FIELD_SEPARATOR);
      const mac = createHmac('sha256', key).update(payload, 'utf8').digest('hex');
      return `${CONTEXT_SIGNATURE_VERSION}.${keyId}.${exp}.${mac}`;
    },
  };
}

/**
 * Wall-clock seconds that a test's fake `Date` does not move
 * (`vi.useFakeTimers({ toFake: ['Date'] })` is used by e2e specs that also
 * query the database): the expiry is checked against the database clock.
 */
function epochSeconds(): number {
  return Math.floor((performance.timeOrigin + performance.now()) / 1000);
}

export function contextSettingsOf(context: TenantContext, registeringPatient = ''): ContextSettings {
  return {
    scope: context.scope,
    hospitalId: context.hospitalId ?? '',
    userId: context.userId ?? '',
    patientId: context.patientId ?? '',
    registeringPatient,
  };
}

/** `app.ctx_sig` for `settings`, or '' when the application holds no key. */
export function contextSignature(settings: ContextSettings, signer: ContextSigner | undefined): string {
  return signer === undefined ? '' : signer.sign(settings, epochSeconds() + CONTEXT_SIGNATURE_TTL_SECONDS);
}

/** The parameters of the one `set_config` statement a transaction opens with. */
export function tenantSettings(context: TenantContext, signer?: ContextSigner): string[] {
  const settings = contextSettingsOf(context);
  return [
    settings.scope,
    settings.hospitalId,
    settings.userId,
    settings.patientId,
    settings.registeringPatient,
    contextSignature(settings, signer),
  ];
}

/**
 * Also clears `app.registering_patient`, so a transaction never starts with
 * a marker it did not set itself.
 */
export const TENANT_SETTINGS_SQL =
  "SELECT set_config('app.scope', $1, true), set_config('app.hospital_id', $2, true), " +
  "set_config('app.user_id', $3, true), set_config('app.patient_id', $4, true), " +
  "set_config('app.registering_patient', $5, true), set_config('app.ctx_sig', $6, true)";

/** `TENANT_SETTINGS_SQL` for a session rather than one transaction. */
const SESSION_SETTINGS_SQL = TENANT_SETTINGS_SQL.replaceAll(', true)', ', false)');
/** Renewed well inside `CONTEXT_SIGNATURE_TTL_SECONDS`. */
export const SYSTEM_SESSION_RENEW_MS = 60_000;

export interface SystemSessionStatements {
  /** Puts the session under a freshly signed `system` context. */
  set(): { readonly text: string; readonly values: string[] };
  /** Clears it, before the connection is given back. */
  readonly clear: { readonly text: string; readonly values: string[] };
}

/**
 * The `system` context for one dedicated connection outside the Prisma pool,
 * for a maintenance command whose writes must stay on that connection
 * (`ReencryptionLock`). Never for a pooled connection: the settings outlive
 * the statement. `undefined` when the application sets no tenant context.
 */
export function systemSessionStatements(env: {
  readonly DATABASE_TENANT_CONTEXT?: boolean | undefined;
  readonly DATABASE_CONTEXT_KEY?: string | undefined;
}): SystemSessionStatements | undefined {
  if (env.DATABASE_TENANT_CONTEXT !== true) return undefined;
  const key = env.DATABASE_CONTEXT_KEY;
  const signer = key === undefined ? undefined : createContextSigner(Buffer.from(key, 'base64'));
  return {
    set: () => ({ text: SESSION_SETTINGS_SQL, values: tenantSettings({ scope: 'system' }, signer) }),
    clear: { text: SESSION_SETTINGS_SQL, values: ['', '', '', '', '', ''] },
  };
}

/**
 * The registration marker (migration 20261124141000) as the patient
 * repository issues it. The adapter recognises exactly this statement and
 * re-signs the context with the marker included (F-08): the marker is then
 * as unforgeable as the rest of the context.
 */
export const REGISTERING_PATIENT_SQL = /^\s*SELECT set_config\('app\.registering_patient', \$1, true\)\s*;?\s*$/;
export const REGISTERING_PATIENT_SIGNED_SQL =
  "SELECT set_config('app.registering_patient', $1, true), set_config('app.ctx_sig', $2, true)";

/** Any other statement that writes a context setting is refused by the adapter. */
export const WRITES_CONTEXT_SETTING = /set_config\s*\(\s*'app\.(scope|hospital_id|user_id|patient_id|registering_patient|ctx_sig)'/i;
