/**
 * `deploy/staging/staging.sh check`: which settings reach the API's environment
 * file. The script writes that file again on every run, so a setting it does not
 * pass on cannot be set at all.
 *
 * Runs the real script against a temporary folder. It starts no container.
 * `chown` is replaced, because only root may use it.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const STAGING = resolve(__dirname, '../../deploy/staging');
const EXAMPLE = readFileSync(join(STAGING, 'site.env.example'), 'utf8');
const OPTIONAL = ['PATIENT_APP_MINIMUM_VERSION', 'SECURITY_STAFF_TWO_FACTOR_START'];

let folder: string;

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'medora-staging-'));
  mkdirSync(join(folder, 'bin'));
  mkdirSync(join(folder, 'etc'));
  writeFileSync(join(folder, 'bin/chown'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(folder, 'bin/chown'), 0o755);
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** Fills in the example file, runs the script, and returns the API's settings. */
function check(values: Record<string, string>): { settings: Map<string, string>; output: string } {
  const required = {
    STAGING_DOMAIN: 'staging.test.invalid',
    ACME_EMAIL: 'ops@test.invalid',
    SMTP_HOST: 'mail.test.invalid',
    SMTP_USER: 'user',
    SMTP_PASSWORD: 'mail-password',
  };
  let site = EXAMPLE;
  for (const [key, value] of Object.entries({ ...required, ...values })) {
    expect(site, key).toMatch(new RegExp(`^${key}=`, 'm'));
    site = site.replace(new RegExp(`^${key}=.*$`, 'm'), () => `${key}=${value}`);
  }
  writeFileSync(join(folder, 'etc/site.env'), site);
  const output = execFileSync('bash', [join(STAGING, 'staging.sh'), 'check'], {
    encoding: 'utf8',
    env: {
      PATH: `${join(folder, 'bin')}:${process.env['PATH'] ?? ''}`,
      MEDORA_ETC: join(folder, 'etc'),
      MEDORA_BACKUPS: join(folder, 'backups'),
    },
  });
  const lines = readFileSync(join(folder, 'etc/api.env'), 'utf8').split('\n').filter((line) => line !== '');
  return { settings: new Map(lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])), output };
}

describe('staging.sh check', { timeout: 60_000 }, () => {
  it('leaves the optional settings out while they are empty', () => {
    const { settings } = check({});
    for (const key of OPTIONAL) expect(settings.has(key), key).toBe(false);
    expect(settings.get('SMTP_HOST')).toBe('mail.test.invalid');
    expect(settings.get('APP_ENV')).toBe('staging');
  });

  it('passes them on once they are set, and drops them again when they are emptied', () => {
    const values = { PATIENT_APP_MINIMUM_VERSION: '1.4.0', SECURITY_STAFF_TWO_FACTOR_START: '2030-01-31T00:00:00+02:00' };
    const { settings } = check(values);
    for (const [key, value] of Object.entries(values)) expect(settings.get(key), key).toBe(value);
    expect(check({}).settings.has('SECURITY_STAFF_TWO_FACTOR_START')).toBe(false);
  });

  it('keeps the generated secrets on a second run, and prints none of them', () => {
    const first = check({}).settings;
    const { settings, output } = check({});
    for (const key of ['JWT_SECRET', 'DATA_ENCRYPTION_KEY', 'DATABASE_CONTEXT_KEY', 'METRICS_TOKEN']) {
      expect(settings.get(key)?.length, key).toBeGreaterThan(30);
      expect(settings.get(key) === first.get(key), key).toBe(true);
      expect(output.includes(settings.get(key) ?? ''), key).toBe(false);
    }
  });
});
