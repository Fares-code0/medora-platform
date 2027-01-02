/**
 * #488 — TLS verification around a backup restore, on the wire.
 *
 * `ops-scripts-tls.spec.ts` proves which settings `restore-drill.sh` demands,
 * with stubs for the client tools. This runs the REAL script and the REAL libpq
 * tools against a TLS server, on the source and on the destination side, and
 * then starts the application's own database service on the restored copy: a
 * certificate from an untrusted CA, or for another host, must stop both.
 *
 * CI's PostgreSQL offers no TLS, so `postgres-tls-front.ts` terminates it.
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { PrismaService } from '../src/shared/database';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import {
  createTestCertificates,
  startPostgresTlsFront,
  type PostgresTlsFront,
  type TestCertificates,
} from './support/postgres-tls-front';
import { canCopy, clientMajor, serverClientTools } from './support/server-client-tools';

const DRILL = resolve(__dirname, '../prisma/ops/restore-drill.sh');
const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const WRONG_HOST = /does not match host name "127\.0\.0\.1"/;

let dir: string;
let certificates: TestCertificates;
let front: PostgresTlsFront;
/** The same database behind a certificate that the untrusted CA signed. */
let impostor: PostgresTlsFront;
/** A server that declines TLS. */
let cleartext: PostgresTlsFront;
let source: IsolatedDatabase;
let admin: Client;
let copy: string;
/** Set when no client tools here can copy this server; the copy is then made with TEMPLATE. */
let toolsMismatch: string | undefined;
let fullDrill: Run | undefined;

interface Run {
  readonly code: number;
  readonly output: string;
}

/** Runs the drill with exactly these libpq settings: no PG* variable is inherited. */
function drill(vars: Record<string, string>): Promise<Run> {
  const url = new URL(SHARED_URL);
  return new Promise((done) => {
    execFile(
      'bash',
      [DRILL],
      {
        cwd: dir,
        timeout: 240_000,
        env: {
          PATH: process.env['PATH'],
          HOME: dir,
          PGPASSWORD: decodeURIComponent(url.password),
          PGSSLMODE: 'verify-full',
          PGSSLROOTCERT: certificates.trustedCa,
          OWNER: decodeURIComponent(url.username),
          SUPERUSER: decodeURIComponent(url.username),
          SRC_HOST: 'localhost',
          SRC_PORT: String(front.port),
          SRC_DB: source.name,
          DST_HOST: 'localhost',
          DST_PORT: String(front.port),
          DST_DB: copy,
          OUT: join(dir, 'out'),
          ...vars,
        },
      },
      (error, stdout, stderr) =>
        done({
          code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1,
          output: `${stdout}\n${stderr}`,
        }),
    );
  });
}

const databaseExists = async (name: string): Promise<boolean> =>
  (await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).rowCount === 1;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medora-drill-tls-'));
  certificates = createTestCertificates(dir);
  front = await startPostgresTlsFront(SHARED_URL, certificates.server);
  impostor = await startPostgresTlsFront(SHARED_URL, certificates.impostor);
  cleartext = await startPostgresTlsFront(SHARED_URL);
  source = await createIsolatedDatabase(SHARED_URL, 'drilltls');
  copy = `${source.name}_copy`;
  admin = new Client({ connectionString: SHARED_URL });
  await admin.connect();

  const { rows } = await admin.query<{ major: number }>(
    "SELECT current_setting('server_version_num')::int / 10000 AS major",
  );
  const server = rows[0]?.major ?? 0;
  const client = await clientMajor();
  // The installed tools when they fit, else those of the server's own image.
  const local = canCopy(client, server);
  const url = new URL(SHARED_URL);
  const pgbin = local
    ? undefined
    : await serverClientTools(dir, url.port || '5432', server, {
        PGHOST: 'localhost',
        PGPORT: String(front.port),
        PGUSER: decodeURIComponent(url.username),
        PGDATABASE: source.name,
        PGPASSWORD: decodeURIComponent(url.password),
        PGSSLMODE: 'verify-full',
        PGSSLROOTCERT: certificates.trustedCa,
      });
  if (local || pgbin !== undefined) {
    fullDrill = await drill(pgbin === undefined ? {} : { PGBIN: pgbin });
  } else {
    toolsMismatch = `client tools ${String(client)} cannot copy PostgreSQL ${String(server)} to itself, and no local container has usable ones`;
    await admin.query(`CREATE DATABASE "${copy}" TEMPLATE "${source.name}"`);
  }
}, 420_000);

afterAll(async () => {
  front?.close();
  impostor?.close();
  cleartext?.close();
  try {
    if (copy !== undefined) await admin?.query(`DROP DATABASE IF EXISTS "${copy}" WITH (FORCE)`);
    await admin?.end();
  } finally {
    await source?.drop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

beforeEach(() => {
  front.reset();
  impostor.reset();
  cleartext.reset();
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => void vi.restoreAllMocks());

describe('restore-drill.sh against a TLS server', () => {
  it('restores and verifies the copy over verified TLS', (ctx) => {
    if (fullDrill === undefined) {
      // CI always runs the server in a container, so there the restore has to happen.
      if (process.env['CI'] === 'true') throw new Error(toolsMismatch);
      return ctx.skip(toolsMismatch);
    }
    expect(fullDrill.code, fullDrill.output).toBe(0);
    expect(fullDrill.output).toContain('DRILL PASSED');
  });

  it('control: the trusted CA and the certified host connect on both sides', async () => {
    // Stops at the copy that already exists, or at the client version: both come after connecting.
    const { output } = await drill({});
    expect(output).toMatch(/source server: \d+.* destination server: \d+/);
    expect(front.accepted()).toBeGreaterThanOrEqual(2);
    expect(front.plaintext()).toBe(0);
  }, 60_000);

  it.each([
    ['source: a CA file that did not sign the certificate', () => ({ PGSSLROOTCERT: certificates.untrustedCa }), /certificate verify failed/, 'source'],
    ['source: a certificate from an untrusted CA', () => ({ SRC_PORT: String(impostor.port) }), /certificate verify failed/, 'source'],
    ['source: a host the certificate does not name', () => ({ SRC_HOST: '127.0.0.1' }), WRONG_HOST, 'source'],
    ['source: a server without TLS', () => ({ SRC_PORT: String(cleartext.port) }), /server does not support SSL/, 'source'],
    ['destination: a certificate from an untrusted CA', () => ({ DST_PORT: String(impostor.port) }), /certificate verify failed/, 'destination'],
    ['destination: a host the certificate does not name', () => ({ DST_HOST: '127.0.0.1' }), WRONG_HOST, 'destination'],
    ['destination: a server without TLS', () => ({ DST_PORT: String(cleartext.port) }), /server does not support SSL/, 'destination'],
  ] as const)('refuses the %s, and creates nothing', async (_case, vars, reason, side) => {
    const target = `${source.name}_never`;
    const { code, output } = await drill({ DST_DB: target, ...vars() });
    expect(code, output).toBe(1);
    expect(output).toMatch(reason);
    expect(output).toContain(`FAIL: cannot connect to the ${side}`);
    expect(output).not.toContain('unbound variable');
    expect(impostor.accepted()).toBe(0);
    expect(front.plaintext() + impostor.plaintext() + cleartext.plaintext()).toBe(0);
    expect(await databaseExists(target)).toBe(false);
  }, 60_000);
});

describe('the application on the restored copy (staging boot)', () => {
  /** The real service in staging, connected to the copy as `host:port` under `ca`. */
  async function bootError(host: string, port: number | string, ca: string): Promise<string> {
    const url = new URL(SHARED_URL);
    url.hostname = host;
    url.port = String(port);
    url.pathname = `/${copy}`;
    const prisma = new PrismaService(
      new ConfigService({
        ...loadEnv(),
        APP_ENV: 'staging',
        DATABASE_URL: url.toString(),
        DATABASE_SSL_MODE: 'verify-full',
        DATABASE_SSL_CA_FILE: ca,
      }),
    );
    try {
      await prisma.onModuleInit();
      return 'started';
    } catch (error) {
      return (error as Error).message;
    } finally {
      await prisma.$disconnect().catch(() => undefined);
    }
  }

  // The owner role is refused by the RLS check, which reads the role from the
  // database: that refusal is the proof that the verified connection worked.
  it('control: the trusted CA and the certified host get as far as the role check', async () => {
    expect(await bootError('localhost', front.port, certificates.trustedCa)).toContain('bypasses Row-Level Security');
    expect(front.accepted()).toBeGreaterThan(0);
  }, 30_000);

  it.each([
    ['a CA file that did not sign the certificate', () => bootError('localhost', front.port, certificates.untrustedCa), 'not signed by the CA'],
    ['a certificate from an untrusted CA', () => bootError('localhost', impostor.port, certificates.trustedCa), 'not signed by the CA'],
    ['a host the certificate does not name', () => bootError('127.0.0.1', front.port, certificates.trustedCa), 'does not name the host'],
    ['a server without TLS', () => bootError('localhost', cleartext.port, certificates.trustedCa), 'declined TLS'],
  ])('refuses to start on %s', async (_case, boot, reason) => {
    const message = await boot();
    expect(message).toMatch(/^Staging boot checks failed: could not connect to the database/);
    expect(message).toContain(`(TLS: `);
    expect(message).toContain(reason);
    expect(message).not.toContain('postgresql://');
    expect(front.accepted() + impostor.accepted()).toBe(0);
    expect(front.plaintext() + impostor.plaintext() + cleartext.plaintext()).toBe(0);
  }, 30_000);
});
