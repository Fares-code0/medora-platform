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

import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

const PREFLIGHT = readFileSync(resolve(__dirname, '../prisma/ops/preflight.sql'), 'utf8');

let database: IsolatedDatabase;
let db: Client;

function preflight(): Promise<string> {
  const url = new URL(database.url);
  return new Promise((done) => {
    const child = execFile(
      'psql',
      ['-X', '-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-d', database.name,
        '-v', 'ON_ERROR_STOP=1', '-v', 'runtime_role=pg_monitor'],
      { timeout: 60_000, env: { PATH: process.env['PATH'], PGPASSWORD: decodeURIComponent(url.password) } },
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

describe('preflight.sql: collation version', () => {
  it('says nothing is wrong while the recorded version is the one in use', async () => {
    const output = await preflight();
    expect(output).toContain('INFO collation version:');
    expect(output).not.toContain('collation version changed');
  });

  it('fails when the recorded version of the database is another one', async () => {
    await db.query("UPDATE pg_database SET datcollversion = '1.0-other' WHERE datname = current_database()");
    const output = await preflight();
    expect(output).toMatch(/FAIL collation version changed: .*REINDEX first.*recorded 1\.0-other, in use/);
    expect(output).toContain('preflight FAILED');
  });
});
