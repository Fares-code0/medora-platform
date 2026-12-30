/**
 * #488 — `prisma/roles/harden-database.sql` under the roles that may run it.
 *
 * Runs the real script with the real `psql`, as an operator does. PostgreSQL
 * only WARNS when a REVOKE by a role that does not own the object does nothing,
 * so what matters is that a partial run can neither exit 0 nor leave a
 * `database.harden` record behind. The restricted administrator here owns the
 * database but is not a superuser; which of these a given provider offers is
 * not assumed, and has to be tried there.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

const SCRIPT = readFileSync(resolve(__dirname, '../prisma/roles/harden-database.sql'), 'utf8');
const PREFLIGHT = readFileSync(resolve(__dirname, '../prisma/ops/preflight.sql'), 'utf8');
const LARGE_OBJECT_FUNCTIONS = [
  'lo_create(oid)', 'lo_creat(integer)', 'lo_from_bytea(oid, bytea)', 'lo_put(oid, bigint, bytea)', 'lo_open(oid, integer)',
];
const suffix = randomUUID().slice(0, 8);
const ADMIN = `medora_dbowner_${suffix}`;
const PLAIN = `medora_plain_${suffix}`;

let database: IsolatedDatabase;
let db: Client;

interface Run {
  readonly code: number;
  readonly output: string;
}

/** psql with the SQL on stdin; `user` other than the owner logs in with the test password. */
function psql(sql: string, user?: string, args: string[] = []): Promise<Run> {
  const url = new URL(database.url);
  return new Promise((done) => {
    const child = execFile(
      'psql',
      ['-X', '-h', url.hostname, '-p', url.port || '5432', '-U', user ?? decodeURIComponent(url.username), '-d', database.name, ...args],
      { timeout: 60_000, env: { PATH: process.env['PATH'], PGPASSWORD: user === undefined ? decodeURIComponent(url.password) : 'test' } },
      (error, stdout, stderr) =>
        done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1, output: `${stdout}\n${stderr}` }),
    );
    child.stdin?.end(sql);
  });
}

const harden = (user?: string, name = database.name, args: string[] = []): Promise<Run> =>
  psql(SCRIPT.replaceAll('__DATABASE__', name), user, args);

/** What PUBLIC still holds. */
async function publicHolds(): Promise<{ largeObjects: string[]; temporary: boolean }> {
  const { rows } = await db.query<{ fn: string }>(
    "SELECT fn FROM unnest($1::text[]) fn WHERE has_function_privilege('public', 'pg_catalog.' || fn, 'EXECUTE')",
    [LARGE_OBJECT_FUNCTIONS],
  );
  const temporary = await db.query<{ t: boolean }>("SELECT has_database_privilege('public', current_database(), 'TEMPORARY') AS t");
  return { largeObjects: rows.map((row) => row.fn), temporary: temporary.rows[0]!.t };
}

async function trail(): Promise<string[]> {
  const { rows } = await db.query<{ operation: string }>(
    "SELECT operation FROM app_rls_private.privileged_operations WHERE operation LIKE 'database.harden%' ORDER BY id",
  );
  return rows.map((row) => row.operation);
}

beforeAll(async () => {
  database = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'harden');
  db = new Client({ connectionString: database.url });
  await db.connect();
  await db.query(`CREATE ROLE ${ADMIN} LOGIN PASSWORD 'test' CREATEROLE CREATEDB NOSUPERUSER`);
  await db.query(`CREATE ROLE ${PLAIN} LOGIN PASSWORD 'test' NOSUPERUSER`);
  await db.query(`ALTER DATABASE "${database.name}" OWNER TO ${ADMIN}`);
  // The migration owner can record; here the suite's superuser ran the migrations.
  await db.query(`GRANT USAGE ON SCHEMA app_rls_private TO ${ADMIN}`);
  await db.query(`GRANT EXECUTE ON FUNCTION app_rls_private.record_privileged_operation(text, jsonb) TO ${ADMIN}`);
  await db.query(`GRANT INSERT ON app_rls_private.privileged_operations TO ${ADMIN}`);
}, 120_000 + CLUSTER_ROLE_LOCK_TIMEOUT_MS);

afterAll(async () => {
  try {
    await closeThenDrop(db, database);
  } finally {
    const admin = new Client({ connectionString: process.env['DATABASE_URL'] });
    await admin.connect();
    await admin.query(`DROP ROLE IF EXISTS ${ADMIN}, ${PLAIN}`);
    await admin.end();
  }
}, 60_000);

// In order: each case starts from the state the one before it left.
describe('harden-database.sql', () => {
  it('refuses a database it was not prepared for, and changes nothing', async () => {
    const before = await publicHolds();
    expect(before).toEqual({ largeObjects: LARGE_OBJECT_FUNCTIONS, temporary: true });
    for (const name of ['some_other_database', '__DATABASE__']) {
      const { code, output } = await harden(undefined, name);
      expect(code, output).toBe(3);
      expect(output).toContain('nothing was changed');
    }
    expect(await publicHolds()).toEqual(before);
    expect(await trail()).toEqual([]);
  });

  it('a role that owns nothing here: fails, and claims nothing', async () => {
    const { code, output } = await harden(PLAIN);
    expect(code, output).toBe(3);
    expect(output).toContain('database hardening INCOMPLETE');
    expect(output).toContain('TEMPORARY on the database');
    expect((await publicHolds()).temporary).toBe(true);
    expect(await trail()).toEqual([]);
  });

  it('a database owner without superuser: applies what it can, fails, and records it as incomplete', async () => {
    const { code, output } = await harden(ADMIN);
    expect(code, output).toBe(3);
    expect(output).toContain('database hardening INCOMPLETE');
    for (const fn of LARGE_OBJECT_FUNCTIONS) expect(output).toContain(`EXECUTE on pg_catalog.${fn}`);
    expect(await publicHolds()).toEqual({ largeObjects: LARGE_OBJECT_FUNCTIONS, temporary: false });
    expect(await trail()).toEqual(['database.harden.incomplete']);
  });

  it('preflight names every large-object function that is still open', async () => {
    const { output } = await psql(PREFLIGHT, undefined, ['-v', `runtime_role=${PLAIN}`]);
    const warning = output.split('\n').find((line) => line.includes('PUBLIC may use large objects')) ?? '';
    for (const fn of LARGE_OBJECT_FUNCTIONS) expect(warning).toContain(fn);
    expect(output).not.toContain('PUBLIC may create TEMP tables');
    expect(output).toContain(`runtime role ${PLAIN} has no CONNECTION LIMIT`);
  });

  // With autocommit off (a common ~/.psqlrc line) psql would print "complete" and roll everything back at exit.
  it('a superuser, even with autocommit off: completes, is recorded, and binds an ordinary role', async () => {
    const { code, output } = await harden(undefined, undefined, ['-v', 'AUTOCOMMIT=off']);
    expect(code, output).toBe(0);
    expect(output).toContain('database hardening complete');
    expect(await publicHolds()).toEqual({ largeObjects: [], temporary: false });
    expect(await trail()).toEqual(['database.harden.incomplete', 'database.harden']);

    for (const statement of ['SELECT lo_create(0)', "SELECT lo_from_bytea(0, 'x')", 'CREATE TEMP TABLE t (id int)']) {
      const refused = await psql(statement, PLAIN, ['-v', 'ON_ERROR_STOP=1']);
      expect(refused.code, refused.output).toBe(3);
      expect(refused.output).toContain('permission denied');
    }
    const preflight = await psql(PREFLIGHT, undefined, ['-v', `runtime_role=${PLAIN}`]);
    expect(preflight.output).not.toContain('PUBLIC may use large objects');
  });

  it('can be run again, by either role, once it is complete', async () => {
    for (const user of [undefined, ADMIN]) {
      const { code, output } = await harden(user);
      expect(code, output).toBe(0);
    }
    expect((await trail()).slice(2)).toEqual(['database.harden', 'database.harden']);
  });
});
