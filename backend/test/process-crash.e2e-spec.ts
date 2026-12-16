import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { nodeCli } from './support/node-cli';

/**
 * #301, #55 review Q14: a process crash — an unhandled rejection, an
 * uncaught exception, a boot failure — is reported through the ADR-061
 * redaction and still ends the process with exit code 1, as Node's default
 * handler did.
 *
 * Each case runs in its own child process (`fixtures/process-crash/crash.ts`,
 * installed the way `main.ts` installs it), because what is under test is
 * what the process writes and how it ends. No Nest application and no
 * database client is built. Synthetic data only.
 */
const BACKEND = resolve(__dirname, '..');
const FIXTURE = join(__dirname, 'fixtures', 'process-crash', 'crash.ts');

/**
 * Runs the fixture under tsx in a child. Through `nodeCli`, not
 * `node_modules/.bin/tsx`: on Windows that is a shell shim `spawnSync` cannot
 * start, and every case here failed with `status: null` and no output. A child
 * that could not be started is now an error, not empty output.
 */
function launch(mode: string, env?: NodeJS.ProcessEnv): SpawnSyncReturns<string> {
  const [command, args] = nodeCli('tsx', [FIXTURE, mode]);
  const child = spawnSync(command, args, {
    cwd: BACKEND,
    encoding: 'utf8',
    timeout: 30_000,
    ...(env === undefined ? {} : { env }),
  });
  if (child.error !== undefined) throw child.error;
  return child;
}

const HANDLE = 'PT-7K2M9Q45';
const MASKED_HANDLE = 'PT-****45';
const PRISMA_TEXT = 'Synthetic Testname';

interface Run {
  readonly status: number | null;
  readonly output: string;
  readonly crash: Record<string, unknown> & { err: Record<string, unknown> };
}

function run(mode: string): Run {
  const child = launch(mode, { ...process.env, NODE_OPTIONS: '' });
  const output = `${child.stdout}${child.stderr}`;
  const lines = output
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const crashes = lines.filter((line) => line['level'] === 60);
  // The output is quoted (one line) so a raw Node crash in it is shown, not
  // parsed by the reporter as this test's own stack.
  expect(crashes, `one fatal line expected in ${JSON.stringify(output)}`).toHaveLength(1);
  return { status: child.status, output, crash: crashes[0] as Run['crash'] };
}

/** Nothing of the Prisma error but its class, code and frames. */
function expectNoPrismaDetail(output: string): void {
  expect(output).not.toContain(HANDLE);
  expect(output).not.toContain(PRISMA_TEXT);
  expect(output).not.toContain('Failing row');
  expect(output).not.toContain('already exists');
  expect(output).not.toContain('driverAdapterError');
  expect(output).not.toContain('meta');
}

describe('process crash output goes through the PHI redaction (#301)', () => {
  it('an unhandled rejection: exit 1, one fatal line, the handle masked, no extras', () => {
    const { status, output, crash } = run('rejection-plain');

    expect(status).toBe(1);
    expect(crash['origin']).toBe('unhandledRejection');
    expect(crash['msg']).toBe('Process crashed: unhandledRejection');
    expect(crash.err).toMatchObject({
      type: 'Error',
      errorCode: 'E_SYNTHETIC',
      message: `chart lookup failed for ${MASKED_HANDLE}`,
    });
    expect(crash.err['stack']).toContain('\n    at ');
    expect(output).toContain(MASKED_HANDLE);
    expect(output).not.toContain(HANDLE);
    // Enumerable extras (`patient.publicId`) are never copied.
    expect(output).not.toContain('publicId');
  });

  it('an unhandled rejection of a Prisma error: class, code and frames only', () => {
    const { status, output, crash } = run('rejection-prisma');

    expect(status).toBe(1);
    expect(crash.err).toMatchObject({ type: 'PrismaClientKnownRequestError', errorCode: 'P2002' });
    expect(crash.err).not.toHaveProperty('message');
    expect(String(crash.err['stack'])).toMatch(/^ {4}at /);
    expectNoPrismaDetail(output);
  });

  it('a rejection with a non-Error reason: Node’s wrapper, whose message is the inspected reason, is withheld', () => {
    const { status, output, crash } = run('rejection-non-error');

    expect(status).toBe(1);
    expect(crash.err).toEqual({
      type: 'UnhandledPromiseRejection',
      errorCode: 'ERR_UNHANDLED_REJECTION',
    });
    expectNoPrismaDetail(output);
  });

  it('an uncaught exception: exit 1, masked message and the stack frames', () => {
    const { status, output, crash } = run('exception-plain');

    expect(status).toBe(1);
    expect(crash['origin']).toBe('uncaughtException');
    expect(crash.err['message']).toBe(`chart lookup failed for ${MASKED_HANDLE}`);
    expect(crash.err['stack']).toContain('at Timeout');
    expect(output).not.toContain(HANDLE);
  });

  it('an uncaught Prisma exception: no message, no meta, no handle', () => {
    const { status, output, crash } = run('exception-prisma');

    expect(status).toBe(1);
    expect(crash.err).toMatchObject({ type: 'PrismaClientKnownRequestError', errorCode: 'P2002' });
    expectNoPrismaDetail(output);
  });

  it('a boot failure (the `bootstrap().catch` in main.ts): exit 1, redacted', () => {
    const { status, output, crash } = run('boot-prisma');

    expect(status).toBe(1);
    expect(crash['origin']).toBe('bootstrap');
    expect(crash['msg']).toBe('Process crashed: the application failed to boot');
    expect(crash.err).toMatchObject({ type: 'PrismaClientKnownRequestError', errorCode: 'P2002' });
    expect(crash.err['stack']).toContain('at bootstrap');
    expectNoPrismaDetail(output);
  });

  it('once the app’s pino logger is registered, the report goes through it, with the same exit code', () => {
    const { status, output, crash } = run('pino-prisma');

    expect(status).toBe(1);
    // pino's own fields: the line came through the logger, not the fallback.
    expect(crash).toHaveProperty('hostname');
    expect(crash['origin']).toBe('unhandledRejection');
    expect(crash.err).toMatchObject({ type: 'PrismaClientKnownRequestError', errorCode: 'P2002' });
    expectNoPrismaDetail(output);
  });

  it('installing twice leaves one listener', () => {
    const child = launch('listeners');

    expect(child.status).toBe(0);
    expect(child.stdout.trim()).toBe('1');
  });
});
