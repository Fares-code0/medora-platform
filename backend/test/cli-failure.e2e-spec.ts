import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { nodeCli } from './support/node-cli';

/**
 * #55, #301: an operator command's unhandled failure — a Nest DI failure
 * while its container is built, or an error its own code did not handle —
 * is reported through the ADR-061 redaction, and the exit code is the one
 * the commands always used (1; a handled outcome keeps its own code).
 *
 * Each case runs in its own child process (`fixtures/cli-failure/cli.ts`,
 * wired the way `bootstrap-admin`, `reencrypt-envelopes` and
 * `retention-dry-run` are), because what is under test is what the process
 * writes and how it ends. No database is used; synthetic data only.
 */
const BACKEND = resolve(__dirname, '..');
const FIXTURE = join(__dirname, 'fixtures', 'cli-failure', 'cli.ts');

const HANDLE = 'PT-7K2M9Q45';
const MASKED_HANDLE = 'PT-****45';
const PRISMA_TEXT = 'Synthetic Testname';
const EMAIL = 'synthetic.person@example.test';

function run(mode: string): { status: number | null; output: string } {
  // tsx through `nodeCli`: `node_modules/.bin/tsx` cannot be started on Windows.
  const [command, args] = nodeCli('tsx', [FIXTURE, mode]);
  const child = spawnSync(command, args, {
    cwd: BACKEND,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  // A child that could not be started is an error, not empty output.
  if (child.error !== undefined) throw child.error;
  return { status: child.status, output: `${child.stdout}${child.stderr}` };
}

function expectNoPhi(output: string): void {
  expect(output).not.toContain(HANDLE);
  expect(output).not.toContain(PRISMA_TEXT);
  expect(output).not.toContain(EMAIL);
  expect(output).not.toContain('Failing row');
  expect(output).not.toContain('already exists');
  expect(output).not.toContain('driverAdapterError');
}

describe('CLI command failures go through the PHI redaction (#55, #301)', () => {
  it('a DI failure while the container is built: exit 1, Nest’s raw line replaced, class and code only', () => {
    const { status, output } = run('di-failure');

    expect(status).toBe(1);
    expect(output).toContain('Nest failed to create the application');
    expect(output).toContain('PrismaClientKnownRequestError [P2002]: message withheld');
    expectNoPhi(output);
  });

  it('a Prisma error the command did not handle: exit 1, message withheld', () => {
    const { status, output } = run('command-prisma');

    expect(status).toBe(1);
    expect(output.trim()).toBe(
      'PrismaClientKnownRequestError [P2002]: message withheld (a database error can quote row values; the code identifies it)',
    );
    expectNoPhi(output);
  });

  it('an ordinary error: exit 1, its message kept for the operator, masked', () => {
    const { status, output } = run('command-plain');

    expect(status).toBe(1);
    expect(output.trim()).toBe(`Error: lookup failed for ${MASKED_HANDLE} ([email])`);
    expectNoPhi(output);
  });

  it('an invalid environment: exit 1, the list of variables as before', () => {
    const { status, output } = run('env-invalid');

    expect(status).toBe(1);
    expect(output).toContain('Invalid environment configuration:');
    expect(output).toContain('SYNTHETIC_VAR — is required');
  });

  it('a handled outcome keeps the command’s own exit code', () => {
    const { status, output } = run('exit-code');

    expect(status).toBe(4);
    expect(output).toBe('');
  });
});
