/**
 * `prisma/ops/health-check.sql` (#114, #150, #118): each alert is raised by a
 * real, synthetic fault, and a healthy database raises none.
 *
 * Its own database, because the faults include a missing audit partition.
 * Limits are lowered with `-v`, so no test has to wait for minutes.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  closeThenDrop,
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './support/isolated-database';

const SCRIPT = readFileSync(resolve(__dirname, '../prisma/ops/health-check.sql'), 'utf8');

let database: IsolatedDatabase;
let db: Client;

function health(...limits: string[]): Promise<{ code: number; output: string }> {
  return run(SCRIPT, limits);
}

function run(script: string, limits: string[]): Promise<{ code: number; output: string }> {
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
        ...limits.flatMap((limit) => ['-v', limit]),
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
    child.stdin?.end(script);
  });
}

async function session(): Promise<{ client: Client; pid: number }> {
  const client = new Client({ connectionString: database.url });
  await client.connect();
  const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  return { client, pid: rows[0]!.pid };
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

beforeAll(async () => {
  database = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'health');
  db = new Client({ connectionString: database.url });
  await db.connect();
}, 120_000);

afterAll(async () => {
  await closeThenDrop(db, database);
}, 60_000);

describe('health-check.sql', { timeout: 60_000 }, () => {
  it('a healthy database: no alert, exit 0', async () => {
    // Other spec files use the same server, so only what belongs to this database is asserted by name.
    const { output } = await health('connections_percent=100');
    for (const check of [
      'connections',
      'xid_age',
      'audit_partition',
      'audit_default_partition',
      'migration',
    ])
      expect(output, check).toContain(`OK    ${check}:`);
    expect(output).not.toMatch(/WARN {2}sessions/);
  });

  it('warns while the WAL archive is on but has never archived a file, and that is no alert', async () => {
    // Turning the archive on needs a restart of the server, so only the setting is replaced here.
    const { rows } = await db.query(
      'SELECT archived_count::int AS archived, failed_count::int AS failed FROM pg_stat_archiver',
    );
    expect(rows).toEqual([{ archived: 0, failed: 0 }]);
    const setting = "current_setting('archive_mode')";
    expect(SCRIPT.split(setting)).toHaveLength(2);
    const { output } = await run(SCRIPT.replace(setting, "'on'"), ['connections_percent=100']);
    expect(output).toMatch(/WARN {2}wal_archive: on, but no file was ever archived/);
    expect(output).not.toContain('OK    wal_archive');
    expect(output).not.toContain('ALERT wal_archive');
  });

  it('names the session that is idle in a transaction, and not what it ran', async () => {
    const idle = await session();
    try {
      await idle.client.query('BEGIN');
      await idle.client.query("SELECT 'private text' AS note");
      await pause(1_200);
      const { code, output } = await health('idle_seconds=1', 'connections_percent=100');
      expect(code, output).toBe(3);
      expect(output).toMatch(new RegExp(`ALERT idle_in_transaction: .*\\b${String(idle.pid)}\\b`));
      expect(output).not.toContain('private text');
    } finally {
      await idle.client.end();
    }
  });

  it('names who waits for a lock and who holds it', async () => {
    const holder = await session();
    const waiter = await session();
    try {
      await holder.client.query('BEGIN');
      await holder.client.query('LOCK TABLE public.departments IN ACCESS EXCLUSIVE MODE');
      const blocked = waiter.client.query('SELECT count(*) FROM public.departments');
      await pause(1_200);
      const { code, output } = await health('lock_seconds=1', 'connections_percent=100');
      expect(code, output).toBe(3);
      expect(output).toMatch(
        new RegExp(`ALERT lock_wait: .*${String(waiter.pid)} waits for ${String(holder.pid)}`),
      );
      await holder.client.query('ROLLBACK');
      await blocked;
    } finally {
      await holder.client.end();
      await waiter.client.end();
    }
  });

  it.each([
    ['connections', 'connections_percent=0'],
    ['xid_age', 'xid_age=1'],
  ])('alerts on %s over its limit', async (check, limit) => {
    const { code, output } = await health(limit);
    expect(code, output).toBe(3);
    expect(output).toContain(`ALERT ${check}:`);
    expect(output).toMatch(new RegExp(`database health: \\d+ alert\\(s\\): .*${check}`));
  });

  it('alerts on an unfinished migration, but not on one that has just started', async () => {
    const started = (age: string): Promise<unknown> =>
      db.query(
        `INSERT INTO _prisma_migrations (id, checksum, migration_name, started_at, applied_steps_count)
         VALUES (gen_random_uuid(), 'x', 'synthetic_${age.replace(/\W/g, '_')}', now() - $1::interval, 0)`,
        [age],
      );
    try {
      await started('1 minute');
      expect((await health('connections_percent=100')).output).toContain('OK    migration:');
      await started('1 hour');
      expect((await health('connections_percent=100')).output).toContain(
        'ALERT migration: started over 15 minutes ago and not finished: synthetic_1_hour',
      );
    } finally {
      await db.query("DELETE FROM _prisma_migrations WHERE migration_name LIKE 'synthetic_%'");
    }
  });

  it('alerts when next month has no audit partition, and when rows fell into the default one', async () => {
    const { rows } = await db.query<{ name: string }>(
      "SELECT 'audit_events_' || to_char((now() AT TIME ZONE 'UTC') + interval '1 month', 'YYYY_MM') AS name",
    );
    const next = rows[0]!.name;
    await db.query(`ALTER TABLE public.audit_events DETACH PARTITION public.${next}`);
    let { code, output } = await health('connections_percent=100');
    expect(code, output).toBe(3);
    expect(output).toContain(`ALERT audit_partition: missing ${next.replace('audit_events_', '')}`);
    expect(output).toContain('OK    audit_default_partition: empty');

    // A copy of the ledger's shape is enough: only whether the default partition holds a row matters.
    await db.query('ALTER TABLE public.audit_events DETACH PARTITION public.audit_events_default');
    await db.query('DROP TABLE public.audit_events_default');
    await db.query('CREATE TABLE public.audit_events_default AS SELECT 1 AS n');
    ({ code, output } = await health('connections_percent=100'));
    expect(code, output).toBe(3);
    expect(output).toContain('ALERT audit_default_partition: holds rows');
  });
});
