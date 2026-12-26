import { Secret, TOTP } from 'otpauth';
import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  acquirePlatformSettingsLock,
  PLATFORM_SETTINGS_LOCK_TIMEOUT_MS,
  type PlatformSettingsLock,
} from './support/platform-settings-lock';

/**
 * #468 — "two-factor required for everyone" fails closed at sign-in.
 *
 * The real `platform_settings` source is bound here (every other suite steers
 * an in-memory one). This file holds `platform-settings-lock.ts` while it
 * changes the `security` slice, and puts it back after every case.
 *
 * `unreadable` makes the settings read fail in PostgreSQL itself, for this
 * process only: the table's name is replaced by one that does not exist.
 */
let harness: AuthHarness;
let settings: PlatformSettingsLock | undefined;
let securityBefore: Record<string, unknown>;
let unreadable = false;
let settingsReads = 0;

const PREFIX = '/api/v1';
const PASSWORD = 'Medora123!';
const originalQuery = pg.Client.prototype.query;

const textOf = (arg: unknown): string => {
  if (typeof arg === 'string') return arg;
  return arg !== null && typeof arg === 'object' && 'text' in arg ? String(arg.text) : '';
};

const signIn = (email: string, password = PASSWORD) =>
  request(harness.server).post(`${PREFIX}/auth/login`).send({ email, password, rememberMe: false });

async function seedAccount(local: string, data: Record<string, unknown> = {}): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(`${PREFIX}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  if (Object.keys(data).length > 0) await harness.prisma.user.update({ where: { email }, data });
  return email;
}

const storeSecurity = (value: object) =>
  harness.prisma.platformSetting.update({ where: { key: 'security' }, data: { value } });

const requirement = (value: unknown) => storeSecurity({ ...securityBefore, twoFactorRequired: value });

const sessionsOf = (email: string) => harness.prisma.session.count({ where: { user: { email } } });

const failedAttempts = async (email: string) =>
  (await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } })).failedAttempts;

const failureCodes = async (email: string) =>
  (
    await harness.prisma.loginEvent.findMany({
      where: { attemptedEmail: email },
      orderBy: { occurredAt: 'asc' },
    })
  ).map((event) => event.failureCode);

/** 503, nothing about two-factor, no session, no cookie, recorded, not counted. */
async function expectRefusedAsUnavailable(email: string): Promise<void> {
  const response = await signIn(email);
  expect([response.status, errorBody(response).code]).toEqual([503, 'service_unavailable']);
  expect(errorBody(response).message).toBe('The service is temporarily unavailable. Please try again.');
  expect(JSON.stringify(response.body)).not.toMatch(/factor|platform_settings|no_such_table/i);
  expect(response.headers['set-cookie']).toBeUndefined();
  expect(await sessionsOf(email)).toBe(0);
  expect((await failureCodes(email)).at(-1)).toBe('policy_unavailable');
  expect(await failedAttempts(email)).toBe(0);
}

beforeAll(async () => {
  settings = await acquirePlatformSettingsLock();
}, PLATFORM_SETTINGS_LOCK_TIMEOUT_MS + 10_000);

beforeAll(async () => {
  pg.Client.prototype.query = function watched(this: pg.Client, ...args: unknown[]) {
    const [first, ...rest] = args;
    const text = textOf(first);
    if (!text.includes('platform_settings')) {
      return (originalQuery as (...params: unknown[]) => unknown).apply(this, args);
    }
    settingsReads += 1;
    if (!unreadable) return (originalQuery as (...params: unknown[]) => unknown).apply(this, args);
    const broken = text.replaceAll('platform_settings', 'no_such_table');
    const query = typeof first === 'string' ? broken : { ...(first as object), text: broken };
    return (originalQuery as (...params: unknown[]) => unknown).call(this, query, ...rest);
  } as typeof originalQuery;

  harness = await createAuthHarness('two-factor-policy', { realPolicySource: true });
  const row = await harness.prisma.platformSetting.findUniqueOrThrow({ where: { key: 'security' } });
  securityBefore = row.value as Record<string, unknown>;
}, 120_000);

beforeEach(async () => {
  await harness.reset();
});

afterEach(async () => {
  unreadable = false;
  await storeSecurity(securityBefore);
});

afterAll(async () => {
  pg.Client.prototype.query = originalQuery;
  if (harness !== undefined) {
    await harness.reset();
    await harness.close();
  }
  await settings?.release();
});

describe('whether two-factor is required cannot be determined', () => {
  it.each([true, false])(
    'settings unreadable, requirement stored as %s: an account without a second factor is refused',
    async (stored) => {
      const email = await seedAccount('amelia');
      await requirement(stored);
      unreadable = true;
      await expectRefusedAsUnavailable(email);

      unreadable = false;
      expect((await signIn(email)).status).toBe(stored ? 403 : 200);
    },
  );

  it.each([['a string', 'true'], ['a number', 1], ['null', null]])(
    'the stored requirement is %s: refused the same way',
    async (_name, value) => {
      const email = await seedAccount('amelia');
      await requirement(value);
      await expectRefusedAsUnavailable(email);
    },
  );

  it('repeating it more often than the attempt limit never locks the account', async () => {
    const email = await seedAccount('amelia');
    unreadable = true;
    for (let attempt = 0; attempt < 7; attempt += 1) expect((await signIn(email)).status).toBe(503);
    unreadable = false;
    expect((await signIn(email)).status).toBe(200);
  });
});

describe('nobody with a second factor is locked out', () => {
  const adminRole = () => harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });

  it.each(['settings unreadable', 'stored value malformed'])('%s: an enrolled user and an enrolled administrator get their code step', async (fault) => {
    const user = await seedAccount('julian', { twoFactorEnabled: true });
    const admin = await seedAccount('root', { twoFactorEnabled: true, roleId: (await adminRole()).id });
    if (fault === 'settings unreadable') unreadable = true;
    else await requirement('true');

    for (const email of [user, admin]) {
      const response = await signIn(email);
      expect(response.status).toBe(200);
      expect(dataOf<{ requiresOtp: boolean }>(response).requiresOtp).toBe(true);
      // The password alone still opens nothing.
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(await sessionsOf(email)).toBe(0);
    }
  });

  it.each(['doctor', 'admin'])('settings unreadable: an enrolled %s completes the sign-in, by code and by recovery code', async (code) => {
    const email = await seedAccount('julian');
    const { accessToken } = dataOf<{ accessToken: string }>(await signIn(email).expect(200));
    const bearer = { Authorization: `Bearer ${accessToken}` };
    const setup = await request(harness.server).post(`${PREFIX}/me/2fa/setup`).set(bearer).send({ password: PASSWORD });
    const enrolment = dataOf<{ secret: string; recoveryCodes: string[] }>(setup);
    const secret = Secret.fromBase32(enrolment.secret);
    const currentCode = () => new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret }).generate();
    await request(harness.server).post(`${PREFIX}/me/2fa/enable`).set(bearer).send({ code: currentCode() });
    if (code === 'admin') {
      await harness.prisma.user.update({ where: { email }, data: { roleId: (await adminRole()).id } });
    }
    await harness.prisma.session.deleteMany({ where: { user: { email } } });

    unreadable = true;
    const challenge = async () => dataOf<{ otpToken: string }>(await signIn(email).expect(200)).otpToken;
    const byCode = await request(harness.server)
      .post(`${PREFIX}/auth/otp/verify`)
      .send({ otpToken: await challenge(), code: currentCode() });
    const byRecovery = await request(harness.server)
      .post(`${PREFIX}/auth/otp/recovery`)
      .send({ otpToken: await challenge(), recoveryCode: enrolment.recoveryCodes[0] });
    for (const response of [byCode, byRecovery]) {
      expect(response.status).toBe(200);
      expect(dataOf<{ accessToken: string }>(response).accessToken).not.toBe('');
    }
    expect(await sessionsOf(email)).toBe(2);
  });

  it('settings unreadable: an administrator without one is refused as before', async () => {
    const admin = await seedAccount('root', { roleId: (await adminRole()).id });
    unreadable = true;
    const response = await signIn(admin);
    expect([response.status, errorBody(response).code]).toEqual([403, 'two_factor_required']);
  });
});

describe('everything else about sign-in is unchanged', () => {
  it('settings unreadable: a wrong password and an unknown address get the same 401, and the first is counted', async () => {
    const email = await seedAccount('amelia');
    unreadable = true;
    const wrong = await signIn(email, 'Wrong123!');
    const unknown = await signIn(testEmail('nobody'), 'Wrong123!');
    for (const response of [wrong, unknown]) {
      expect([response.status, errorBody(response).code]).toEqual([401, 'invalid_credentials']);
    }
    expect(errorBody(wrong).message).toBe(errorBody(unknown).message);
    expect(await failedAttempts(email)).toBe(1);
  });

  it('settings unreadable: a session that is already open can still be refreshed', async () => {
    const email = await seedAccount('amelia');
    const cookies = (await signIn(email).expect(200)).headers['set-cookie'] as unknown as string[];
    unreadable = true;
    await request(harness.server)
      .post(`${PREFIX}/auth/refresh`)
      .set('Cookie', cookies.map((cookie) => cookie.split(';')[0] ?? ''))
      .expect(200);
  });

  it('readable: on refuses, off admits, and a value never stored means the environment default', async () => {
    const email = await seedAccount('amelia');
    await requirement(true);
    const refused = await signIn(email);
    expect([refused.status, errorBody(refused).code]).toEqual([403, 'two_factor_required']);
    await requirement(false);
    await signIn(email).expect(200);
    const rest = { ...securityBefore };
    delete rest['twoFactorRequired'];
    await storeSecurity(rest);
    await signIn(email).expect(200);
    expect(settingsReads).toBeGreaterThan(0);
  });
});
