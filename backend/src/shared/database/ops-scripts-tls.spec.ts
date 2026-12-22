import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * #398 — the libpq shell scripts refuse a remote target without verified TLS.
 *
 * Runs the REAL scripts with stubs for every PostgreSQL client tool first on
 * PATH. A stub records its call and fails, so "refused before connecting" is
 * "no tool ran", and "the policy let it through" is "the first tool ran". What
 * libpq then does with the settings was checked against a real server (see the
 * pull request).
 */

const PRISMA = resolve(__dirname, '../../../prisma');
const DRILL = join(PRISMA, 'ops/restore-drill.sh');
const VERIFY = join(PRISMA, 'roles/verify-patient-scope-deploy.sh');
const TOOLS = ['psql', 'pg_dump', 'pg_restore', 'pg_dumpall', 'vacuumdb'];

let dir: string;
let calls: string;
let ca: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'medora-ops-tls-'));
  calls = join(dir, 'calls.log');
  ca = join(dir, 'ca.pem');
  writeFileSync(ca, 'stub: only its presence is checked here\n');
  for (const tool of TOOLS) {
    writeFileSync(join(dir, tool), `#!/bin/sh\necho "${tool} gss=$PGGSSENCMODE" >> "$STUB_CALLS"\nexit 1\n`);
    chmodSync(join(dir, tool), 0o755);
  }
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
beforeEach(() => writeFileSync(calls, ''));

interface Run {
  readonly code: number | null;
  readonly output: string;
  readonly calls: string;
}

/** Runs a script with exactly these settings: no PG* variable is inherited. */
function run(script: string, args: string[], vars: Record<string, string>): Run {
  const result = spawnSync('bash', [script, ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 20_000,
    env: { PATH: `${dir}${delimiter}${process.env['PATH'] ?? ''}`, STUB_CALLS: calls, ...vars },
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}`, calls: readFileSync(calls, 'utf8') };
}

const drill = (vars: Record<string, string>): Run =>
  run(DRILL, [], { SRC_DB: 'medora', DST_DB: 'medora_drill', OUT: join(dir, 'out'), PGPASSWORD: 'pw-SECRET', ...vars });
const verify = (url: string, vars: Record<string, string> = {}): Run =>
  run(VERIFY, ['pre'], { OWNER_URL: url, RUNTIME_ROLE: 'medora_app', ...vars });

const verified = (): Record<string, string> => ({ PGSSLMODE: 'verify-full', PGSSLROOTCERT: ca });

function expectRefused(result: Run, message: string): void {
  expect(result.output).toContain('REFUSED before connecting');
  expect(result.output).toContain(message);
  expect(result.output).not.toContain('SECRET');
  expect(result.code).toBe(1);
  expect(result.calls).toBe('');
}

/** The policy let it through: the script went on to its first client tool. */
function expectReached(result: Run): void {
  expect(result.output).not.toContain('REFUSED');
  expect(result.calls).not.toBe('');
}

describe('restore-drill.sh', () => {
  afterAll(() => rmSync(join(dir, 'out'), { recursive: true, force: true }));

  it.each([
    ['a remote source', { SRC_HOST: 'db.example.test' }, 'SRC_HOST is not loopback'],
    ['a remote destination', { DST_HOST: '10.0.0.5' }, 'DST_HOST is not loopback'],
    ['a host list that starts with loopback', { SRC_HOST: '127.0.0.1,db.example.test' }, 'SRC_HOST is not loopback'],
    ['a socket path followed by a host', { SRC_HOST: '/tmp,db.example.test' }, 'SRC_HOST is not loopback'],
    ['a name that only looks like loopback', { SRC_HOST: 'localhost.example.test' }, 'SRC_HOST is not loopback'],
    ['PGHOSTADDR behind a loopback host', { PGHOSTADDR: '10.0.0.5' }, 'PGHOSTADDR is not loopback'],
    ['PGSSLMODE=require', { SRC_HOST: 'db.example.test', PGSSLMODE: 'require', PGSSLROOTCERT: '@CA' }, 'PGSSLMODE=verify-full'],
    ['PGSSLMODE=verify-ca', { SRC_HOST: 'db.example.test', PGSSLMODE: 'verify-ca', PGSSLROOTCERT: '@CA' }, 'PGSSLMODE=verify-full'],
    ['no CA', { SRC_HOST: 'db.example.test', PGSSLMODE: 'verify-full' }, 'PGSSLROOTCERT must name'],
    ['a missing CA', { SRC_HOST: 'db.example.test', PGSSLMODE: 'verify-full', PGSSLROOTCERT: '/nowhere/ca.pem' }, 'PGSSLROOTCERT must name'],
    ['the public CAs', { SRC_HOST: 'db.example.test', PGSSLMODE: 'verify-full', PGSSLROOTCERT: 'system' }, 'PGSSLROOTCERT must name'],
    ['PGSERVICE, even with verified TLS', { PGSSLMODE: 'verify-full', PGSSLROOTCERT: '@CA', PGSERVICE: 'x' }, 'PGSERVICE is set'],
    ['a connection string as SRC_DB', { SRC_DB: 'host=db.example.test password=pw-SECRET' }, 'plain database names'],
    ['a URL as DST_DB', { DST_DB: 'postgresql://u:pw-SECRET@db.example.test' }, 'plain database names'],
    ['a host in PREFLIGHT_ARGS', { PREFLIGHT_ARGS: '-v target_major=19 -h db.example.test' }, 'PREFLIGHT_ARGS may only hold'],
    ['a PREFLIGHT_ARGS ending in a bare -v', { PREFLIGHT_ARGS: '-v target_major=19 -v' }, 'PREFLIGHT_ARGS ends with -v'],
  ] as [string, Record<string, string>, string][])('refuses %s before any tool runs', (_case, vars, message) => {
    const result = drill(Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, v === '@CA' ? ca : v])));
    expectRefused(result, message);
    // Nothing was created either.
    expect(existsSync(join(dir, 'out'))).toBe(false);
  });

  it.each([
    ['the defaults', {}],
    ['localhost in any case', { SRC_HOST: 'LocalHost', DST_HOST: '::1' }],
    ['socket directories', { SRC_HOST: '/var/run/postgresql', DST_HOST: '/tmp' }],
    ['documented PREFLIGHT_ARGS', { PREFLIGHT_ARGS: '-v target_major=19 -v allow_no_statement_timeout=1' }],
  ] as [string, Record<string, string>][])('accepts %s without TLS', (_case, vars) => {
    expectReached(drill(vars));
  });

  it('accepts remote hosts with verified TLS, and turns off GSS encryption', () => {
    const result = drill({ SRC_HOST: 'db.example.test', DST_HOST: 'db2.example.test', ...verified() });
    expectReached(result);
    expect(result.calls).toContain('gss=disable');
  });
});

describe('verify-patient-scope-deploy.sh', () => {
  const U = 'postgresql://owner:pw-SECRET@';

  it.each([
    ['a remote host', `${U}db.example.test:5432/medora?schema=public`],
    ['a host list', `${U}localhost:5432,db.example.test:5432/medora`],
    ['a percent-encoded host list', `${U}localhost%2Cdb.example.test/medora`],
    ['host= over a loopback URL', `${U}localhost/medora?host=db.example.test`],
    ['a repeated host=, remote last', `${U}localhost/medora?host=localhost&host=db.example.test`],
    ['a repeated host=, remote first', `${U}localhost/medora?host=db.example.test&host=localhost`],
    ['hostaddr= over a loopback URL', `${U}localhost/medora?hostaddr=10.0.0.5`],
    ['host= after the stripped schema', `${U}localhost/medora?schema=public&host=db.example.test`],
    ['host= without a database', `${U}localhost?host=db.example.test`],
    ['a ? inside the user info', 'postgresql://localhost?pw-SECRET@db.example.test/medora'],
    ['the postgres:// scheme', 'postgres://owner:pw-SECRET@db.example.test/medora'],
  ])('refuses %s before psql runs', (_case, url) => {
    expectRefused(verify(url), 'OWNER_URL is not loopback');
  });

  it.each([
    ['a percent-encoded parameter name', `${U}localhost/medora?%68ost=db.example.test`, 'not plain lower-case'],
    ['a service', `${U}localhost/medora?service=prod`, 'must not carry service'],
    ['a service file', `${U}localhost/medora?servicefile=/x`, 'must not carry servicefile'],
    ['a keyword/value string', 'host=localhost password=pw-SECRET dbname=medora', 'white space'],
    ['a one-keyword string', 'host=db.example.test', 'must be a postgresql:// URL'],
    ['a bare database name', 'medora', 'must be a postgresql:// URL'],
    ['an unencoded / in the password', 'postgresql://owner:pw/SECRET@localhost/medora', 'malformed'],
    ['an unencoded @ in the password', 'postgresql://owner:pw@SECRET@localhost/medora', 'malformed'],
  ])('refuses %s, verified TLS or not', (_case, url, message) => {
    expectRefused(verify(url), message);
    expectRefused(verify(url, verified()), message);
  });

  it.each([
    ['PGHOST when the URL has no host', 'postgresql:///medora', { PGHOST: 'db.example.test' }, 'OWNER_URL is not loopback'],
    ['PGHOSTADDR', `${U}localhost/medora`, { PGHOSTADDR: '10.0.0.5' }, 'OWNER_URL is not loopback'],
    ['PGSERVICE', `${U}localhost/medora`, { PGSERVICE: 'prod' }, 'PGSERVICE is set'],
  ])('refuses %s from the environment', (_case, url, vars, message) => {
    expectRefused(verify(url, vars), message);
  });

  // libpq lets each of these win over PGSSLMODE / PGSSLROOTCERT.
  it.each(['sslmode=disable', 'sslmode=require', 'sslrootcert=/tmp/other.pem', 'ssl=true', 'gssencmode=require', 'requiressl=1'])(
    'refuses a remote URL with ?%s although verified TLS is exported',
    (param) => {
      expectRefused(verify(`${U}db.example.test/medora?${param}`, verified()), 'must not carry TLS parameters');
    },
  );

  it.each([
    ['loopback', `${U}localhost:5432/medora?schema=public`, {}],
    ['loopback with its own sslmode', `${U}127.0.0.1/medora?sslmode=disable`, {}],
    ['IPv6 loopback', `${U}[::1]:5432/medora`, {}],
    ['a socket directory', 'postgresql://%2Fvar%2Frun%2Fpostgresql/medora', {}],
    ['a socket directory as host=', 'postgresql:///medora?host=/var/run/postgresql', {}],
    ['the default socket', 'postgresql:///medora', {}],
  ])('accepts %s without TLS', (_case, url, vars) => {
    expectReached(verify(url, vars));
  });

  it('accepts a remote URL with verified TLS', () => {
    const result = verify(`${U}db.example.test:5432/medora?schema=public&connect_timeout=5`, verified());
    expectReached(result);
    expect(result.calls).toContain('gss=disable');
  });
});
