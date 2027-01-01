import { type Type } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ALLOW_IDLE_SESSION_KEY } from '../src/common/auth/allow-idle-session.decorator';
import { SESSION_IDLE_LIMIT_MINUTES } from '../src/modules/auth/services/session.service';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { seedAdminToken } from './support/hospital-admin-fixture';

/**
 * The 60-minute idle limit, enforced by the server (owner decision
 * 2026-12-24, ADR-007).
 *
 * Time passes here by moving a session's own `last_active_at` back, so what
 * is measured is the rule and not a mocked clock.
 */
let harness: AuthHarness;

const API = '/api/v1';
const SESSIONS = `${API}/me/sessions`;
const ACTIVITY = `${API}/me/sessions/activity`;
const VERIFY = `${API}/me/password/verify`;
const REFRESH = `${API}/auth/refresh`;
const LOGOUT = `${API}/auth/logout`;
const PASSWORD = 'Medora123!';
const LIMIT = SESSION_IDLE_LIMIT_MINUTES;

interface SignedIn {
  readonly email: string;
  readonly token: string;
  readonly cookie: string;
  readonly sessionId: string;
}

function refreshCookie(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const cookies = Array.isArray(raw) ? (raw as string[]) : [];
  return cookies.find((value) => value.startsWith('medora_rt='))?.split(';')[0] ?? '';
}

async function seed(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  return email;
}

async function signIn(email: string, rememberMe = false): Promise<SignedIn> {
  const login = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe });
  expect(login.status).toBe(200);
  const token = dataOf<{ accessToken: string }>(login).accessToken;
  return { email, token, cookie: refreshCookie(login), sessionId: sessionIdOf(token) };
}

function sessionIdOf(token: string): string {
  const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
    sid: string;
  };
  return claims.sid;
}

/** Leaves the session unused for this many minutes. */
async function leaveIdle(session: SignedIn, minutes: number): Promise<void> {
  const at = new Date(Date.now() - minutes * 60_000);
  await harness.prisma.session.update({
    where: { id: session.sessionId },
    // A session is never last used before it started.
    data: { startedAt: at, lastActiveAt: at },
  });
}

async function minutesIdle(session: SignedIn): Promise<number> {
  const row = await harness.prisma.session.findUniqueOrThrow({ where: { id: session.sessionId } });
  return (Date.now() - row.lastActiveAt.getTime()) / 60_000;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const read = (token: string) => request(harness.server).get(SESSIONS).set(auth(token));
const report = (token: string, secondsAgo: number) =>
  request(harness.server).post(ACTIVITY).set(auth(token)).send({ secondsAgo });
const unlock = (token: string, password = PASSWORD) =>
  request(harness.server).post(VERIFY).set(auth(token)).send({ password });
const refresh = (cookie: string) => request(harness.server).post(REFRESH).set('Cookie', cookie);

async function expectLocked(token: string): Promise<void> {
  const response = await read(token);
  expect(response.status).toBe(401);
  expect(errorBody(response).code).toBe('session_locked');
}

beforeAll(async () => {
  harness = await createAuthHarness('session-idle');
}, 60_000);

beforeEach(async () => {
  harness.policy.overrides = {};
  await harness.reset();
});

afterAll(async () => {
  if (harness === undefined) return;
  await harness.reset();
  await harness.close();
});

describe('the 60-minute idle limit', () => {
  it('is 60 minutes', () => {
    expect(LIMIT).toBe(60);
  });

  it('serves a session one minute short of the limit', async () => {
    const session = await signIn(await seed('idle-before'));
    await leaveIdle(session, LIMIT - 1);

    expect((await read(session.token)).status).toBe(200);
  });

  it.each(['doctor', 'reception', 'laboratory', 'pharmacy', 'nurse', 'patient'])(
    'is the same on both sides for the role %s',
    async (code) => {
      const email = await seed(`idle-role-${code}`);
      const role = await harness.prisma.role.findUniqueOrThrow({ where: { code } });
      await harness.prisma.user.update({ where: { email }, data: { roleId: role.id } });
      const session = await signIn(email);

      await leaveIdle(session, LIMIT - 1);
      expect((await read(session.token)).status).toBe(200);

      await leaveIdle(session, LIMIT);
      await expectLocked(session.token);
    },
  );

  it('is the same on both sides for an administrator', async () => {
    const { email, token } = await seedAdminToken(harness, 'idle-role-admin', 'none');
    const session = { email, token, cookie: '', sessionId: sessionIdOf(token) };

    await leaveIdle(session, LIMIT - 1);
    expect((await read(token)).status).toBe(200);

    await leaveIdle(session, LIMIT);
    await expectLocked(token);
  });

  it('refuses reads and writes once the limit is reached', async () => {
    const session = await signIn(await seed('idle-reached'));
    await leaveIdle(session, LIMIT);

    await expectLocked(session.token);
    const write = await request(harness.server)
      .post(`${SESSIONS}/revoke-others`)
      .set(auth(session.token));
    expect(write.status).toBe(401);
    expect(errorBody(write).code).toBe('session_locked');
  });

  it('is not extended by requests that nobody made', async () => {
    const session = await signIn(await seed('idle-polling'));
    await leaveIdle(session, LIMIT - 1);

    for (let poll = 0; poll < 3; poll += 1) expect((await read(session.token)).status).toBe(200);

    expect(await minutesIdle(session)).toBeGreaterThan(LIMIT - 1.1);
  });

  it.each([
    ['without', false],
    ['with', true],
  ])('is not extended or lifted by a refresh, %s Remember me', async (_label, rememberMe) => {
    const session = await signIn(await seed(`idle-refresh-${String(rememberMe)}`), rememberMe);
    await leaveIdle(session, LIMIT - 1);
    const before = await refresh(session.cookie);
    expect(before.status).toBe(200);
    expect(await minutesIdle(session)).toBeGreaterThan(LIMIT - 1.1);

    // A reload after the limit: the sign-in is kept, and it is still locked.
    await leaveIdle(session, LIMIT + 5);
    const after = await refresh(refreshCookie(before));
    expect(after.status).toBe(200);
    const token = dataOf<{ accessToken: string }>(after).accessToken;
    await expectLocked(token);

    expect((await unlock(token)).status).toBe(204);
    expect((await read(token)).status).toBe(200);
  });
});

describe('POST /me/sessions/activity', () => {
  it('moves the limit to when the user last did something', async () => {
    const session = await signIn(await seed('activity-moves'));
    await leaveIdle(session, 50);

    expect((await report(session.token, 120)).status).toBe(204);

    const idle = await minutesIdle(session);
    expect(idle).toBeGreaterThan(1.9);
    expect(idle).toBeLessThan(2.5);
  });

  it('never moves it back', async () => {
    const session = await signIn(await seed('activity-back'));
    await leaveIdle(session, 5);

    expect((await report(session.token, 30 * 60)).status).toBe(204);

    expect(await minutesIdle(session)).toBeLessThan(6);
  });

  it('does not reopen a session that is already locked', async () => {
    const session = await signIn(await seed('activity-late'));
    await leaveIdle(session, LIMIT);

    const response = await report(session.token, 0);

    expect(response.status).toBe(401);
    expect(errorBody(response).code).toBe('session_locked');
    await expectLocked(session.token);
  });

  it.each([-1, 1.5, 86_401, '0', null])('refuses %s seconds', async (secondsAgo) => {
    const session = await signIn(await seed('activity-invalid'));
    const response = await request(harness.server)
      .post(ACTIVITY)
      .set(auth(session.token))
      .send({ secondsAgo });
    expect(response.status).toBe(422);
  });
});

describe('unlocking, and the sessions beside it', () => {
  it('reopens on the right password only, and issues nothing', async () => {
    const session = await signIn(await seed('unlock'));
    await leaveIdle(session, LIMIT);

    const wrong = await unlock(session.token, 'Not-the-password1!');
    expect(wrong.status).toBe(401);
    expect(errorBody(wrong).code).toBe('invalid_credentials');
    await expectLocked(session.token);

    const right = await unlock(session.token);
    expect(right.status).toBe(204);
    expect(right.headers['set-cookie']).toBeUndefined();
    expect((await read(session.token)).status).toBe(200);
  });

  it('spends idle guesses from the sign-in budget, and ends the session at its limit', async () => {
    harness.policy.overrides = { loginAttemptLimit: 3 };
    const session = await signIn(await seed('unlock-budget'));
    await leaveIdle(session, LIMIT);

    const statuses: number[] = [];
    for (let guess = 0; guess < 3; guess += 1) {
      statuses.push((await unlock(session.token, 'Not-the-password1!')).status);
    }

    expect(statuses).toEqual([401, 401, 429]);
    const after = await unlock(session.token);
    expect(after.status).toBe(401);
    expect(errorBody(after).code).toBe('unauthorized');
  });

  it('locks one session and leaves the account’s other one, and other accounts, alone', async () => {
    const email = await seed('two-devices');
    const left = await signIn(email);
    const used = await signIn(email);
    const other = await signIn(await seed('two-devices-other'));
    await leaveIdle(left, LIMIT);

    await expectLocked(left.token);
    expect((await read(used.token)).status).toBe(200);
    expect((await read(other.token)).status).toBe(200);

    // Nor does use, or an unlock, of one session reopen the other.
    expect((await report(used.token, 0)).status).toBe(204);
    expect((await unlock(used.token)).status).toBe(204);
    await expectLocked(left.token);
  });

  it('signs out while locked, and a password cannot bring that session back', async () => {
    const session = await signIn(await seed('logout-idle'), true);
    await leaveIdle(session, LIMIT);

    await request(harness.server).post(LOGOUT).set(auth(session.token)).expect(204);

    const after = await unlock(session.token);
    expect(after.status).toBe(401);
    expect(errorBody(after).code).toBe('unauthorized');
    expect((await refresh(session.cookie)).status).toBe(401);
  });

  it('answers a revoked or expired session as ended, not as locked', async () => {
    const session = await signIn(await seed('ended-idle'));
    await leaveIdle(session, LIMIT);
    await harness.prisma.session.update({
      where: { id: session.sessionId },
      data: { revokedAt: new Date() },
    });

    const response = await read(session.token);

    expect(response.status).toBe(401);
    expect(errorBody(response).code).toBe('unauthorized');
  });

  it('is waived for exactly one handler, and for no controller', () => {
    const reflector = new Reflector();
    const carriers = new Set<string>();
    for (const module of harness.app.get(ModulesContainer).values()) {
      for (const wrapper of module.controllers.values()) {
        const controller = wrapper.metatype as Type | null;
        if (controller === null) continue;
        if (reflector.get<boolean | undefined>(ALLOW_IDLE_SESSION_KEY, controller) === true) {
          carriers.add(`class ${controller.name}`);
        }
        const prototype = controller.prototype as Record<string, unknown>;
        for (const name of Object.getOwnPropertyNames(prototype)) {
          const handler = prototype[name];
          if (name === 'constructor' || typeof handler !== 'function') continue;
          if (reflector.get<boolean | undefined>(ALLOW_IDLE_SESSION_KEY, handler) === true) {
            carriers.add(`${controller.name}.${name}`);
          }
        }
      }
    }
    expect([...carriers]).toEqual(['AccountPasswordController.verify']);
  });
});
