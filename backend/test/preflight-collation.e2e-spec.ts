/**
 * `prisma/ops/preflight.sql` and the collation version (backup and restore
 * runbook, section 11.1). After an operating-system change under the same data
 * files, text indexes can be sorted differently from what the server expects.
 * The version is set by hand here: no test server changes its C library.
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

const PREFLIGHT = readFileSync(resolve(__dirname, '../prisma/ops/preflight.sql'), 'utf8');

let database: IsolatedDatabase;
let db: Client;

function preflight(): Promise<string> {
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
        '-v',
        'runtime_role=pg_monitor',
      ],
      {
        timeout: 60_000,
        env: { PATH: process.env['PATH'], PGPASSWORD: decodeURIComponent(url.password) },
      },
      (_error, stdout, stderr) => done(`${stdout}\n${stderr}`),
    );
    child.stdin?.end(PREFLIGHT);
  });
}

beforeAll(async () => {
  database = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'collation');
  db = new Client({ connectionString: database.url });
  await db.connect();
}, 120_000);

afterAll(async () => {
  await closeThenDrop(db, database);
}, 60_000);

/**
 * Column collations, because one server can show every situation with them: ICU
 * reports a version on every image, and the C library reports none for `C`.
 */
describe('preflight.sql: collation version', () => {
  const inUse = async (name: string): Promise<string | null> =>
    (
      await db.query<{ v: string | null }>(
        'SELECT pg_collation_actual_version($1::regcollation) AS v',
        [`public.${name}`],
      )
    ).rows[0]!.v;
  const record = (name: string, version: string | null): Promise<unknown> =>
    db.query('UPDATE pg_collation SET collversion = $2 WHERE oid = $1::regcollation', [
      `public.${name}`,
      version,
    ]);
  const refresh = (name: string): Promise<unknown> =>
    db.query(`ALTER COLLATION public.${name} REFRESH VERSION`);

  const NEEDS_REINDEX = 'FAIL collation version changed: ';
  const NEEDS_RESTORE = 'FAIL collation version missing on one side: ';

  beforeAll(async () => {
    await db.query("CREATE COLLATION public.versioned (provider = icu, locale = 'en')");
    await db.query("CREATE COLLATION public.unversioned (provider = libc, locale = 'C')");
    await db.query(
      'CREATE TABLE public.collation_probe (a text COLLATE public.versioned, b text COLLATE public.unversioned)',
    );
    expect(await inUse('versioned')).not.toBeNull();
    expect(await inUse('unversioned')).toBeNull();
  });

  it('passes while the recorded version is the one in use, and while neither side has one', async () => {
    const output = await preflight();
    expect(output).toContain('INFO collation version:');
    expect(output).not.toContain('FAIL collation version');
  });

  it('both sides differ: asks for REINDEX and then REFRESH, which PostgreSQL accepts', async () => {
    await record('versioned', '1.0-other');
    const output = await preflight();
    expect(output).toMatch(
      /FAIL collation version changed: .*REINDEX.*REFRESH.*collation versioned recorded 1\.0-other, in use \d/,
    );
    expect(output).not.toContain(NEEDS_RESTORE);
    expect(output).toContain('preflight FAILED');

    await refresh('versioned');
    expect(await preflight()).not.toContain('FAIL collation version');
  });

  it.each([
    {
      side: 'nothing recorded, a version in use',
      name: 'versioned',
      recorded: null,
      shown: /recorded none, in use \d/,
    },
    {
      side: 'a version recorded, none in use',
      name: 'unversioned',
      recorded: '2.36',
      shown: /recorded 2\.36, in use none/,
    },
  ])(
    '$side: asks for a dump and restore, because PostgreSQL refuses REFRESH',
    async ({ name, recorded, shown }) => {
      const before = await inUse(name);
      await record(name, recorded);
      try {
        const output = await preflight();
        const line = output.split('\n').find((text) => text.includes(NEEDS_RESTORE)) ?? '';
        expect(line, output).toMatch(/refuses REFRESH.*logical dump.*new cluster.*§11\.1/);
        expect(line).toMatch(shown);
        expect(output).not.toContain(NEEDS_REINDEX);
        expect(output).toContain('preflight FAILED');
        await expect(refresh(name)).rejects.toThrow('invalid collation version change');
      } finally {
        await record(name, before);
      }
    },
  );

  it('names both situations when a database has both', async () => {
    await record('versioned', '1.0-other');
    await record('unversioned', '2.36');
    try {
      const output = await preflight();
      expect(output).toMatch(
        /FAIL collation version changed: .*collation versioned recorded 1\.0-other/,
      );
      expect(output).toMatch(
        /FAIL collation version missing on one side: .*collation unversioned recorded 2\.36/,
      );
    } finally {
      await record('versioned', await inUse('versioned'));
      await record('unversioned', null);
    }
  });

  it('checks the version of the database itself', async () => {
    const version = async (): Promise<string | null> =>
      (
        await db.query<{ v: string | null }>(
          'SELECT pg_database_collation_actual_version(oid) AS v FROM pg_database WHERE datname = current_database()',
        )
      ).rows[0]!.v;
    const actual = await version();
    await db.query(
      "UPDATE pg_database SET datcollversion = '1.0-other' WHERE datname = current_database()",
    );
    try {
      const output = await preflight();
      // What the server's own C library reports decides which of the two it is.
      expect(output).toContain(actual === null ? NEEDS_RESTORE : NEEDS_REINDEX);
      expect(output).toMatch(/database \S+ recorded 1\.0-other, in use/);
      expect(output).toContain('preflight FAILED');
    } finally {
      await db.query(
        'UPDATE pg_database SET datcollversion = $1 WHERE datname = current_database()',
        [actual],
      );
    }
  });

  it('a database made from template0, as a restore makes it, has equal versions', async () => {
    const copy = `${database.name}_copy`;
    await db.query(`CREATE DATABASE ${copy} TEMPLATE template0`);
    try {
      const { rows } = await db.query(
        'SELECT datcollversion IS NOT DISTINCT FROM pg_database_collation_actual_version(oid) AS same FROM pg_database WHERE datname = $1',
        [copy],
      );
      expect(rows).toEqual([{ same: true }]);
    } finally {
      await db.query(`DROP DATABASE ${copy}`);
    }
  });
});
