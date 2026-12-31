import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  RATE_LIMIT_KEY_PREFIX,
  RATE_LIMITER,
  RedisRateLimiter,
  ResilientRateLimiter,
} from '../src/shared/rate-limit';
import {
  type AuthHarness,
  createAuthHarness,
  errorBody,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { body as mailBody } from './support/smtp-sink';

/**
 * The four per-route, per-account patient booking buckets over HTTP (#78),
 * at the owner's default limits (create 5, cancel 10, reschedule request 5,
 * withdraw 10 per minute): one patient account past a route's limit is
 * answered 429 + Retry-After while its other routes and another account,
 * from the very same address, are not; the credential routes' per-address
 * `auth` bucket is untouched. Enables the limit for its own application only (see
 * `rate-limit.e2e-spec.ts` for why, and for the readiness wait).
 */

const PREFIX = '/api/v1';
const OWN_ADDRESS = '198.51.100.77';
const PASSWORD = 'Medora123!';
const OWN_COUNTERS = [
  `${RATE_LIMIT_KEY_PREFIX}patient_booking_*`,
  `${RATE_LIMIT_KEY_PREFIX}patient_reschedule_*`,
  `${RATE_LIMIT_KEY_PREFIX}account_link:*`,
];
const LIMITS = { create: 5, cancel: 10, request: 5, withdraw: 10 } as const;

let harness: AuthHarness;
let redis: Redis;
// Signed in once: every login counts against the shared per-address `auth`
// counter, which `rate-limit.e2e-spec.ts` (running in parallel) also reads.
let alice: string;
let bob: string;

async function patientToken(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(`${PREFIX}/auth/verify-email`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send({ email, password: PASSWORD, rememberMe: false });
  return (login.body as { data: { accessToken: string } }).data.accessToken;
}

let idempotency = 0;
const nextKey = () => `rl-${String((idempotency += 1))}-${Date.now().toString(36)}`;

// The handlers refuse these synthetic inputs (400/404/409/422); what matters
// is whether the guard answered 429 first.
const withdraw = (token: string) =>
  request(harness.server)
    .post(`${PREFIX}/me/reschedule-requests/RR-NOSUCH/withdraw`)
    .set({ Authorization: `Bearer ${token}` });
const create = (token: string) =>
  request(harness.server)
    .post(`${PREFIX}/me/appointments`)
    .set({ Authorization: `Bearer ${token}`, 'Idempotency-Key': nextKey() })
    .send({});
const cancel = (token: string) =>
  request(harness.server)
    .post(`${PREFIX}/me/appointments/APT-NOSUCH/cancel`)
    .set({ Authorization: `Bearer ${token}` })
    .send({});
const rescheduleRequest = (token: string) =>
  request(harness.server)
    .post(`${PREFIX}/me/appointments/APT-NOSUCH/reschedule-requests`)
    .set({ Authorization: `Bearer ${token}`, 'Idempotency-Key': nextKey() })
    .send({});

type Call = (token: string) => request.Test;

/** `limit` calls pass the limiter, the next is 429 with the standard body and Retry-After. */
async function exhaust(call: Call, token: string, limit: number): Promise<void> {
  for (let index = 0; index < limit; index++) {
    expect((await call(token)).status).not.toBe(429);
  }
  const throttled = await call(token);
  expect(throttled.status).toBe(429);
  expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
  expect(errorBody(throttled).code).toBe('rate_limited');
}

async function clearCounters(): Promise<void> {
  for (const pattern of OWN_COUNTERS) {
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  }
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  const saved = {
    enabled: process.env['RATE_LIMIT_ENABLED'],
    proxy: process.env['TRUST_PROXY'],
  };
  process.env['RATE_LIMIT_ENABLED'] = 'true';
  // Sign-ins below arrive from this spec's own forwarded address, so they do
  // not spend the shared 127.0.0.1 `auth` counter that `rate-limit.e2e-spec.ts`
  // (running in parallel) asserts on.
  process.env['TRUST_PROXY'] = 'loopback';
  try {
    harness = await createAuthHarness('rate-limit-patient-booking');
  } finally {
    restore('RATE_LIMIT_ENABLED', saved.enabled);
    restore('TRUST_PROXY', saved.proxy);
  }

  const limiter = harness.app.get<unknown>(RATE_LIMITER);
  if (!(limiter instanceof ResilientRateLimiter) || !(limiter.redis instanceof RedisRateLimiter)) {
    throw new Error('fixture: RATE_LIMIT_ENABLED did not take effect for this application');
  }
  await limiter.redis.ready();
  alice = await patientToken('rl-alice');
  bob = await patientToken('rl-bob');
}, 90_000);

afterAll(async () => {
  await clearCounters();
  await redis.quit();
  await harness.reset();
  await harness.close();
});

beforeEach(clearCounters);

describe('the patient booking routes, per route and per authenticated user (#78)', () => {
  it.each([
    ['create a booking', create, LIMITS.create],
    ['cancel an appointment', cancel, LIMITS.cancel],
    ['create a reschedule request', rescheduleRequest, LIMITS.request],
    ['withdraw a reschedule request', withdraw, LIMITS.withdraw],
  ] as const)('answers 429 + Retry-After on the call past the limit to %s', async (_name, call, limit) => {
    await exhaust(call, alice, limit);
    // Same address, different account: its own counter.
    expect((await call(bob)).status).not.toBe(429);
  });

  it('keeps the counters independent: a spent create allowance does not block the other routes', async () => {
    await exhaust(create, alice, LIMITS.create);
    expect((await create(alice)).status).toBe(429);
    for (const call of [cancel, rescheduleRequest, withdraw]) {
      expect((await call(alice)).status).not.toBe(429);
    }
  });

  it('spent cancel, request and withdraw allowances leave create available', async () => {
    await exhaust(cancel, alice, LIMITS.cancel);
    await exhaust(rescheduleRequest, alice, LIMITS.request);
    await exhaust(withdraw, alice, LIMITS.withdraw);
    expect((await create(alice)).status).not.toBe(429);
  });

  it('does not charge a request refused for authentication', async () => {
    for (let index = 0; index < LIMITS.create + 2; index++) {
      for (const call of [create, cancel, rescheduleRequest, withdraw]) {
        expect((await call('not-a-token')).status).toBe(401);
      }
    }
    // Nothing was spent on any account's behalf.
    expect((await create(alice)).status).not.toBe(429);
  });
});

describe('linking a patient account, per staff account (#78)', () => {
  // Another address, so the sign-ins above and these calls do not share the
  // per-address `auth` counter, which this route also spends.
  const link = (token: string) =>
    request(harness.server)
      .post(`${PREFIX}/patients/PT-NOSUCH/account-link`)
      .set({ ...as(token), 'X-Forwarded-For': '198.51.100.78' })
      .send({});

  it('answers 429 + Retry-After past 10 a minute, and another administrator is not affected', async () => {
    try {
      const one = await seedAdminToken(harness, 'rl-link-one', { platform: true });
      const two = await seedAdminToken(harness, 'rl-link-two', { platform: true });
      // Refused for its role before it is counted.
      expect((await link(alice)).status).toBe(403);
      await exhaust(link, one.token, 10);
      expect((await link(two.token)).status).not.toBe(429);
    } finally {
      await cleanupAdmins(harness);
    }
  });
});

/**
 * Redis outage (D2): the same limit holds from the in-memory fallback, per
 * instance. Last in the file because it closes this application's Redis
 * connection, which is exactly the outage being simulated.
 */
describe('with the Redis counter unavailable', () => {
  it('still answers 429 past each route limit from the memory fallback, and isolates users', async () => {
    const limiter = harness.app.get<unknown>(RATE_LIMITER);
    if (!(limiter instanceof ResilientRateLimiter) || !(limiter.redis instanceof RedisRateLimiter)) {
      throw new Error('fixture: no Redis-backed limiter');
    }
    await limiter.redis.onModuleDestroy();

    await exhaust(create, alice, LIMITS.create);
    expect((await create(bob)).status).not.toBe(429);
    // Another route of the same account has its own memory counter.
    expect((await cancel(alice)).status).not.toBe(429);
    await exhaust(withdraw, alice, LIMITS.withdraw);
  });
});
