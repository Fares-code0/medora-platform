import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { INestApplication } from '@nestjs/common';
import { afterEach, describe, expect, it } from 'vitest';

import {
  REPORT_FILE_ENV,
  REQUIRE_RUNTIME_ROLE_ENV,
  RUNTIME_URL_ENV,
  proveRuntimeRole,
  runtimeRoleChildEnv,
} from './support/runtime-role';
import { assertSafeTestDatabaseEnv, UnsafeTestDatabaseError } from './support/test-database-guard';

/**
 * #372: the environment the runtime-role runner gives its vitest run. The
 * caller's real CI state passes through, so a local run on the disposable
 * 5433 cluster is checked as a local run (port guards expect 5433 and keep
 * their opt-ins; 5432 is refused), and a GitHub Actions run (CI=true) is
 * checked exactly as before. Pure: nothing here connects to a database.
 */

const LOCAL_OWNER = 'postgresql://medora:medora@127.0.0.1:5433/medora_test?schema=public';
const LOCAL_RUNTIME =
  'postgresql://medora_e2e_app_runtime_0000abcd:rt-pw@127.0.0.1:5433/medora_test?schema=public';
const CI_OWNER = 'postgresql://medora:medora@localhost:5432/medora_test?schema=public';
const CI_RUNTIME =
  'postgresql://medora_e2e_app_runtime_0000abcd:rt-pw@localhost:5432/medora_test?schema=public';
const REPORT = '/tmp/runtime-role-x/report.tsv';

function childOf(
  parent: NodeJS.ProcessEnv,
  ownerUrl = LOCAL_OWNER,
  runtimeUrl = LOCAL_RUNTIME,
): NodeJS.ProcessEnv {
  return runtimeRoleChildEnv(parent, { ownerUrl, runtimeUrl, reportFile: REPORT });
}

describe('runtime-role runner child environment (#372)', () => {
  it('outside CI, does not make the child CI: no CI variable is invented', () => {
    const child = childOf({ REDIS_URL: 'redis://localhost:6379' });
    expect('CI' in child).toBe(false);
  });

  it('passes the caller CI value through unchanged, whatever it is', () => {
    expect(childOf({ CI: 'true' }, CI_OWNER, CI_RUNTIME)['CI']).toBe('true');
    for (const value of ['1', 'false', '']) expect(childOf({ CI: value })['CI'], value).toBe(value);
  });

  it('always sets the owner URL, the runtime-role URL, required mode and the report file', () => {
    const child = childOf({});
    expect(child['DATABASE_URL']).toBe(LOCAL_OWNER);
    expect(child[RUNTIME_URL_ENV]).toBe(LOCAL_RUNTIME);
    expect(child[REQUIRE_RUNTIME_ROLE_ENV]).toBe('true');
    expect(child[REPORT_FILE_ENV]).toBe(REPORT);
  });

  it('its own values win over the caller: required mode cannot be switched off, the URLs cannot be redirected', () => {
    const child = childOf({
      [REQUIRE_RUNTIME_ROLE_ENV]: 'false',
      DATABASE_URL: 'postgresql://other:x@localhost:5433/elsewhere',
      [RUNTIME_URL_ENV]: 'postgresql://medora:medora@localhost:5433/medora_test',
      [REPORT_FILE_ENV]: '/tmp/other.tsv',
    });
    expect(child[REQUIRE_RUNTIME_ROLE_ENV]).toBe('true');
    expect(child['DATABASE_URL']).toBe(LOCAL_OWNER);
    expect(child[RUNTIME_URL_ENV]).toBe(LOCAL_RUNTIME);
    expect(child[REPORT_FILE_ENV]).toBe(REPORT);
  });

  it('keeps the rest of the caller environment, including the disposable-database opt-ins, and does not mutate it', () => {
    const parent: NodeJS.ProcessEnv = {
      REDIS_URL: 'redis://localhost:6379',
      MEDORA_PHASE21_DISPOSABLE_DB: '1',
      MEDORA_FACILITY_DISPOSABLE_DB: '1',
    };
    const before = { ...parent };
    const child = childOf(parent);
    expect(child['REDIS_URL']).toBe('redis://localhost:6379');
    expect(child['MEDORA_PHASE21_DISPOSABLE_DB']).toBe('1');
    expect(child['MEDORA_FACILITY_DISPOSABLE_DB']).toBe('1');
    expect(parent).toEqual(before);
  });

  it('does not grant an opt-in the caller did not give', () => {
    const child = childOf({});
    expect(child['MEDORA_PHASE21_DISPOSABLE_DB']).toBeUndefined();
    expect(child['MEDORA_FACILITY_DISPOSABLE_DB']).toBeUndefined();
    expect(child['MEDORA_DISPOSABLE_DB']).toBeUndefined();
  });

  it('locally, the child still refuses port 5432 (setup-env guard), explicit or implied, for every database URL', () => {
    expect(() => assertSafeTestDatabaseEnv(childOf({}))).not.toThrow();
    for (const [owner, runtime] of [
      [CI_OWNER, LOCAL_RUNTIME],
      [LOCAL_OWNER, CI_RUNTIME],
      ['postgresql://medora:medora@localhost/medora_test', LOCAL_RUNTIME],
    ] as const) {
      expect(
        () => assertSafeTestDatabaseEnv(childOf({}, owner, runtime)),
        `${owner} ${runtime}`,
      ).toThrow(UnsafeTestDatabaseError);
    }
    expect(() =>
      assertSafeTestDatabaseEnv(
        childOf({ SHADOW_DATABASE_URL: 'postgresql://u:p@localhost:5432/medora_shadow' }),
      ),
    ).toThrow(/SHADOW_DATABASE_URL/);
  });

  it('in CI (CI=true from the caller), the child accepts the CI service container on 5432, as before', () => {
    expect(() =>
      assertSafeTestDatabaseEnv(childOf({ CI: 'true' }, CI_OWNER, CI_RUNTIME)),
    ).not.toThrow();
  });

  it('the runner builds its child environment here and no longer forces CI', () => {
    const runner = readFileSync(join(__dirname, 'support', 'run-e2e-as-runtime-role.ts'), 'utf8');
    expect(runner).toMatch(/env: runtimeRoleChildEnv\(process\.env, \{/);
    expect(runner).not.toMatch(/\bCI: ?['"]/);
  });

  it('the runner refuses a stray .only without CI too', () => {
    const runner = readFileSync(join(__dirname, 'support', 'run-e2e-as-runtime-role.ts'), 'utf8');
    expect(runner).toMatch(/\['vitest', 'run', '--allowOnly=false', /);
  });
});

/**
 * The fail-closed proof itself is unchanged by #372; these pin that it still
 * refuses an application connected as a superuser, a BYPASSRLS role or a role
 * other than the provisioned one. A fake application answers the role query,
 * and the report file is unset, so nothing here is counted as a proof.
 */
describe('runtime-role proof still refuses a privileged or foreign connection (#372)', () => {
  const saved = Object.fromEntries(
    [REQUIRE_RUNTIME_ROLE_ENV, RUNTIME_URL_ENV, REPORT_FILE_ENV].map((k) => [k, process.env[k]]),
  );
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  function appAnswering(row: {
    current_user: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
  }): INestApplication {
    return {
      get: () => ({ $queryRaw: () => Promise.resolve([row]) }),
    } as unknown as INestApplication;
  }

  function requiredMode(): void {
    process.env[REQUIRE_RUNTIME_ROLE_ENV] = 'true';
    process.env[RUNTIME_URL_ENV] = LOCAL_RUNTIME;
    delete process.env[REPORT_FILE_ENV];
  }

  const ROLE = 'medora_e2e_app_runtime_0000abcd';

  it('accepts the provisioned NOSUPERUSER/NOBYPASSRLS role', async () => {
    requiredMode();
    await expect(
      proveRuntimeRole(
        appAnswering({ current_user: ROLE, rolsuper: false, rolbypassrls: false }),
        'ok',
      ),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['a superuser', { current_user: ROLE, rolsuper: true, rolbypassrls: false }],
    ['a BYPASSRLS role', { current_user: ROLE, rolsuper: false, rolbypassrls: true }],
    [
      'the owner (superuser and BYPASSRLS)',
      { current_user: 'medora', rolsuper: true, rolbypassrls: true },
    ],
    [
      'another unprivileged role',
      { current_user: 'someone_else', rolsuper: false, rolbypassrls: false },
    ],
  ])('refuses %s', async (_what, row) => {
    requiredMode();
    await expect(proveRuntimeRole(appAnswering(row), 'probe')).rejects.toThrow(
      /NOT connected as the restricted runtime role/,
    );
  });
});
