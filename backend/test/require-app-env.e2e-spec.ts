/**
 * #398 — the API and every operator command refuse to start when
 * NODE_ENV=production (all the Docker image sets) and APP_ENV is missing.
 *
 * Real processes: the check must run before anything connects or boots. They
 * start in an empty directory, so a developer's own `.env` cannot supply
 * APP_ENV, and every other variable is missing too, so none gets past validation.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const BACKEND = resolve(__dirname, '..');
const TSX = resolve(BACKEND, 'node_modules/tsx/dist/cli.mjs');
const TIMEOUT = 60_000;
const JWT = 'too-short-secret-7731';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'medora-app-env-'));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function start(entry: string, args: readonly string[], vars: Record<string, string>) {
  const env: NodeJS.ProcessEnv = { JWT_SECRET: JWT, ...vars };
  for (const name of ['PATH', 'HOME', 'TEMP', 'TMP']) env[name] = process.env[name];
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [TSX, '--tsconfig', join(BACKEND, 'tsconfig.json'), join(BACKEND, entry), ...args],
    { cwd: dir, env, encoding: 'utf8', timeout: TIMEOUT - 5_000 },
  );
  return { status, output: `${stdout}\n${stderr}` };
}

const REFUSAL = 'is required when NODE_ENV=production';

describe('starting with NODE_ENV=production (#398)', () => {
  it.each([
    ['the API', 'src/main.ts', []],
    ['admin:bootstrap', 'src/cli/bootstrap-admin.ts', ['--email', 'admin@medora.test', '--confirm']],
    ['crypto:reencrypt', 'src/cli/reencrypt-envelopes.ts', ['--dry-run']],
    ['insurance:encrypt', 'src/cli/encrypt-insurance.ts', []],
    ['audit:retention', 'src/cli/audit-retention.ts', ['--dry-run']],
    ['retention:dry-run', 'src/cli/retention-dry-run.ts', []],
  ])('%s refuses a missing APP_ENV, naming it and no value', (_name, entry, args) => {
    const { status, output } = start(entry, args, { NODE_ENV: 'production' });
    expect(status, output).toBe(1);
    expect(output).toContain('APP_ENV');
    expect(output).toContain(REFUSAL);
    expect(output).not.toContain(JWT);
  }, TIMEOUT);

  it.each([
    ['an explicit APP_ENV', { NODE_ENV: 'production', APP_ENV: 'test' }],
    ['no NODE_ENV', {}],
  ])('the API does not ask for APP_ENV with %s', (_name, vars) => {
    const { status, output } = start('src/main.ts', [], vars);
    // The rest of the environment is still missing, which is what stops it.
    expect(status, output).toBe(1);
    expect(output).toContain('DATABASE_URL');
    expect(output).not.toContain('APP_ENV');
  }, TIMEOUT);
});
