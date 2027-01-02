import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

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
 *
 * `audit-retention` runs as its real entry point
 * (`fixtures/cli-failure/audit-retention.ts`), its providers replaced.
 */
const BACKEND = resolve(__dirname, '..');
const TSX = join(BACKEND, 'node_modules', '.bin', 'tsx');
const FIXTURE = join(__dirname, 'fixtures', 'cli-failure', 'cli.ts');
const AUDIT_RETENTION = join(__dirname, 'fixtures', 'cli-failure', 'audit-retention.ts');

const HANDLE = 'PT-7K2M9Q45';
const MASKED_HANDLE = 'PT-****45';
const PRISMA_TEXT = 'Synthetic Testname';
const EMAIL = 'synthetic.person@example.test';

interface Ended {
  status: number | null;
  output: string;
  stdout: string;
}

function run(mode: string, fixture = FIXTURE, args: readonly string[] = []): Ended {
  const child = spawnSync(TSX, [fixture, mode, ...args], {
    cwd: BACKEND,
    encoding: 'utf8',
    timeout: 30_000,
    env: { ...process.env, NODE_OPTIONS: '' },
  });
  return { status: child.status, output: `${child.stdout}${child.stderr}`, stdout: child.stdout };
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

// Each case boots the real command, some twice: slower than vitest's default allows for.
describe('audit-retention reports its failures the same way (#301)', { timeout: 60_000 }, () => {
  const retention = (mode: string, ...args: string[]): Ended => run(mode, AUDIT_RETENTION, args);

  it('a DI failure while the container is built: exit 1, class and code only', () => {
    const { status, output } = retention('di-failure');

    expect(status).toBe(1);
    expect(output).toContain('Nest failed to create the application');
    expect(output).toContain('PrismaClientKnownRequestError [P2002]: message withheld');
    expectNoPhi(output);
  });

  it('a Prisma error during the sweep: exit 1, message withheld', () => {
    const { status, output } = retention('sweep-prisma');

    expect(status).toBe(1);
    expect(output.trim()).toBe(
      'PrismaClientKnownRequestError [P2002]: message withheld (a database error can quote row values; the code identifies it)',
    );
    expectNoPhi(output);
  });

  it('an ordinary error during the sweep: exit 1, its message kept, masked', () => {
    const { status, output } = retention('sweep-plain');

    expect(status).toBe(1);
    expect(output.trim()).toBe(`Error: lookup failed for ${MASKED_HANDLE} ([email])`);
  });

  it('an unreadable retention window: exit 4, still a refusal, the cause withheld', () => {
    const { status, output } = retention('window-prisma');

    expect(status).toBe(4);
    expect(output).toContain('Refusing: the retention window could not be read (PrismaClientKnownRequestError [P2002]');
    expectNoPhi(output);
  });

  it('a usage error: exit 1, the same readable line, masked', () => {
    const typo = retention('usage', '--dryrun');
    expect(typo.status).toBe(1);
    expect(typo.output.trim()).toBe('Unknown argument(s): --dryrun. Usage: audit:retention [--dry-run]');

    const pasted = retention('usage', HANDLE);
    expect(pasted.status).toBe(1);
    expect(pasted.output.trim()).toBe(`Unknown argument(s): ${MASKED_HANDLE}. Usage: audit:retention [--dry-run]`);
  });

  it('a handled outcome keeps the command’s own exit code', () => {
    expect(retention('no-url').status).toBe(2);
    expect(retention('not-entitled').status).toBe(3);
  });

  it('a sweep: exit 0, its result alone on stdout, a warning’s text kept and masked', () => {
    const { status, output, stdout } = retention('ok');

    expect(status).toBe(0);
    expect(JSON.parse(stdout)).toEqual({ dropped: [] });
    expect(output).toContain(`Synthetic warning for ${MASKED_HANDLE}`);
    expectNoPhi(output);
  });
});
