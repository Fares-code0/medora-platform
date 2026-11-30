/**
 * The tenant-context signing key in tests (D-01).
 *
 * `test/setup-env.ts` gives the application `DATABASE_CONTEXT_KEY`; the
 * runtime-role harnesses install the same key in the database they run
 * against (what an operator does with prisma/roles/provision-context-key.sql),
 * so the suite runs with signing ENFORCED: an unsigned context sees nothing.
 *
 * Specs that drive the runtime role with their own `pg` client set the
 * context with `contextStatement()` — the very statement and signature the
 * application's adapter sends.
 */

import {
  createContextSigner,
  TENANT_SETTINGS_SQL,
  tenantSettings,
  type TenantContext,
} from '../../src/shared/database/tenant-context';

export function testContextKey(): Buffer {
  const key = process.env['DATABASE_CONTEXT_KEY'];
  if (key === undefined || key === '') throw new Error('DATABASE_CONTEXT_KEY is not set (test/setup-env.ts)');
  return Buffer.from(key, 'base64');
}

interface Queryable {
  query(sql: string, values?: unknown[]): Promise<unknown>;
}

/**
 * Installs the test key (idempotent). Owner connection only. A database
 * built before migration 20261128190000 has nowhere to put it and is left
 * alone.
 */
export async function installContextKey(owner: Queryable): Promise<void> {
  await owner.query(
    `DO $install$ BEGIN
       -- Only the owner can (a spec may hand the harness a runtime URL as DATABASE_URL).
       IF to_regnamespace('app_rls_private') IS NOT NULL AND has_schema_privilege('app_rls_private', 'USAGE') THEN
         IF to_regprocedure('app_rls_private.install_context_key(bytea)') IS NOT NULL THEN
           PERFORM app_rls_private.install_context_key(decode('${testContextKey().toString('hex')}', 'hex'));
         END IF;
       END IF;
     END $install$`,
  );
}

/** The signed `set_config` statement for `context`, as the adapter sends it. */
export function contextStatement(context: TenantContext): { text: string; values: string[] } {
  return { text: TENANT_SETTINGS_SQL, values: tenantSettings(context, createContextSigner(testContextKey())) };
}
