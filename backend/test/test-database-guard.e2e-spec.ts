import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  assertSafeTestDatabaseEnv,
  assertSafeTestDatabaseUrl,
  CI_TEST_DATABASE_URL,
  defaultTestDatabaseUrl,
  LOCAL_TEST_DATABASE_URL,
  UnsafeTestDatabaseError,
} from './support/test-database-guard';

/**
 * Outside CI the suites refuse a PostgreSQL URL on port 5432 (the developer's
 * own database), and default to the local disposable cluster on 5433.
 * Pure: nothing here connects to a database.
 */

const LOCAL = {} as NodeJS.ProcessEnv;
const CI = { CI: 'true' } as NodeJS.ProcessEnv;

describe('test database guard', () => {
  it('defaults to the local disposable cluster on 5433, and to 5432 only in CI', () => {
    expect(new URL(defaultTestDatabaseUrl(LOCAL)).port).toBe('5433');
    expect(defaultTestDatabaseUrl(LOCAL)).toBe(LOCAL_TEST_DATABASE_URL);
    expect(new URL(defaultTestDatabaseUrl(CI)).port).toBe('5432');
    expect(defaultTestDatabaseUrl(CI)).toBe(CI_TEST_DATABASE_URL);
    // Only the exact value 'true' is CI, as GitHub Actions sets it.
    expect(defaultTestDatabaseUrl({ CI: '1' })).toBe(LOCAL_TEST_DATABASE_URL);
  });

  it('outside CI, refuses port 5432 — explicit, implied by a missing port, on any host, either scheme', () => {
    for (const url of [
      'postgresql://medora:medora@localhost:5432/medora_test?schema=public',
      'postgresql://medora:medora@localhost/medora_test',
      'postgresql://medora:medora@127.0.0.1:5432/anything',
      'postgres://u:p@db.example.test:5432/medora',
    ]) {
      expect(() => assertSafeTestDatabaseUrl('DATABASE_URL', url, LOCAL), url).toThrow(UnsafeTestDatabaseError);
    }
  });

  it('outside CI, accepts the disposable cluster on 5433 and any other port', () => {
    for (const url of [LOCAL_TEST_DATABASE_URL, 'postgresql://u:p@localhost:5433/medora_test_x', 'postgresql://u:p@localhost:6543/db']) {
      expect(() => assertSafeTestDatabaseUrl('DATABASE_URL', url, LOCAL), url).not.toThrow();
    }
  });

  it('in CI, accepts 5432 (the CI service container)', () => {
    expect(() => assertSafeTestDatabaseUrl('DATABASE_URL', CI_TEST_DATABASE_URL, CI)).not.toThrow();
  });

  it('leaves unset values and non-PostgreSQL values to the environment schema', () => {
    for (const url of [undefined, '', 'not a url', 'redis://localhost:5432', 'mysql://u:p@localhost:5432/db']) {
      expect(() => assertSafeTestDatabaseUrl('DATABASE_URL', url, LOCAL), String(url)).not.toThrow();
    }
  });

  it('checks the runtime-role and shadow URLs too', () => {
    for (const name of ['DATABASE_URL', 'E2E_RUNTIME_DATABASE_URL', 'SHADOW_DATABASE_URL']) {
      const env = { [name]: 'postgresql://u:p@localhost:5432/medora_test' } as NodeJS.ProcessEnv;
      expect(() => assertSafeTestDatabaseEnv(env), name).toThrow(new RegExp(name));
    }
    expect(() =>
      assertSafeTestDatabaseEnv({
        DATABASE_URL: LOCAL_TEST_DATABASE_URL,
        E2E_RUNTIME_DATABASE_URL: 'postgresql://rt:pw@localhost:5433/medora_test',
        SHADOW_DATABASE_URL: 'postgresql://u:p@localhost:5433/medora_shadow',
      }),
    ).not.toThrow();
  });

  it('names the variable and never echoes the URL, its password or its host', () => {
    try {
      assertSafeTestDatabaseUrl('DATABASE_URL', 'postgresql://owner:pw-SECRET@db.internal.example:5432/prod', LOCAL);
      expect.unreachable('the URL must be refused');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('DATABASE_URL');
      expect(message).toContain('5433');
      expect(message).not.toContain('pw-SECRET');
      expect(message).not.toContain('db.internal.example');
      expect(message).not.toContain('owner');
    }
  });

  it('is applied by both entry points before anything connects', () => {
    const setup = readFileSync(join(__dirname, 'setup-env.ts'), 'utf8');
    expect(setup).toMatch(/DATABASE_URL: defaultTestDatabaseUrl\(\)/);
    expect(setup).toMatch(/^assertSafeTestDatabaseEnv\(\);$/m);
    const runner = readFileSync(join(__dirname, 'support', 'run-e2e-as-runtime-role.ts'), 'utf8');
    const guard = runner.indexOf("assertSafeTestDatabaseUrl('DATABASE_URL', OWNER_URL)");
    const firstConnection = runner.indexOf('new Client(');
    expect(guard).toBeGreaterThan(-1);
    expect(firstConnection).toBeGreaterThan(guard);
  });
});
