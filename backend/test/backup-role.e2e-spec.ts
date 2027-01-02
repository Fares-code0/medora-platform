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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  closeThenDrop,
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './support/isolated-database';
import { clientMajor, serverClientTools } from './support/server-client-tools';

const ROLE = `medora_backup_${randomUUID().slice(0, 8)}`;
const TEMPLATE = readFileSync(
  resolve(__dirname, '../prisma/roles/provision-backup-role.sql'),
  'utf8',
);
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
      [
        '-h',
        url.hostname,
        '-p',
        url.port || '5432',
        '-U',
        ROLE,
        '-d',
        database.name,
        '--data-only',
        '-t',
        table,
      ],
      {
        cwd: dir,
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { PATH: process.env['PATH'], HOME: dir, PGPASSWORD: PASSWORD },
      },
      (error, stdout, stderr) =>
        done({
          code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1,
          output: `${stdout}\n${stderr}`,
        }),
    );
  });
}

/**
 * Roles belong to the whole server. A migration grants functions to every
 * login that can read, so a spec that migrates a database of its own meanwhile
 * grants them to this role too, and it cannot be dropped until that database
 * is. Waits for it; after 40 s the role stays behind, unable to sign in.
 */
async function dropRole(admin: Client): Promise<void> {
  for (const until = Date.now() + 40_000; ; ) {
    try {
      await admin.query(`DROP ROLE IF EXISTS ${ROLE}`);
      return;
    } catch (error) {
      if ((error as { code?: unknown }).code !== '2BP01') throw error;
      if (Date.now() > until) break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  await admin.query(`ALTER ROLE ${ROLE} NOLOGIN PASSWORD NULL`);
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

  const { rows } = await owner.query<{ major: number }>(
    "SELECT current_setting('server_version_num')::int / 10000 AS major",
  );
  const server = rows[0]!.major;
  const client = await clientMajor();
  if (!(client >= server)) {
    pgbin = await serverClientTools(dir, url.port || '5432', server, {
      PGHOST: url.hostname,
      PGPORT: url.port || '5432',
      PGUSER: ROLE,
      PGDATABASE: database.name,
      PGPASSWORD: PASSWORD,
    });
    if (pgbin === undefined)
      toolsMismatch = `pg_dump ${String(client)} cannot dump PostgreSQL ${String(server)}, and no local container has usable tools`;
  }
}, 180_000);

afterAll(async () => {
  await backup?.end();
  try {
    await closeThenDrop(owner, database);
  } finally {
    const admin = new Client({ connectionString: process.env['DATABASE_URL'] });
    await admin.connect();
    await dropRole(admin);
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
      {
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolbypassrls: true,
        owned: 0,
        member_of: ['pg_read_all_data'],
      },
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
    expect((await backup.query('SHOW default_transaction_read_only')).rows).toEqual([
      { default_transaction_read_only: 'on' },
    ]);
  });

  it('dumps the rows of every hospital from a table with row-level security', async (ctx) => {
    if (toolsMismatch !== '') {
      if (process.env['CI'] === 'true') throw new Error(toolsMismatch);
      return ctx.skip(toolsMismatch);
    }
    const count = async (): Promise<number> =>
      (await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM public.patients')).rows[0]!
        .n;
    const secured = await owner.query<{ s: boolean }>(
      "SELECT relrowsecurity AS s FROM pg_class WHERE oid = 'public.patients'::regclass",
    );
    expect(secured.rows[0]!.s).toBe(true);
    expect(await count()).toBeGreaterThan(0);
    const { code, output } = await dump('public.patients');
    expect(code, output.slice(-400)).toBe(0);
    const copied =
      /^COPY public\.patients .*\n([\s\S]*?)^\\\.$/m
        .exec(output)?.[1]
        ?.split('\n')
        .filter(Boolean) ?? [];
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

  it('run again: accepts the role it made, narrows one that was widened by hand, and pg_dump still works', async (ctx) => {
    await owner.query(SCRIPT);
    // A direct CONNECT is needed where PUBLIC has none, and it changes nothing.
    await owner.query(`GRANT CONNECT ON DATABASE ${database.name} TO ${ROLE}`);
    await owner.query(`ALTER ROLE ${ROLE} CREATEROLE CREATEDB`);
    await owner.query(SCRIPT);
    const { rows } = await owner.query(
      'SELECT rolcreaterole OR rolcreatedb AS wide, rolbypassrls FROM pg_roles WHERE rolname = $1',
      [ROLE],
    );
    expect(rows).toEqual([{ wide: false, rolbypassrls: true }]);
    if (toolsMismatch !== '') return ctx.skip(toolsMismatch);
    const { code, output } = await dump('public.patients');
    expect(code, output.slice(-400)).toBe(0);
  });
});

/**
 * The name given may be that of a role that already exists and may write. The
 * script then stops before it changes anything.
 */
describe('a role that is not a backup role', { timeout: 90_000 }, () => {
  const OTHER = `${ROLE}_other`;
  const ELSEWHERE = `${ROLE}_elsewhere`;

  /** Runs the template for `OTHER` with psql, exactly as its header says. */
  function provision(): Promise<{ code: number; output: string }> {
    const url = new URL(database.url);
    return new Promise((done) => {
      const child = execFile(
        'psql',
        [
          '-X',
          '-h',
          url.hostname,
          '-p',
          url.port || '5432',
          '-U',
          decodeURIComponent(url.username),
          '-d',
          database.name,
          '-v',
          'ON_ERROR_STOP=1',
        ],
        {
          timeout: 60_000,
          env: { PATH: process.env['PATH'], PGPASSWORD: decodeURIComponent(url.password) },
        },
        (error, stdout, stderr) =>
          done({
            code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1,
            output: `${stdout}\n${stderr}`,
          }),
      );
      child.stdin?.end(TEMPLATE.replaceAll('__BACKUP_ROLE__', OTHER));
    });
  }

  /** Everything the script could have changed about the role. */
  const state = async (): Promise<unknown> =>
    (
      await owner.query(
        `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolconfig,
                (SELECT array_agg(g.rolname::text ORDER BY 1) FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid) AS member_of
           FROM pg_roles r WHERE rolname = $1`,
        [OTHER],
      )
    ).rows;

  beforeAll(async () => {
    await owner.query(`CREATE DATABASE ${ELSEWHERE} TEMPLATE template0`);
    await owner.query('CREATE SCHEMA backup_probe');
    await owner.query('CREATE TABLE backup_probe.t (a int, b int)');
    await owner.query('CREATE SEQUENCE backup_probe.s');
    await owner.query(
      "CREATE FUNCTION backup_probe.f() RETURNS void LANGUAGE sql SECURITY DEFINER AS 'DELETE FROM backup_probe.t'",
    );
    await owner.query('REVOKE ALL ON FUNCTION backup_probe.f() FROM PUBLIC');
  }, 60_000);

  beforeEach(async () => {
    // CREATEDB and CREATEROLE, so that a change by the script would show.
    await owner.query(`CREATE ROLE ${OTHER} LOGIN CREATEDB CREATEROLE`);
  });

  afterEach(async () => {
    const url = new URL(database.url);
    url.pathname = `/${ELSEWHERE}`;
    const elsewhere = new Client({ connectionString: url.toString() });
    await elsewhere.connect();
    await elsewhere.query(`DROP OWNED BY ${OTHER}`);
    await elsewhere.end();
    await owner.query(`DROP OWNED BY ${OTHER}`);
    await owner.query(`DROP ROLE ${OTHER}`);
  });

  afterAll(async () => {
    await owner.query('DROP SCHEMA backup_probe CASCADE');
    await owner.query(`DROP DATABASE ${ELSEWHERE}`);
  });

  it.each([
    ['is a superuser', 'ALTER ROLE $ SUPERUSER', /is a superuser/],
    [
      'owns a table',
      'CREATE TABLE backup_probe.mine (n int); ALTER TABLE backup_probe.mine OWNER TO $',
      /owns 1 object/,
    ],
    ['may update a table', 'GRANT UPDATE ON public.patients TO $', /may write: .*table patients/],
    [
      'may update one column',
      'GRANT UPDATE (b) ON backup_probe.t TO $',
      /may write: .*table backup_probe\.t/,
    ],
    [
      'may truncate a table',
      'GRANT TRUNCATE ON backup_probe.t TO $',
      /may write: .*table backup_probe\.t/,
    ],
    [
      'may advance a sequence',
      'GRANT USAGE ON SEQUENCE backup_probe.s TO $',
      /may write: .*sequence backup_probe\.s/,
    ],
    [
      'may create in a schema',
      'GRANT CREATE ON SCHEMA backup_probe TO $',
      /may write: .*schema backup_probe/,
    ],
    [
      'may create in the database',
      'GRANT CREATE ON DATABASE % TO $',
      /may write: .*database medora/,
    ],
    [
      'may run a function as its owner',
      'GRANT EXECUTE ON FUNCTION backup_probe.f() TO $',
      /may write: .*function backup_probe\.f\(\)/,
    ],
    [
      'gets a write privilege on new tables',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT INSERT ON TABLES TO $',
      /may write: .*default privileges/,
    ],
    ['is a member of another role', 'GRANT pg_monitor TO $', /is a member of: pg_monitor/],
  ])('refuses a role that %s, and leaves it as it was', async (_what, grant, message) => {
    await owner.query(grant.replace('$', OTHER).replace('%', database.name));
    const before = await state();
    const { code, output } = await provision();
    expect(output).toMatch(message);
    expect(code).toBe(3);
    expect(await state()).toEqual(before);
  });

  it('refuses a role with a grant in another database, which it cannot read from here', async () => {
    const url = new URL(database.url);
    url.pathname = `/${ELSEWHERE}`;
    const elsewhere = new Client({ connectionString: url.toString() });
    await elsewhere.connect();
    await elsewhere.query('CREATE TABLE public.t (a int)');
    await elsewhere.query(`GRANT INSERT ON public.t TO ${OTHER}`);
    await elsewhere.end();
    const before = await state();
    const { code, output } = await provision();
    expect(output).toContain(`grants in another database: ${ELSEWHERE}`);
    expect(code).toBe(3);
    expect(await state()).toEqual(before);
  });

  it.each([
    ['an ordinary login that may only read', 'GRANT SELECT ON public.patients TO $'],
    ['one that only has BYPASSRLS', 'ALTER ROLE $ BYPASSRLS'],
    ['one that only reads all data', 'GRANT pg_read_all_data TO $'],
  ])('refuses %s: it does not become the backup role', async (_what, change) => {
    await owner.query(change.replace('$', OTHER));
    const before = await state();
    const { code, output } = await provision();
    expect(output).toContain('was not made by this script');
    expect(code).toBe(3);
    expect(await state()).toEqual(before);
  });

  it('refuses a login that another tool uses for replication', async () => {
    await owner.query(`ALTER ROLE ${OTHER} BYPASSRLS REPLICATION`);
    await owner.query(`GRANT pg_read_all_data TO ${OTHER}`);
    const before = await state();
    const { code, output } = await provision();
    expect(output).toContain('it has REPLICATION');
    expect(code).toBe(3);
    expect(await state()).toEqual(before);
  });

  it('renews a role that has both backup rights and none of these problems', async () => {
    await owner.query(`ALTER ROLE ${OTHER} BYPASSRLS`);
    await owner.query(`GRANT pg_read_all_data TO ${OTHER}`);
    const { code, output } = await provision();
    expect(code, output).toBe(0);
    expect(await state()).toMatchObject([
      {
        rolsuper: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolbypassrls: true,
        member_of: ['pg_read_all_data'],
      },
    ]);
  });
});
