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
import { body as mailBody } from './support/smtp-sink';

/**
 * The per-user `patient_booking` bucket over HTTP (#78): one patient account
 * past the limit is answered 429 + Retry-After while another account, from
 * the very same address, is not; the credential routes' per-address `auth`
 * bucket is untouched. Enables the limit for its own application only (see
 * `rate-limit.e2e-spec.ts` for why, and for the readiness wait).
 */

const PREFIX = '/api/v1';
const OWN_ADDRESS = '198.51.100.77';
const PASSWORD = 'Medora123!';
const LIMIT = 2;
const OWN_COUNTERS = `${RATE_LIMIT_KEY_PREFIX}patient_booking:*`;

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

const withdraw = (token: string) =>
  request(harness.server)
    .post(`${PREFIX}/me/reschedule-requests/RR-NOSUCH/withdraw`)
    .set({ Authorization: `Bearer ${token}` });

async function clearCounters(): Promise<void> {
  const keys = await redis.keys(OWN_COUNTERS);
  if (keys.length > 0) await redis.del(...keys);
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

beforeAll(async () => {
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  const saved = {
    enabled: process.env['RATE_LIMIT_ENABLED'],
    max: process.env['RATE_LIMIT_PATIENT_BOOKING_MAX'],
    proxy: process.env['TRUST_PROXY'],
  };
  process.env['RATE_LIMIT_ENABLED'] = 'true';
  process.env['RATE_LIMIT_PATIENT_BOOKING_MAX'] = String(LIMIT);
  // Sign-ins below arrive from this spec's own forwarded address, so they do
  // not spend the shared 127.0.0.1 `auth` counter that `rate-limit.e2e-spec.ts`
  // (running in parallel) asserts on.
  process.env['TRUST_PROXY'] = 'loopback';
  try {
    harness = await createAuthHarness('rate-limit-patient-booking');
  } finally {
    restore('RATE_LIMIT_ENABLED', saved.enabled);
    restore('RATE_LIMIT_PATIENT_BOOKING_MAX', saved.max);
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

describe('patient_booking, per authenticated user (#78)', () => {
  it('answers 429 with Retry-After past the limit, and another patient is not throttled', async () => {
    for (let index = 0; index < LIMIT; index++) {
      expect((await withdraw(alice)).status).not.toBe(429);
    }
    const throttled = await withdraw(alice);
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
    expect(errorBody(throttled).code).toBe('rate_limited');

    // Same address, different account: its own counter.
    expect((await withdraw(bob)).status).not.toBe(429);
  });

  it('does not charge a request refused for authentication', async () => {
    for (let index = 0; index < LIMIT + 2; index++) {
      expect((await withdraw('not-a-token')).status).toBe(401);
    }
  });
});

/**
 * Redis outage (D2): the same limit holds from the in-memory fallback, per
 * instance. Last in the file because it closes this application's Redis
 * connection, which is exactly the outage being simulated.
 */
describe('with the Redis counter unavailable', () => {
  it('still answers 429 on the 3rd request (finite limit), and isolates users', async () => {
    const limiter = harness.app.get<unknown>(RATE_LIMITER);
    if (!(limiter instanceof ResilientRateLimiter) || !(limiter.redis instanceof RedisRateLimiter)) {
      throw new Error('fixture: no Redis-backed limiter');
    }
    await limiter.redis.onModuleDestroy();

    for (let index = 0; index < LIMIT; index++) {
      expect((await withdraw(alice)).status).not.toBe(429);
    }
    const throttled = await withdraw(alice);
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);

    expect((await withdraw(bob)).status).not.toBe(429);
  });
});
