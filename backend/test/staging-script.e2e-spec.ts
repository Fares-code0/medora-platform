/**
 * `deploy/staging/staging.sh`, against a temporary folder and without a server.
 *
 * `check`: which settings reach the API's environment file. The script writes
 * that file again on every run, so a setting it does not pass on cannot be set
 * at all. `backup` and `health`: the encrypted file, its checksum, how many are
 * kept, and the alert when the newest is too old.
 *
 * `chown` is replaced, because only root may use it, and so is `docker`: it
 * answers as the containers would. No container is started.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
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
  // Every call is written to `calls`. pg_dump gives the text DUMP, or fails while the file `nodump` exists;
  // the SQL check fails while the file `sick` exists; the dump to restore is read; everything else succeeds.
  writeFileSync(
    join(folder, 'bin/docker'),
    `#!/bin/sh\necho "$*" >> '${join(folder, 'calls')}'\ncase "$*" in\n  *pg_dump*) if [ -e '${join(folder, 'nodump')}' ]; then exit 1; fi; printf DUMP ;;\n  *'cat > /tmp/check.dump'*) cat > /dev/null ;;\n  *health-check.sql*) if [ -e '${join(folder, 'sick')}' ]; then echo 'ALERT lock_wait'; exit 3; fi ;;\nesac\n`,
  );
  chmodSync(join(folder, 'bin/docker'), 0o755);
});

afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

function staging(command: string): { code: number; output: string } {
  const run = spawnSync('bash', [join(STAGING, 'staging.sh'), command], {
    encoding: 'utf8',
    env: {
      PATH: `${join(folder, 'bin')}:${process.env['PATH'] ?? ''}`,
      MEDORA_ETC: join(folder, 'etc'),
      MEDORA_BACKUPS: join(folder, 'backups'),
    },
  });
  return { code: run.status ?? -1, output: `${run.stdout}\n${run.stderr}` };
}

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
  const { code, output } = staging('check');
  expect(code, output).toBe(0);
  const lines = readFileSync(join(folder, 'etc/api.env'), 'utf8')
    .split('\n')
    .filter((line) => line !== '');
  return {
    settings: new Map(
      lines.map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    ),
    output,
  };
}

describe('staging.sh check', { timeout: 60_000 }, () => {
  it('leaves the optional settings out while they are empty', () => {
    const { settings } = check({});
    for (const key of OPTIONAL) expect(settings.has(key), key).toBe(false);
    expect(settings.get('SMTP_HOST')).toBe('mail.test.invalid');
    expect(settings.get('APP_ENV')).toBe('staging');
  });

  it('passes them on once they are set, and drops them again when they are emptied', () => {
    const values = {
      PATIENT_APP_MINIMUM_VERSION: '1.4.0',
      SECURITY_STAFF_TWO_FACTOR_START: '2030-01-31T00:00:00+02:00',
    };
    const { settings } = check(values);
    for (const [key, value] of Object.entries(values)) expect(settings.get(key), key).toBe(value);
    expect(check({}).settings.has('SECURITY_STAFF_TWO_FACTOR_START')).toBe(false);
  });

  it('keeps the generated secrets on a second run, and prints none of them', () => {
    const first = check({}).settings;
    const { settings, output } = check({});
    for (const key of [
      'JWT_SECRET',
      'DATA_ENCRYPTION_KEY',
      'DATABASE_CONTEXT_KEY',
      'METRICS_TOKEN',
    ]) {
      expect(settings.get(key)?.length, key).toBeGreaterThan(30);
      expect(settings.get(key) === first.get(key), key).toBe(true);
      expect(output.includes(settings.get(key) ?? ''), key).toBe(false);
    }
  });
});

describe('staging.sh up and the clinical approval (ADR-065)', { timeout: 60_000 }, () => {
  const calls = (): string => readFileSync(join(folder, 'calls'), { encoding: 'utf8', flag: 'a+' });

  it('stops before it builds or changes anything while there is no reference', () => {
    check({});
    rmSync(join(folder, 'calls'), { force: true });
    const { code, output } = staging('up');
    expect(code).not.toBe(0);
    expect(output).toContain('CRITICAL_ROUTING_CLINICAL_APPROVAL is empty');
    expect(calls()).toBe('');
  });

  it('hands the reference to the API, whose own check comes before the database', () => {
    const { settings } = check({ CRITICAL_ROUTING_CLINICAL_APPROVAL: 'CLIN-2026-0417' });
    expect(settings.get('CRITICAL_ROUTING_CLINICAL_APPROVAL')).toBe('CLIN-2026-0417');
    const script = readFileSync(join(STAGING, 'staging.sh'), 'utf8');
    const up = script.slice(script.indexOf('\nup() {'), script.indexOf('\nrollback() {'));
    expect(up.indexOf('settings')).toBeGreaterThan(up.indexOf('build'));
    expect(up.indexOf('\n  database')).toBeGreaterThan(up.indexOf('settings'));
    check({});
  });
});

describe('staging.sh backup and health', { timeout: 60_000 }, () => {
  const backups = (): string[] => readdirSync(join(folder, 'backups')).sort();
  const file = (name: string): string => join(folder, 'backups', name);

  beforeAll(() => {
    check({});
  });

  it('health alerts while there is no backup at all', () => {
    const { code, output } = staging('health');
    expect(output).toContain('ALERT backup: there is none');
    expect(code).toBe(1);
  });

  it('writes an encrypted file whose checksum matches, and keeps the newest seven', () => {
    for (let day = 1; day <= 8; day += 1)
      for (const end of ['', '.sha256'])
        writeFileSync(file(`medora-2020010${String(day)}T000000Z.dump.enc${end}`), 'old');
    const { code, output } = staging('backup');
    expect(code, output).toBe(0);
    const kept = backups().filter((name) => name.endsWith('.enc'));
    expect(kept).toHaveLength(7);
    expect(backups().filter((name) => name.endsWith('.sha256'))).toEqual(
      kept.map((name) => `${name}.sha256`),
    );
    const newest = kept.at(-1)!;
    expect(newest).not.toContain('medora-2020');

    expect(readFileSync(file(newest)).includes('DUMP')).toBe(false);
    execFileSync('sha256sum', ['-c', `${newest}.sha256`], { cwd: join(folder, 'backups') });
    const plain = execFileSync('openssl', [
      'enc',
      '-d',
      '-aes-256-cbc',
      '-pbkdf2',
      '-pass',
      `file:${join(folder, 'etc/secrets/backup-key')}`,
      '-in',
      file(newest),
    ]);
    expect(plain.toString()).toBe('DUMP');
  });

  it('health is quiet with a fresh backup, and alerts on an old one or a failed database check', () => {
    const fresh = staging('health');
    expect(fresh.output).toContain('OK    backup: medora-');
    expect(fresh.code, fresh.output).toBe(0);

    writeFileSync(join(folder, 'sick'), '');
    const sick = staging('health');
    rmSync(join(folder, 'sick'));
    expect(sick.output).toContain('ALERT lock_wait');
    expect(sick.code).toBe(1);

    const newest = backups()
      .filter((name) => name.endsWith('.enc'))
      .at(-1)!;
    const old = new Date(Date.now() - 27 * 3_600_000);
    utimesSync(file(newest), old, old);
    const late = staging('health');
    expect(late.output).toContain('ALERT backup: the newest is over 26 hours old');
    expect(late.code).toBe(1);
  });

  /** Runs the restore check, and returns what it asked of the API's container, in order. */
  function restoreCheck(): { code: number; output: string; api: string[] } {
    rmSync(file('../calls'), { force: true });
    const run = staging('restore-check');
    const calls = readFileSync(file('../calls'), { encoding: 'utf8', flag: 'a+' }).split('\n');
    const api = calls
      .map((call) => / (stop|up|start) .*\bapi\b/.exec(call)?.[1])
      .filter((verb) => verb !== undefined);
    return { ...run, api };
  }

  it('restore-check stops the API only after the newest stored backup matches its checksum', () => {
    expect(staging('backup').code).toBe(0);
    const good = restoreCheck();
    expect(good.code, good.output).toBe(0);
    expect(good.api).toEqual(['stop', 'up']);

    const newest = backups()
      .filter((name) => name.endsWith('.enc'))
      .at(-1)!;
    const intact = readFileSync(file(newest));
    writeFileSync(file(newest), 'cut short');
    const bad = restoreCheck();
    expect(bad.output).toContain(`${newest}: FAILED`);
    expect(bad.output).toContain('The API was not stopped');
    expect(bad.code).toBe(1);
    expect(bad.api).toEqual([]);
    writeFileSync(file(newest), intact);
  });

  it('restore-check starts the API again when a step after the stop fails', () => {
    writeFileSync(join(folder, 'nodump'), '');
    const { code, output, api } = restoreCheck();
    rmSync(join(folder, 'nodump'));
    expect(code, output).not.toBe(0);
    expect(api).toEqual(['stop', 'up']);
    // Nor does it leave a readable copy of the data in the container.
    const calls = readFileSync(file('../calls'), 'utf8');
    expect(calls).toContain('rm -rf /tmp/check.dump');
    expect(calls).toContain('DROP DATABASE IF EXISTS medora_restore_check WITH (FORCE)');
  });
});
