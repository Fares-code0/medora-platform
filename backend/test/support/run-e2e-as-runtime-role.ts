/**
 * The whole e2e suite with the application connected as the restricted
 * runtime role (multi-hospital §2.15; final verification of the security
 * remediation).
 *
 * 1. Provisions a LOGIN role from the real template
 *    (`prisma/roles/provision-runtime-role.sql`): NOSUPERUSER, NOBYPASSRLS,
 *    owning nothing. It is never made an owner and never given BYPASSRLS.
 * 2. Runs `vitest run test` with `E2E_RUNTIME_DATABASE_URL` pointing at it:
 *    every harness then boots the application as that role with
 *    `DATABASE_TENANT_CONTEXT=true`, while migrations, fixtures, cleanup and
 *    assertions keep the owner connection (`DATABASE_URL`). It also sets
 *    `E2E_REQUIRE_RUNTIME_ROLE=true` (#136): each booted application then
 *    proves, through its own connection, that it is this role, and one that
 *    cannot be is a failure unless it carries a declared reason
 *    (`test/support/runtime-role.ts`). The exemptions are printed at the end.
 * 3. Drops the role again, whatever the outcome. The name carries a per-run
 *    suffix, because roles are cluster-wide.
 *
 * The vitest run inherits the caller's own CI state (#372): CI=true under
 * GitHub Actions, unset on a developer machine. Locally the port-guarded
 * specs therefore expect the disposable 5433 cluster and still require their
 * opt-ins (MEDORA_PHASE21_DISPOSABLE_DB=1, MEDORA_FACILITY_DISPOSABLE_DB=1).
 *
 * Usage: `npm run test:e2e:runtime-role [-- <vitest args>]`.
 */

import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from 'pg';

import { installContextKey } from './context-key';
import {
  OWNER_CONNECTION_SPECS,
  REQUIRE_RUNTIME_ROLE_ENV,
  runtimeRoleChildEnv,
} from './runtime-role';
import { assertSafeTestDatabaseUrl, defaultTestDatabaseUrl } from './test-database-guard';

const OWNER_URL = process.env['DATABASE_URL'] ?? defaultTestDatabaseUrl();
// Checked here, before the owner connection provisions anything. The vitest
// run below inherits this process's CI value (#372), so test/setup-env.ts
// applies the same guard again in the child.
assertSafeTestDatabaseUrl('DATABASE_URL', OWNER_URL);
// Roles are cluster-wide: a per-run suffix keeps two runs against different
// databases of one server (a developer machine, a shared CI service) from
// dropping each other's role. Cleanup below drops exactly this one.
const ROLE = `medora_e2e_app_runtime_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;

/** Runs one provisioning step; on failure says which, then rethrows. */
async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    console.error(`\n[runtime-role] PROVISIONING FAILED at step "${name}" (role ${ROLE}).`);
    console.error(`[runtime-role] ${error instanceof Error ? error.message : String(error)}`);
    const where = (error as { position?: string; where?: string }).where;
    if (where !== undefined) console.error(`[runtime-role] where: ${where}`);
    console.error(
      '[runtime-role] The owner connection is DATABASE_URL; it needs CREATEROLE and ownership of the migrated schema, ' +
        'and the database must already be migrated (db:deploy) and seeded.',
    );
    throw error;
  }
}

function logDropFailure(role: string, error: unknown, what = 'DROP ROLE'): void {
  console.error(
    `[runtime-role] ${what} ${role} failed (the role may be left behind): ${String(error)}`,
  );
}

function printSummary(reportFile: string, wholeSuite: boolean): boolean {
  // No boot wrote the report when only specs that start no application ran
  // (schema-*): say so rather than fail on a missing file.
  const lines = existsSync(reportFile)
    ? readFileSync(reportFile, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
    : [];
  const proven = lines.filter((l) => l.startsWith('PROVEN\t'));
  const exempt = [...new Set(lines.filter((l) => l.startsWith('EXEMPT\t')))];
  console.log(`\n[runtime-role] summary (${REQUIRE_RUNTIME_ROLE_ENV}=true, role ${ROLE})`);
  if (lines.length === 0) console.log('[runtime-role]   no app boots in this run');
  console.log(
    `[runtime-role]   ${String(proven.length)} application boot(s) proved NOSUPERUSER/NOBYPASSRLS runtime role`,
  );
  console.log(
    `[runtime-role]   ${String(exempt.length)} harness boot(s) kept the owner connection, with a reason:`,
  );
  for (const line of exempt) {
    const [, label, reason] = line.split('\t');
    console.log(`[runtime-role]     - ${label ?? ''}: ${reason ?? ''}`);
  }
  const specs = Object.entries(OWNER_CONNECTION_SPECS);
  console.log(
    `[runtime-role]   ${String(specs.length)} spec file(s) are listed as owner-connection (runtime-role.ts):`,
  );
  for (const [file, reason] of specs) console.log(`[runtime-role]     - ${file}: ${reason}`);
  // The whole suite with no proven boot means the gate proved nothing.
  return !(wholeSuite && proven.length === 0);
}

async function main(): Promise<number> {
  const owner = new Client({ connectionString: OWNER_URL.replace(/\?.*$/, '') });
  await owner.connect();
  const scratch = mkdtempSync(join(tmpdir(), 'runtime-role-'));
  const reportFile = join(scratch, 'report.tsv');
  try {
    const ownerRole =
      (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
    // Stale roles from runs that were killed before their `finally`: only this
    // exact prefix, never the role of a run still in progress (a role with a
    // live session is left alone).
    await step('sweep stale runtime roles of earlier runs', async () => {
      const stale = await owner.query<{ rolname: string }>(
        `SELECT r.rolname FROM pg_roles r
          WHERE r.rolname LIKE 'medora\\_e2e\\_app\\_runtime\\_%' AND r.rolname <> $1
            AND NOT EXISTS (SELECT 1 FROM pg_stat_activity a WHERE a.usename = r.rolname)`,
        [ROLE],
      );
      for (const { rolname } of stale.rows) {
        if (!/^medora_e2e_app_runtime_[0-9a-f]{8}$/.test(rolname)) continue;
        await owner.query(`DROP OWNED BY ${rolname}`).catch(() => undefined);
        await owner
          .query(`DROP ROLE IF EXISTS ${rolname}`)
          .catch((e: unknown) => logDropFailure(rolname, e));
        console.log(`[runtime-role] swept stale role ${rolname}`);
      }
    });
    await step('drop a leftover role of this name', async () => {
      await owner.query(`DROP OWNED BY ${ROLE}`).catch(() => undefined);
      await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
    });
    await step('provision-runtime-role.sql', () =>
      owner.query(
        readFileSync(join(__dirname, '../../prisma/roles/provision-runtime-role.sql'), 'utf8')
          .replaceAll('__RUNTIME_ROLE__', ROLE)
          .replaceAll('__OWNER_ROLE__', ownerRole),
      ),
    );
    await step('ALTER ROLE ... LOGIN PASSWORD', () =>
      owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`),
    );
    // D-01: signing enforced, as in production (the key from test/setup-env.ts).
    process.env['DATABASE_CONTEXT_KEY'] ??= 'dGVzdC1vbmx5LWNvbnRleHQtc2lnbmluZy1rZXktMzItYnl0ZXMh';
    await step('install the context signing key', () => installContextKey(owner));
    const facts = await step(
      'verify NOSUPERUSER / NOBYPASSRLS',
      async () =>
        (
          await owner.query<{ super: boolean; bypass: boolean }>(
            'SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = $1',
            [ROLE],
          )
        ).rows[0],
    );
    if (facts === undefined || facts.super || facts.bypass) {
      console.error(`[runtime-role] ${ROLE} is not restricted: ${JSON.stringify(facts)}`);
      throw new Error('the runtime role is not restricted');
    }
    console.log(`[runtime-role] provisioned ${ROLE}: rolsuper=false rolbypassrls=false`);

    const runtime = new URL(OWNER_URL);
    runtime.username = ROLE;
    runtime.password = PASSWORD;

    // Named files narrow the run; with none, the whole e2e directory.
    const targets = process.argv.slice(2);
    const result = spawnSync(
      'npx',
      // A stray `.only` fails the run here as in CI, where vitest refuses it by
      // default: a local run without CI would otherwise skip the rest and pass.
      ['vitest', 'run', '--allowOnly=false', ...(targets.length > 0 ? targets : ['test'])],
      {
        cwd: join(__dirname, '../..'),
        stdio: 'inherit',
        // npx is npx.cmd on Windows, which Node 24 refuses to spawn without a shell (EINVAL).
        shell: process.platform === 'win32',
        env: runtimeRoleChildEnv(process.env, {
          ownerUrl: OWNER_URL,
          runtimeUrl: runtime.toString(),
          reportFile,
        }),
      },
    );
    const proved = printSummary(reportFile, targets.length === 0);
    if (!proved)
      console.error(
        '[runtime-role] the whole suite ran without one application proving the runtime role.',
      );
    return (result.status ?? 1) !== 0 ? (result.status ?? 1) : proved ? 0 : 1;
  } finally {
    // Not left behind (F-16): its grants in this database, then the role.
    await owner
      .query(`DROP OWNED BY ${ROLE}`)
      .catch((e: unknown) => logDropFailure(ROLE, e, 'DROP OWNED'));
    await owner
      .query(`DROP ROLE IF EXISTS ${ROLE}`)
      .catch((e: unknown) => logDropFailure(ROLE, e, 'DROP ROLE'));
    await owner.end();
    rmSync(scratch, { recursive: true, force: true });
  }
}

main().then(
  (status) => process.exit(status),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
