import { randomUUID } from 'node:crypto';

import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService, PolicyService } from '../src/config';
import { AuthMailService } from '../src/modules/auth/services/auth-mail.service';
import { CredentialLockoutService } from '../src/modules/auth/services/credential-lockout.service';
import { SessionService } from '../src/modules/auth/services/session.service';
import { StaffTwoFactorPolicy } from '../src/modules/auth/services/staff-two-factor.policy';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  markVerified,
  patientRegistrationBody,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createGate, waitUntil } from './support/barrier';
import { as, PASSWORD, seedAdminToken } from './support/hospital-admin-fixture';
import { nextCode } from './support/totp';

/**
 * OD-004 / #404: two-factor is mandatory for every non-patient role, 14 days
 * after the start date or the account's activation, whichever is later.
 *
 * `NOW` is the deadline of an old account under the default `start`. Only
 * `Date` is faked, and only by a second or so around the real time, so the
 * database clock (session expiry) and the application agree.
 */
let harness: AuthHarness;
let config: ConfigService;
let NOW: number;

const V1 = '/api/v1';
const DAY = 24 * 60 * 60 * 1_000;
const NEW_PASSWORD = 'Medora456!';
const ROLES = ['doctor', 'reception', 'laboratory', 'pharmacy', 'nurse'];

const startAt = (start: number | null) =>
  Object.defineProperty(config, 'staffTwoFactorStart', {
    configurable: true,
    get: () => (start === null ? null : new Date(start)),
  });
/** The start date under which an old account's deadline is `NOW`. */
const deadlineIsNow = () => startAt(NOW - 14 * DAY);
const clock = (at: number) => vi.setSystemTime(at);

const post = (path: string, body: object, headers: Record<string, string> = {}) =>
  request(harness.server).post(`${V1}${path}`).set(headers).send(body);
const signIn = (email: string, password = PASSWORD) =>
  post('/auth/login', { email, password, rememberMe: false });
const refresh = (cookie: string) => post('/auth/refresh', {}, { Cookie: cookie });
const setup = (email: string, password = PASSWORD) => post('/auth/2fa/setup', { email, password });
const codeFor = (secret: string) =>
  new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate();
/** Six digits that are not the current code, nor one either side of it. */
const wrongCodeFor = (secret: string) => {
  const totp = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) });
  const near = [-60, -30, 0, 30, 60].map((s) => totp.generate({ timestamp: Date.now() + s * 1_000 }));
  return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !near.includes(c)) ?? '';
};
const cookieOf = (response: { headers: Record<string, unknown> }) =>
  (response.headers['set-cookie'] as string[])[0]?.split(';')[0] ?? '';
const answer = (response: { status: number; body: unknown }) => [response.status, errorBody(response).code];

interface Enrolment {
  secret: string;
  otpauthUrl: string;
  recoveryCodes: string[];
  enrolmentToken: string;
}
interface Status {
  enabled: boolean;
  recoveryCodesRemaining: number;
  enrolment?: { deadline: string; daysRemaining: number };
}

async function account(local: string, role = 'doctor', createdAt = NOW - 400 * DAY, verifiedAt = createdAt): Promise<string> {
  const email = testEmail(local);
  const body = role === 'patient' ? patientRegistrationBody({ email }) : registrationBody({ email });
  await post('/auth/register', body).expect(201);
  await markVerified(harness.prisma, email);
  const { id: roleId } = await harness.prisma.role.findUniqueOrThrow({ where: { code: role } });
  await harness.prisma.user.update({ where: { email }, data: { roleId, createdAt: new Date(createdAt), emailVerifiedAt: new Date(verifiedAt) } });
  return email;
}

const userOf = (email: string) => harness.prisma.user.findUniqueOrThrow({ where: { email } });
const liveSessions = (email: string) =>
  harness.prisma.session.count({ where: { user: { email }, revokedAt: null } });
const refusals = (email: string, failureCode = 'two_factor_required') =>
  harness.prisma.loginEvent.count({ where: { attemptedEmail: email, result: 'FAILED', failureCode } });
const statusOf = async (token: string) =>
  dataOf<Status>(await request(harness.server).get(`${V1}/me/2fa`).set(as(token)).expect(200));

async function expectRefused(email: string): Promise<void> {
  const before = await refusals(email);
  const response = await signIn(email);
  expect(answer(response)).toEqual([403, 'two_factor_required']);
  expect(response.headers['set-cookie']).toBeUndefined();
  expect(await refusals(email)).toBe(before + 1);
}

beforeAll(async () => {
  harness = await createAuthHarness('staff-two-factor');
  config = harness.app.get(ConfigService);
}, 120_000);

beforeEach(async () => {
  await harness.reset();
  NOW = Date.now();
  vi.useFakeTimers({ toFake: ['Date'] });
  clock(NOW);
  startAt(null);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

afterAll(async () => {
  await harness.reset();
  await harness.close();
});

describe('the 14-day boundary', () => {
  it.each(ROLES)('%s, existing before the start: signs in and refreshes a second before, neither from then on', async (role) => {
    const email = await account('amelia', role);
    deadlineIsNow();

    clock(NOW - 1_000);
    const session = await signIn(email).expect(200);
    const refreshed = await refresh(cookieOf(session)).expect(200);

    clock(NOW + 1_000);
    await expectRefused(email);
    const refused = await refresh(cookieOf(refreshed));
    expect(answer(refused)).toEqual([403, 'two_factor_required']);
    expect(refused.headers['set-cookie']).toBeUndefined();
    expect(await liveSessions(email)).toBe(0);
    // Ended, not paused: the same cookie is an ordinary dead session now.
    expect((await refresh(cookieOf(refreshed))).status).toBe(401);
  });

  it('a custom role is staff', async () => {
    const hospitalId = await fixtureHospital(harness.prisma);
    const code = `c${randomUUID().slice(0, 8)}`;
    const role = await harness.prisma.role.create({ data: { code, label: 'Custom', isSystem: false, hospitalId } });
    try {
      const email = await account('ward', code);
      deadlineIsNow();
      clock(NOW - 1_000);
      await signIn(email).expect(200);
      clock(NOW + 1_000);
      await expectRefused(email);
    } finally {
      await harness.reset();
      await harness.prisma.role.delete({ where: { id: role.id } });
    }
  });

  it('activated after the start: measured from the verification of the address, not from creation', async () => {
    // Verified on day 15, so already "overdue" if counted from creation.
    const email = await account('newcomer', 'doctor', NOW - 29 * DAY, NOW - 14 * DAY);
    startAt(NOW - 60 * DAY);
    clock(NOW - 1_000);
    await signIn(email).expect(200);
    clock(NOW + 1_000);
    await expectRefused(email);
  });

  it('the refused refresh is audited against the session', async () => {
    const email = await account('amelia');
    const cookie = cookieOf(await signIn(email).expect(200));
    const session = await harness.prisma.session.findFirstOrThrow({ where: { user: { email } } });
    startAt(NOW - 30 * DAY);
    await refresh(cookie).expect(403);
    const row = await harness.prisma.auditEvent.findFirstOrThrow({ where: { target: `session:${session.id}`, eventType: 'auth.refresh_refused_two_factor' } });
    expect(row.actorId).toBeNull();
    expect(row.payload).toMatchObject({ userId: (await userOf(email)).id });
  });

  it('two refreshes at once end the session once, and one of them reports it', async () => {
    const email = await account('amelia');
    const cookie = cookieOf(await signIn(email).expect(200));
    const session = await harness.prisma.session.findFirstOrThrow({ where: { user: { email } } });
    startAt(NOW - 30 * DAY);
    const sessions = harness.app.get(SessionService);
    const revoke = sessions.revoke.bind(sessions);
    const gate = createGate();
    vi.spyOn(sessions, 'revoke').mockImplementation(async (id) => {
      await gate.arrive();
      return revoke(id);
    });
    const both = Promise.all([refresh(cookie), refresh(cookie)]);
    await waitUntil(() => (gate.arrivals() === 2 ? true : undefined), 'both refreshes');
    gate.open();
    expect((await both).map(answer)).toEqual([[403, 'two_factor_required'], [403, 'two_factor_required']]);
    const rows = await harness.prisma.auditEvent.findMany({ where: { target: `session:${session.id}` } });
    expect(rows.filter((row) => row.eventType === 'auth.refresh_refused_two_factor')).toHaveLength(1);
  });
});

describe('who it does not reach', () => {
  it('a patient signs in, refreshes and sees no countdown', async () => {
    const email = await account('sara', 'patient');
    startAt(NOW - 100 * DAY);
    const session = await signIn(email).expect(200);
    await refresh(cookieOf(session)).expect(200);
    expect(await statusOf(dataOf<{ accessToken: string }>(session).accessToken)).toEqual({ enabled: false, recoveryCodesRemaining: 0 });
    expect(answer(await setup(email))).toEqual([409, 'conflict']);
  });

  it('unset: staff sign in, refresh, may disable, and the enrolment routes do not exist', async () => {
    const email = await account('amelia');
    const session = await signIn(email).expect(200);
    await refresh(cookieOf(session)).expect(200);
    const token = dataOf<{ accessToken: string }>(session).accessToken;
    expect(await statusOf(token)).toEqual({ enabled: false, recoveryCodesRemaining: 0 });
    expect((await setup(email)).status).toBe(404);
    expect((await post('/auth/2fa/enable', { enrolmentToken: 'x', code: '123456' })).status).toBe(404);
    await harness.prisma.user.update({ where: { email }, data: { twoFactorEnabled: true } });
    await post('/me/2fa/disable', { password: PASSWORD }, as(token)).expect(204);
  });

  it('an administrator already signed in without a factor: refresh as before, and no countdown', async () => {
    const email = await account('root');
    const cookie = cookieOf(await signIn(email).expect(200));
    const { id: roleId } = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
    await harness.prisma.user.update({ where: { email }, data: { roleId } });
    // The database ends sessions on a role change; this case is about one that is open.
    await harness.prisma.session.updateMany({ where: { user: { email } }, data: { revokedAt: null } });
    startAt(NOW - 100 * DAY);
    const refreshed = await refresh(cookie).expect(200);
    expect(await statusOf(dataOf<{ accessToken: string }>(refreshed).accessToken)).toEqual({ enabled: false, recoveryCodesRemaining: 0 });
  });

  it('an administrator without a factor keeps the stricter rule: no grace, no self-enrolment', async () => {
    const email = await account('root', 'admin', NOW);
    for (const start of [null, NOW + 5 * DAY, NOW - 100 * DAY]) {
      startAt(start);
      const refused = await signIn(email);
      expect(answer(refused)).toEqual([403, 'two_factor_required']);
      expect(errorBody(refused).message).toMatch(/Contact your administrator/);
    }
    const before = await refusals(email);
    expect(answer(await setup(email))).toEqual([403, 'two_factor_required']);
    expect(await refusals(email)).toBe(before + 1);
    expect((await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } })).totpSecretEnc).toBeNull();
  });
});

describe('the deadline cannot be moved', () => {
  it('not by the user, and not by ordinary administration', async () => {
    const created = NOW - 10 * DAY;
    const email = await account('amelia', 'doctor', created);
    startAt(NOW - 30 * DAY);
    const deadline = new Date(created + 14 * DAY).toISOString();
    const token = dataOf<{ accessToken: string }>(await signIn(email).expect(200)).accessToken;
    expect((await statusOf(token)).enrolment).toEqual({ deadline, daysRemaining: 4 });

    await request(harness.server).patch(`${V1}/me/account`).set(as(token)).send({ phone: '+20 100 999 0000' }).expect(200);
    await post('/me/2fa/setup', { password: PASSWORD }, as(token)).expect(200);
    await post('/me/password', { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, confirmPassword: NEW_PASSWORD }, as(token)).expect(204);

    const admin = await seedAdminToken(harness, 'root', { platform: true });
    const { publicId } = await userOf(email);
    for (const change of [{ role: 'reception' }, { role: 'patient' }, { role: 'doctor' }, { active: false }, { active: true }]) {
      await request(harness.server).patch(`${V1}/admin/users/${publicId}`).set(as(admin.token)).send(change).expect(200);
    }

    const again = dataOf<{ accessToken: string }>(await signIn(email, NEW_PASSWORD).expect(200)).accessToken;
    expect((await statusOf(again)).enrolment).toEqual({ deadline, daysRemaining: 4 });
    expect((await userOf(email)).emailVerifiedAt).toEqual(new Date(created));
  }, 60_000);

  it('a patient account made staff is measured from its activation, never later', async () => {
    const email = await account('sara', 'patient');
    startAt(NOW - 30 * DAY);
    await signIn(email).expect(200);
    const admin = await seedAdminToken(harness, 'root', { platform: true });
    const { publicId } = await userOf(email);
    await request(harness.server).patch(`${V1}/admin/users/${publicId}`).set(as(admin.token)).send({ role: 'reception' }).expect(200);
    await expectRefused(email);
    await setup(email).expect(200);
  });

  it('from the start date on, staff cannot turn the factor off; before it they can', async () => {
    const email = await account('amelia');
    const token = dataOf<{ accessToken: string }>(await signIn(email).expect(200)).accessToken;
    await harness.prisma.user.update({ where: { email }, data: { twoFactorEnabled: true } });
    startAt(NOW);
    expect(answer(await post('/me/2fa/disable', { password: PASSWORD }, as(token)))).toEqual([403, 'forbidden']);
    expect((await userOf(email)).twoFactorEnabled).toBe(true);
    startAt(NOW + DAY);
    await post('/me/2fa/disable', { password: PASSWORD }, as(token)).expect(204);
  });
});

describe('enrolling after the deadline', () => {
  it('password, then a code; no session until the user signs in with both', async () => {
    const email = await account('amelia');
    // A session the password alone opened during the grace period.
    const old = await signIn(email).expect(200);
    startAt(NOW - 30 * DAY);

    const first = await setup(email).expect(200);
    const enrolment = dataOf<Enrolment>(first);
    expect(enrolment.recoveryCodes).toHaveLength(10);
    expect(first.headers['set-cookie']).toBeUndefined();
    expect((await userOf(email)).twoFactorEnabled).toBe(false);
    await expectRefused(email);

    // The token opens nothing else.
    expect((await request(harness.server).get(`${V1}/me/2fa`).set(as(enrolment.enrolmentToken))).status).toBe(401);
    expect((await post('/auth/otp/verify', { otpToken: enrolment.enrolmentToken, code: codeFor(enrolment.secret) })).status).toBe(401);

    const enable = { enrolmentToken: enrolment.enrolmentToken, code: codeFor(enrolment.secret) };
    const wrong = await post('/auth/2fa/enable', { ...enable, code: wrongCodeFor(enrolment.secret) });
    expect(answer(wrong)).toEqual([401, 'otp_invalid']);
    const done = await post('/auth/2fa/enable', enable).expect(204);
    expect(done.headers['set-cookie']).toBeUndefined();
    expect(await liveSessions(email)).toBe(0);
    expect((await refresh(cookieOf(old))).status).toBe(401);
    // Once only.
    expect(answer(await post('/auth/2fa/enable', enable))).toEqual([409, 'conflict']);
    // A double click is not a failed sign-in: no password was given.
    expect(await refusals(email, 'enrolment_not_applicable')).toBe(0);
    expect(answer(await setup(email))).toEqual([409, 'conflict']);

    const challenge = async () => dataOf<{ otpToken: string }>(await signIn(email).expect(200)).otpToken;
    // The code that enrolled the account is used up (#413).
    expect(answer(await post('/auth/otp/verify', { otpToken: await challenge(), code: enable.code }))).toEqual([401, 'otp_invalid']);
    const session = await post('/auth/otp/verify', { otpToken: await challenge(), code: nextCode(enrolment.secret) }).expect(200);
    await refresh(cookieOf(session)).expect(200);
    await post('/auth/otp/recovery', { otpToken: await challenge(), recoveryCode: enrolment.recoveryCodes[0] }).expect(200);

    const user = await userOf(email);
    const actions = (
      await harness.prisma.auditEvent.findMany({ where: { actorId: user.id, target: `user:${user.publicId}` }, orderBy: { occurredAt: 'asc' } })
    ).map((row) => row.eventType);
    expect(actions.filter((action) => action.startsWith('auth.two_factor'))).toEqual(['auth.two_factor_setup', 'auth.two_factor_enable']);
  });

  it('is only for the overdue, and needs what signing in needs', async () => {
    const email = await account('amelia');
    startAt(NOW - 13 * DAY);
    expect(answer(await setup(email))).toEqual([409, 'conflict']);
    // The password was right, so the refusal is in the sign-in history.
    expect(await refusals(email, 'enrolment_not_applicable')).toBe(1);

    startAt(NOW - 30 * DAY);
    const wrong = await setup(email, 'Wrong123!');
    const unknown = await setup(testEmail('nobody'), 'Wrong123!');
    expect(answer(wrong)).toEqual([401, 'invalid_credentials']);
    expect(wrong.body).toEqual(unknown.body);
    await harness.prisma.user.update({ where: { email }, data: { status: 'SUSPENDED' } });
    expect(answer(await setup(email))).toEqual([403, 'account_inactive']);
    await harness.prisma.user.update({ where: { email }, data: { status: 'ACTIVE' } });
    const credential = await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } });
    expect(credential.totpSecretEnc).toBeNull();
    // Guesses here and at sign-in are one budget.
    for (let guess = 1; guess < 4; guess += 1) await setup(email, 'Wrong123!').expect(401);
    await signIn(email, 'Wrong123!').expect(429);
    await setup(email).expect(429);
  });

  it('an enrolled account is told to sign in, and its guess budget is left alone', async () => {
    const email = await account('amelia');
    startAt(NOW - 30 * DAY);
    await harness.prisma.user.update({ where: { email }, data: { twoFactorEnabled: true } });
    await harness.prisma.userCredential.updateMany({ where: { user: { email } }, data: { failedAttempts: 3 } });
    expect(answer(await setup(email))).toEqual([409, 'conflict']);
    expect((await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } })).failedAttempts).toBe(3);
  });

  it('a second setup, a changed password or a suspension ends the pending enrolment', async () => {
    const email = await account('amelia');
    startAt(NOW - 30 * DAY);
    const pending = async () => dataOf<Enrolment>(await setup(email).expect(200));
    const enable = (e: Enrolment) => post('/auth/2fa/enable', { enrolmentToken: e.enrolmentToken, code: codeFor(e.secret) });

    const superseded = await pending();
    const current = await pending();
    expect(answer(await enable(superseded))).toEqual([401, 'token_invalid']);

    await harness.prisma.user.update({ where: { email }, data: { status: 'SUSPENDED' } });
    expect(answer(await enable(current))).toEqual([403, 'account_inactive']);
    await harness.prisma.user.update({ where: { email }, data: { status: 'ACTIVE' } });

    await harness.prisma.userCredential.updateMany({ where: { user: { email } }, data: { passwordHash: 'changed' } });
    expect(answer(await enable(current))).toEqual([401, 'token_invalid']);
    expect((await userOf(email)).twoFactorEnabled).toBe(false);
  });
});

describe('the guards of enrolling without a session', () => {
  const pendingFor = async (local: string) => {
    const email = await account(local);
    startAt(NOW - 30 * DAY);
    const { enrolmentToken, secret } = dataOf<Enrolment>(await setup(email).expect(200));
    return { email, secret, enable: (code: string) => post('/auth/2fa/enable', { enrolmentToken, code }) };
  };

  /** Starts a request, lets it block on the account's rows, commits `change`, and returns its answer. */
  async function whileItWaits(
    userId: string,
    start: () => request.Test,
    change: (tx: Parameters<Parameters<AuthHarness['prisma']['$transaction']>[0]>[0]) => Promise<unknown>,
  ): Promise<request.Response> {
    let pending!: Promise<request.Response>;
    await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT user_id FROM user_credentials WHERE user_id = ${userId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pending = Promise.resolve(start());
        await waitUntil(async () => {
          const [row] = await harness.prisma.$queryRaw<{ blocked: number }[]>`
            SELECT count(*)::int AS blocked FROM pg_stat_activity
             WHERE ${me?.pid ?? 0}::int = ANY(pg_blocking_pids(pid))`;
          return (row?.blocked ?? 0) > 0 ? true : undefined;
        }, 'the request to block');
        await change(tx);
      },
      { timeout: 20_000 },
    );
    return pending;
  }

  const factorOf = async (userId: string) =>
    Buffer.from(
      (await harness.prisma.userCredential.findUniqueOrThrow({ where: { userId } })).totpSecretEnc ?? [],
    ).toString('hex');

  it('a setup that commits while enable waits is not turned on by the older code', async () => {
    const { email, secret, enable } = await pendingFor('amelia');
    const user = await userOf(email);
    // The reservation writes the same row; skipped, so that only the last check is raced.
    vi.spyOn(harness.app.get(CredentialLockoutService), 'reserveSecondFactorAttempt').mockResolvedValue(0);

    const response = await whileItWaits(user.id, () => enable(codeFor(secret)), (tx) =>
      tx.userCredential.update({ where: { userId: user.id }, data: { totpSecretEnc: Buffer.from('newer') } }),
    );

    expect(answer(response)).toEqual([401, 'token_invalid']);
    expect((await userOf(email)).twoFactorEnabled).toBe(false);
  });

  it('a factor turned on while setup waits is not replaced', async () => {
    const { email } = await pendingFor('amelia');
    const user = await userOf(email);
    const before = await factorOf(user.id);

    const response = await whileItWaits(user.id, () => setup(email), (tx) =>
      tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: true } }),
    );

    expect(answer(response)).toEqual([409, 'conflict']);
    expect(await factorOf(user.id)).toBe(before);
  });

  it('wrong codes spend the account’s guess budget, and each refusal is in the sign-in history', async () => {
    const { email, secret, enable } = await pendingFor('amelia');
    const wrong = wrongCodeFor(secret);

    const seen: number[] = [];
    for (let guess = 0; guess < 5; guess += 1) seen.push((await enable(wrong)).status);
    expect(seen).toEqual([401, 401, 401, 401, 429]);
    // The right code too, while the account is locked.
    expect(answer(await enable(codeFor(secret)))).toEqual([429, 'rate_limited']);

    expect(await refusals(email, 'otp_invalid')).toBe(4);
    expect(await refusals(email, 'rate_limited')).toBe(2);
    expect((await userOf(email)).twoFactorEnabled).toBe(false);
  });
});

describe('the notice to the account holder', () => {
  const enrol = async (email: string) => {
    startAt(NOW - 30 * DAY);
    const { enrolmentToken, secret } = dataOf<Enrolment>(await setup(email).expect(200));
    harness.sink.clear();
    await post('/auth/2fa/enable', { enrolmentToken, code: codeFor(secret) }).expect(204);
    return secret;
  };

  it('is sent after enrolling without a session, and carries no secret', async () => {
    const email = await account('amelia');
    const secret = await enrol(email);
    const mail = await waitUntil(() => harness.sink.lastTo(email), 'the notice');
    expect(mail.raw).toMatch(/Two-factor authentication was turned on/);
    expect(mail.raw).not.toContain(secret);
  });

  it.each([
    ['never answers', () => new Promise<never>(() => undefined)],
    ['fails', () => Promise.reject(new Error('relay'))],
  ])('does not hold up or fail the enrolment when the relay %s', async (_, relay) => {
    const email = await account('amelia');
    const send = vi.spyOn(harness.app.get(AuthMailService), 'sendTwoFactorEnabledAtSignIn').mockImplementation(relay);
    await enrol(email);
    expect(send).toHaveBeenCalledOnce();
    expect((await userOf(email)).twoFactorEnabled).toBe(true);
  });
});

describe('with "two-factor required for everyone" switched on', () => {
  it('staff still in the grace period can enrol, because sign-in refuses them', async () => {
    const email = await account('amelia');
    startAt(NOW);
    harness.policy.overrides = { twoFactorRequired: true };
    await expectRefused(email);
    const { enrolmentToken, secret } = dataOf<Enrolment>(await setup(email).expect(200));
    await post('/auth/2fa/enable', { enrolmentToken, code: codeFor(secret) }).expect(204);
    expect(dataOf<{ requiresOtp: boolean }>(await signIn(email).expect(200)).requiresOtp).toBe(true);
  });

  it('a patient is refused both, as before', async () => {
    const email = await account('sara', 'patient');
    startAt(NOW);
    harness.policy.overrides = { twoFactorRequired: true };
    const refused = await signIn(email);
    expect(answer(refused)).toEqual([403, 'two_factor_required']);
    expect(errorBody(refused).message).toMatch(/Contact your administrator/);
    expect(answer(await setup(email))).toEqual([409, 'conflict']);
  });

  it('a switch that cannot be read answers 503, as at sign-in, and stores nothing', async () => {
    const email = await account('amelia');
    startAt(NOW);
    vi.spyOn(harness.app.get(PolicyService), 'twoFactorRequirement').mockRejectedValue(new Error('unreadable'));
    expect(answer(await setup(email))).toEqual([503, 'service_unavailable']);
    expect((await harness.prisma.userCredential.findFirstOrThrow({ where: { user: { email } } })).totpSecretEnc).toBeNull();
  });
});

/**
 * `/me/2fa` against itself. `whileLocked` holds the account's rows, starts the
 * request, waits until PostgreSQL reports it blocked, applies what the other
 * request would have committed, and lets go.
 */
describe('enrolling with a session, twice at once', () => {
  async function whileLocked(
    userId: string,
    start: () => request.Test,
    change: (tx: Parameters<Parameters<typeof harness.prisma.$transaction>[0]>[0]) => Promise<unknown>,
  ) {
    let pending!: Promise<request.Response>;
    await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT user_id FROM user_credentials WHERE user_id = ${userId}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
        const [me] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
        pending = Promise.resolve(start());
        await waitUntil(async () => {
          const [row] = await harness.prisma.$queryRaw<{ blocked: number }[]>`
            SELECT count(*)::int AS blocked FROM pg_stat_activity
             WHERE ${me?.pid ?? 0}::int = ANY(pg_blocking_pids(pid))`;
          return (row?.blocked ?? 0) > 0 ? true : undefined;
        }, 'the request to block');
        await change(tx);
      },
      { timeout: 20_000 },
    );
    return pending;
  }

  const begin = async () => {
    const email = await account('amelia');
    const token = dataOf<{ accessToken: string }>(await signIn(email).expect(200)).accessToken;
    const setupMine = () => post('/me/2fa/setup', { password: PASSWORD }, as(token));
    const { secret } = dataOf<{ secret: string }>(await setupMine().expect(200));
    const user = await userOf(email);
    const stored = async () =>
      Buffer.from((await harness.prisma.userCredential.findUniqueOrThrow({ where: { userId: user.id } })).totpSecretEnc ?? []).toString('hex');
    return { token, setupMine, secret, user, email, stored };
  };

  it('a setup does not replace a factor that was turned on while it waited', async () => {
    const { setupMine, user, stored } = await begin();
    const proven = await stored();
    const response = await whileLocked(user.id, setupMine, (tx) =>
      tx.user.update({ where: { id: user.id }, data: { twoFactorEnabled: true } }),
    );
    expect(answer(response)).toEqual([409, 'conflict']);
    expect(await stored()).toBe(proven);
  });

  it('an enable does not turn on a secret other than the one it proved', async () => {
    const { token, secret, user, email } = await begin();
    const response = await whileLocked(
      user.id,
      () => post('/me/2fa/enable', { code: codeFor(secret) }, as(token)),
      (tx) => tx.userCredential.update({ where: { userId: user.id }, data: { totpSecretEnc: Buffer.from('another setup') } }),
    );
    expect(answer(response)).toEqual([409, 'conflict']);
    expect((await userOf(email)).twoFactorEnabled).toBe(false);
  });
});

describe('the start date itself', () => {
  it('is audited when a process boots with one, and not otherwise', async () => {
    const policy = harness.app.get(StaffTwoFactorPolicy);
    const start = NOW + 90 * DAY;
    const rows = () => harness.prisma.auditEvent.findMany({ where: { eventType: 'auth.staff_two_factor_configured' } });
    const mine = async () => (await rows()).filter((row) => JSON.stringify(row.payload).includes(new Date(start).toISOString()));
    const before = (await rows()).length;
    await policy.onApplicationBootstrap();
    expect(await rows()).toHaveLength(before);
    startAt(start);
    await policy.onApplicationBootstrap();
    expect((await mine()).map((row) => [row.actorId, row.severity, row.target])).toEqual([[null, 'WARNING', 'policy:staff_two_factor']]);
  });
});
