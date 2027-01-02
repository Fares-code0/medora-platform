import { createServer } from 'node:http';

import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  RATE_LIMIT_KEY_PREFIX,
  RATE_LIMITER,
  RedisRateLimiter,
  ResilientRateLimiter,
} from '../src/shared/rate-limit';
import { type AuthHarness, createAuthHarness, errorBody, fixtureHospital } from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';

/**
 * The per-staff-account `account_link` bucket over HTTP (#78), at its default
 * limit (10 per minute). The route also counts in the per-address `auth`
 * bucket (20 per minute), so every test stays under that. Enables the limit
 * for its own application only, from its own forwarded addresses (see
 * `rate-limit-patient-booking.e2e-spec.ts`).
 */
const SIGN_IN_ADDRESS = '198.51.100.80';
const DESK_ADDRESS = '198.51.100.81';
const OTHER_ADDRESS = '198.51.100.82';
const LIMIT = 10;
const OWN_COUNTERS = [
  `${RATE_LIMIT_KEY_PREFIX}account_link:*`,
  ...[SIGN_IN_ADDRESS, DESK_ADDRESS, OTHER_ADDRESS].map((address) => `${RATE_LIMIT_KEY_PREFIX}auth:${address}`),
];

let harness: AuthHarness;
let redis: Redis;
let alice: string;
let bob: string;

/** A well-formed link request for a record that does not exist: 404 once past the limiter. */
const link = (token: string, address = DESK_ADDRESS) =>
  request(harness.server)
    .post('/api/v1/patients/PT-NOSUCH/account-link')
    .set({ ...as(token), 'X-Forwarded-For': address })
    .send({ code: 'ABCDEFGH', verification: { method: 'in_person_id_document', documentType: 'national_id' } });

async function clearCounters(): Promise<void> {
  for (const pattern of OWN_COUNTERS) {
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  }
}

beforeAll(async () => {
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  const own = { RATE_LIMIT_ENABLED: 'true', TRUST_PROXY: 'loopback' };
  const saved = Object.keys(own).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, own);
  try {
    harness = await createAuthHarness('rate-limit-account-link');
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const limiter = harness.app.get<unknown>(RATE_LIMITER);
  if (!(limiter instanceof ResilientRateLimiter) || !(limiter.redis instanceof RedisRateLimiter)) {
    throw new Error('fixture: RATE_LIMIT_ENABLED did not take effect for this application');
  }
  await limiter.redis.ready();
  await clearCounters();

  // The shared fixture sends no forwarded address; without one its sign-ins
  // would spend the 127.0.0.1 `auth` counter `rate-limit.e2e-spec.ts` asserts on.
  const signIns: AuthHarness = {
    ...harness,
    server: createServer((req, res) => {
      req.headers['x-forwarded-for'] = SIGN_IN_ADDRESS;
      harness.server.emit('request', req, res);
    }),
  };
  const hospitalId = await fixtureHospital(harness.prisma, 'rlal');
  alice = (await seedAdminToken(signIns, 'rlal-alice', { hospitalId })).token;
  bob = (await seedAdminToken(signIns, 'rlal-bob', { hospitalId })).token;
}, 90_000);

afterAll(async () => {
  await clearCounters();
  await redis.quit();
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

beforeEach(clearCounters);

describe('POST /patients/:id/account-link, per authenticated staff user (#78)', () => {
  it('answers 429 + Retry-After on the call past the limit, and another staff user is unaffected', async () => {
    for (let index = 0; index < LIMIT; index += 1) {
      expect((await link(alice)).status).toBe(404);
    }
    const throttled = await link(alice);
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
    expect(errorBody(throttled).code).toBe('rate_limited');

    // The count follows the account, not the address: a colleague at the same
    // desk goes on, and the same account elsewhere does not.
    expect((await link(bob)).status).toBe(404);
    expect((await link(alice, OTHER_ADDRESS)).status).toBe(429);
  });

  it('does not charge a request refused for authentication', async () => {
    for (let index = 0; index < LIMIT + 2; index += 1) {
      expect((await link('not-a-token', OTHER_ADDRESS)).status).toBe(401);
    }
    expect(await redis.keys(`${RATE_LIMIT_KEY_PREFIX}account_link:*`)).toHaveLength(0);
    expect((await link(alice)).status).toBe(404);
  });
});
