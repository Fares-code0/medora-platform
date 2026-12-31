/**
 * `prisma/roles/provision-backup-role.sql` (#111, #112): the identity a
 * scheduled `pg_dump` uses. It must be able to copy every row of every
 * hospital, and to change nothing.
 *
 * The role name is this run's own, and it exists only in this file's window.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { clientMajor, serverClientTools } from './support/server-client-tools';

const ROLE = `medora_backup_${randomUUID().slice(0, 8)}`;
const TEMPLATE = readFileSync(resolve(__dirname, '../prisma/roles/provision-backup-role.sql'), 'utf8');
const SCRIPT = TEMPLATE.replaceAll('__BACKUP_ROLE__', ROLE);
/** Login password of a role that exists for this file only. */
const PASSWORD = randomUUID();

let database: IsolatedDatabase;
let owner: Client;
let backup: Client;
let dir: string;
let pgbin: string | undefined;
let toolsMismatch = '';

async function refused(sql: string): Promise<string> {
  await backup.query('BEGIN');
  try {
    await backup.query('SET TRANSACTION READ WRITE');
    await backup.query(sql);
    return 'allowed';
  } catch (error) {
    return String((error as { code?: unknown }).code);
  } finally {
    await backup.query('ROLLBACK');
  }
}

/** Dumps the data of one table as the backup role. */
function dump(table: string): Promise<{ code: number; output: string }> {
  const url = new URL(database.url);
  return new Promise((done) => {
    execFile(
      pgbin === undefined ? 'pg_dump' : join(pgbin, 'pg_dump'),
      ['-h', url.hostname, '-p', url.port || '5432', '-U', ROLE, '-d', database.name, '--data-only', '-t', table],
      { cwd: dir, timeout: 60_000, maxBuffer: 64 * 1024 * 1024, env: { PATH: process.env['PATH'], HOME: dir, PGPASSWORD: PASSWORD } },
      (error, stdout, stderr) =>
        done({ code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1, output: `${stdout}\n${stderr}` }),
    );
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medora-backup-role-'));
  database = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'backuprole');
  owner = new Client({ connectionString: database.url });
  await owner.connect();
  await owner.query(SCRIPT);
  await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  const url = new URL(database.url);
  url.username = ROLE;
  url.password = PASSWORD;
  backup = new Client({ connectionString: url.toString() });
  await backup.connect();

  const { rows } = await owner.query<{ major: number }>("SELECT current_setting('server_version_num')::int / 10000 AS major");
  const server = rows[0]!.major;
  const client = await clientMajor();
  if (!(client >= server)) {
    pgbin = await serverClientTools(dir, url.port || '5432', server, {
      PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: ROLE, PGDATABASE: database.name, PGPASSWORD: PASSWORD,
    });
    if (pgbin === undefined) toolsMismatch = `pg_dump ${String(client)} cannot dump PostgreSQL ${String(server)}, and no local container has usable tools`;
  }
}, 180_000);

afterAll(async () => {
  await backup?.end();
  try {
    await closeThenDrop(owner, database);
  } finally {
    const admin = new Client({ connectionString: process.env['DATABASE_URL'] });
    await admin.connect();
    await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await admin.end();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

describe('the backup role', { timeout: 90_000 }, () => {
  it('is no superuser, owns nothing, and belongs to pg_read_all_data only', async () => {
    const { rows } = await owner.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls,
              (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned,
              (SELECT array_agg(g.rolname::text) FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS member_of
         FROM pg_roles r WHERE rolname = $1`,
      [ROLE],
    );
    expect(rows).toEqual([
      { rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: true, owned: 0, member_of: ['pg_read_all_data'] },
    ]);
  });

  it('reads every table and sequence, so a new migration needs no new grant', async () => {
    const { rows } = await owner.query<{ unreadable: string | null; total: number }>(
      `SELECT string_agg(c.oid::regclass::text, ', ') FILTER (WHERE NOT readable) AS unreadable, count(*)::int AS total
         FROM (SELECT c.oid, CASE c.relkind WHEN 'S' THEN has_sequence_privilege($1, c.oid, 'SELECT') ELSE has_table_privilege($1, c.oid, 'SELECT') END
                      AND has_schema_privilege($1, c.relnamespace, 'USAGE') AS readable
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relkind IN ('r', 'p', 'S') AND n.nspname IN ('public', 'app_rls', 'app_rls_private')) c`,
      [ROLE],
    );
    expect(rows[0]!.unreadable).toBeNull();
    expect(rows[0]!.total).toBeGreaterThan(140);
  });

  it('holds no write privilege on any table, and may not create, delete or run maintenance', async () => {
    const { rows } = await owner.query<{ writable: string | null }>(
      `SELECT string_agg(c.oid::regclass::text, ', ') AS writable
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'app_rls', 'app_rls_private')
          AND has_table_privilege($1, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')`,
      [ROLE],
    );
    expect(rows[0]!.writable).toBeNull();
    // Also when it turns its read-only default off, as `refused` does.
    for (const sql of [
      'UPDATE public.patients SET updated_at = now()',
      'DELETE FROM public.audit_events',
      'CREATE TABLE public.backup_was_here (n int)',
      "SELECT public.drop_audit_events_partition('audit_events_2000_01')",
      "SELECT app_rls_private.install_context_key(decode(repeat('00', 32), 'hex'))",
    ])
      expect(await refused(sql), sql).toBe('42501');
    expect((await backup.query('SHOW default_transaction_read_only')).rows).toEqual([{ default_transaction_read_only: 'on' }]);
  });

  it('dumps the rows of every hospital from a table with row-level security', async (ctx) => {
    if (toolsMismatch !== '') {
      if (process.env['CI'] === 'true') throw new Error(toolsMismatch);
      return ctx.skip(toolsMismatch);
    }
    const count = async (): Promise<number> => (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM public.patients')).rows[0]!.n;
    const secured = await owner.query<{ s: boolean }>("SELECT relrowsecurity AS s FROM pg_class WHERE oid = 'public.patients'::regclass");
    expect(secured.rows[0]!.s).toBe(true);
    expect(await count()).toBeGreaterThan(0);
    const { code, output } = await dump('public.patients');
    expect(code, output.slice(-400)).toBe(0);
    const copied = /^COPY public\.patients .*\n([\s\S]*?)^\\\.$/m.exec(output)?.[1]?.split('\n').filter(Boolean) ?? [];
    expect(copied).toHaveLength(await count());

    // Control: without BYPASSRLS the dump stops, it does not quietly leave rows out.
    await owner.query(`ALTER ROLE ${ROLE} NOBYPASSRLS`);
    try {
      const partial = await dump('public.patients');
      expect(partial.code).not.toBe(0);
      expect(partial.output).toContain('row-level security');
    } finally {
      await owner.query(`ALTER ROLE ${ROLE} BYPASSRLS`);
    }
  });

  it('run again: narrows a role that was widened by hand, and refuses an extra membership', async () => {
    await owner.query(`ALTER ROLE ${ROLE} CREATEROLE CREATEDB`);
    await owner.query(SCRIPT);
    const { rows } = await owner.query('SELECT rolcreaterole OR rolcreatedb AS wide FROM pg_roles WHERE rolname = $1', [ROLE]);
    expect(rows).toEqual([{ wide: false }]);
    await owner.query(`GRANT pg_monitor TO ${ROLE}`);
    try {
      await expect(owner.query(SCRIPT)).rejects.toThrow(/also a member of: pg_monitor/);
    } finally {
      await owner.query(`REVOKE pg_monitor FROM ${ROLE}`);
    }
  });
});
