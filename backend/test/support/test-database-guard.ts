/**
 * Which PostgreSQL the test suites may use.
 *
 * CI's service container listens on 5432. On a developer machine 5432 is
 * usually the developer's OWN database, and the disposable test cluster runs
 * on 5433 (the convention facility-foundation, multi-hospital-data-model and
 * rls-proposal already enforce). Most suites have no guard of their own and
 * connect wherever DATABASE_URL points, so the default and the refusal live
 * here, once, for every entry point: test/setup-env.ts (every vitest run) and
 * test/support/run-e2e-as-runtime-role.ts (whose owner connection provisions
 * a role before vitest starts).
 *
 * Outside CI (CI !== 'true'), a database URL on port 5432 — explicit, or
 * implied by a URL without a port — is refused before anything connects.
 * The message names the variable, never the URL: it can carry a password.
 */

export const CI_TEST_DATABASE_URL = 'postgresql://medora:medora@localhost:5432/medora_test?schema=public';
export const LOCAL_TEST_DATABASE_URL = 'postgresql://medora:medora@localhost:5433/medora_test?schema=public';

/** The variables that name a database the suites connect to (or migrate). */
export const TEST_DATABASE_URL_VARIABLES = ['DATABASE_URL', 'E2E_RUNTIME_DATABASE_URL', 'SHADOW_DATABASE_URL'] as const;

export function isCi(env: NodeJS.ProcessEnv = process.env): boolean {
  return env['CI'] === 'true';
}

/** The owner URL the suites use when none is set: CI's 5432, else the local disposable 5433. */
export function defaultTestDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  return isCi(env) ? CI_TEST_DATABASE_URL : LOCAL_TEST_DATABASE_URL;
}

export class UnsafeTestDatabaseError extends Error {
  override readonly name = 'UnsafeTestDatabaseError';
}

/**
 * Throws when, outside CI, `url` is a PostgreSQL URL on port 5432. Anything
 * else passes: CI, an unset value, another port, or a value that is not a
 * PostgreSQL URL (the environment schema reports a malformed one).
 */
export function assertSafeTestDatabaseUrl(
  name: string,
  url: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (isCi(env) || url === undefined || url === '') return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') return;
  if ((parsed.port || '5432') === '5432') {
    throw new UnsafeTestDatabaseError(
      `Refusing to run the tests: ${name} targets PostgreSQL port 5432 outside CI. ` +
        'Port 5432 is reserved for CI and for your own database; local tests use the ' +
        'disposable test cluster on port 5433 (localhost:5433/medora_test). ' +
        `Point ${name} at it, or leave it unset to use that default.`,
    );
  }
}

/** Every database variable in `env`, checked. */
export function assertSafeTestDatabaseEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of TEST_DATABASE_URL_VARIABLES) assertSafeTestDatabaseUrl(name, env[name], env);
}
