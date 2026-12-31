import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  assertStagingSeedTarget,
  parseStagingSeedArgs,
  parseTesterEmails,
} from '../../../prisma/seed/staging-guard';

/** The guards of `db:seed:staging` that need no database (#494). */
const URL_ = 'postgresql://owner:s3cret-pw@db.staging.test:6000/medora_staging';
const CONFIRM = 'db.staging.test:6000/medora_staging';

let dir: string;
let staging: NodeJS.ProcessEnv;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'medora-staging-guard-'));
  const ca = join(dir, 'ca.pem');
  writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n');
  staging = {
    APP_ENV: 'staging',
    DATABASE_URL: URL_,
    DATABASE_SSL_MODE: 'verify-full',
    DATABASE_SSL_CA_FILE: ca,
  };
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.unstubAllEnvs());

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    const message = (error as Error).message;
    expect(message).not.toContain('s3cret-pw');
    return message;
  }
  throw new Error('expected a refusal');
}

describe('assertStagingSeedTarget', () => {
  it('accepts staging over verified TLS with the exact target, also in the production image', () => {
    for (const nodeEnv of [undefined, 'production']) {
      const result = assertStagingSeedTarget({ ...staging, NODE_ENV: nodeEnv }, CONFIRM);
      expect(result.database).toBe('medora_staging');
      expect(result.connection.ssl).toMatchObject({ rejectUnauthorized: true });
    }
  });

  it.each([undefined, '', 'production', 'development', 'test', 'Staging', 'staging ', 'prod'])(
    'refuses APP_ENV=%s, whatever NODE_ENV says',
    (appEnv) => {
      for (const nodeEnv of [undefined, 'production', 'staging']) {
        const env = { ...staging, APP_ENV: appEnv, NODE_ENV: nodeEnv };
        expect(refusal(() => assertStagingSeedTarget(env, CONFIRM))).toContain(
          'APP_ENV must be exactly "staging"',
        );
      }
    },
  );

  it('refuses without DATABASE_URL, verified TLS, or a TLS Redis', () => {
    expect(
      refusal(() => assertStagingSeedTarget({ ...staging, DATABASE_URL: undefined }, CONFIRM)),
    ).toContain('not set');
    expect(
      refusal(() => assertStagingSeedTarget({ ...staging, DATABASE_SSL_MODE: 'disable' }, CONFIRM)),
    ).toContain('must be verify-full in staging');
    expect(
      refusal(() =>
        assertStagingSeedTarget({ ...staging, DATABASE_URL: `${URL_}?sslmode=no-verify` }, CONFIRM),
      ),
    ).toContain('must not carry TLS parameters');
    expect(
      refusal(() =>
        assertStagingSeedTarget({ ...staging, REDIS_URL: 'redis://cache:6379' }, CONFIRM),
      ),
    ).toContain('rediss://');
  });

  it('refuses a missing or different confirmation', () => {
    expect(refusal(() => assertStagingSeedTarget(staging, undefined))).toContain(
      '--confirm-database',
    );
    for (const other of [
      '',
      'medora_staging',
      'db.staging.test/medora_staging',
      'db.staging.test:5432/medora_staging',
      'other:6000/medora_staging',
      `${CONFIRM}2`,
    ]) {
      expect(
        refusal(() => assertStagingSeedTarget(staging, other)),
        other,
      ).toContain('is not the database');
    }
  });

  it('compares with where the driver connects, not with the text of the URL', () => {
    const redirected = { ...staging, DATABASE_URL: `${URL_}?host=prod.internal.test&port=7000` };
    expect(refusal(() => assertStagingSeedTarget(redirected, CONFIRM))).toContain(
      'is not the database',
    );
    expect(
      assertStagingSeedTarget(redirected, 'prod.internal.test:7000/medora_staging').database,
    ).toBe('medora_staging');

    vi.stubEnv('PGPORT', '7001');
    const portless = { ...staging, DATABASE_URL: URL_.replace(':6000', '') };
    expect(
      refusal(() => assertStagingSeedTarget(portless, 'db.staging.test:5432/medora_staging')),
    ).toContain('is not the database');
  });
});

describe('arguments and testers file', () => {
  it('reads the options and never echoes an unknown argument', () => {
    expect(
      parseStagingSeedArgs([
        '--confirm-database',
        CONFIRM,
        '--testers-file',
        'x',
        '--accept-tester-rows',
      ]),
    ).toEqual({
      confirmDatabase: CONFIRM,
      testersFile: 'x',
      acceptTesterRows: true,
      removeTester: undefined,
    });
    expect(refusal(() => parseStagingSeedArgs(['ana@clinic.test']))).not.toContain('ana@');
    expect(
      refusal(() => parseStagingSeedArgs(['--confirm-database', '--accept-tester-rows'])),
    ).toContain('needs a value');
    expect(
      refusal(() => parseStagingSeedArgs(['--remove-tester', 'a', '--testers-file', 'b'])),
    ).toContain('together');
  });

  it('names the line of a bad address, never the address', () => {
    expect(parseTesterEmails('# team\n\n ana@clinic.test # Ana\r\nben@clinic.test')).toEqual([
      { line: 3, email: 'ana@clinic.test' },
      { line: 4, email: 'ben@clinic.test' },
    ]);
    const bad = refusal(() => parseTesterEmails('ana@clinic.test\nben-at-clinic'));
    expect(bad).toContain('line 2');
    expect(bad).not.toContain('ben');
    expect(refusal(() => parseTesterEmails('ana@clinic.test\nANA@clinic.test'))).toContain(
      'listed twice',
    );
    expect(refusal(() => parseTesterEmails('# nobody'))).toContain('no address');
  });
});
