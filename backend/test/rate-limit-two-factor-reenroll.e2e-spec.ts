import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  RATE_LIMIT_KEY_PREFIX,
  RATE_LIMITER,
  RedisRateLimiter,
  ResilientRateLimiter,
  TWO_FACTOR_REENROLL_LIMIT,
} from '../src/shared/rate-limit';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { forgetUsedCode, totpCode } from './support/totp';

/**
 * The per-user `two_factor_reenroll` bucket over HTTP: every start counts,
 * accepted ones included, so it bounds the route independently of the
 * account's guess budget. Enables the limit for its own application only
 * (see `rate-limit.e2e-spec.ts` for why, and for the readiness wait).
 */

const PREFIX = '/api/v1';
const OWN_ADDRESS = '198.51.100.81';
const PASSWORD = 'Medora123!';
const OWN_COUNTERS = `${RATE_LIMIT_KEY_PREFIX}two_factor_reenroll:*`;

interface Account {
  readonly email: string;
  readonly token: string;
  readonly secret: string;
}

let harness: AuthHarness;
let redis: Redis;
let alice: Account;
let bob: Account;

const bearer = (account: Pick<Account, 'token'>) => ({ Authorization: `Bearer ${account.token}` });

async function enrolled(local: string): Promise<Account> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send(registrationBody({ email }))
    .expect(201);
  await markVerified(harness.prisma, email);
  const { accessToken: token } = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(`${PREFIX}/auth/login`)
      .set('X-Forwarded-For', OWN_ADDRESS)
      .send({ email, password: PASSWORD, rememberMe: false })
      .expect(200),
  );
  const { secret } = dataOf<{ secret: string }>(
    await request(harness.server)
      .post(`${PREFIX}/me/2fa/setup`)
      .set(bearer({ token }))
      .send({ password: PASSWORD })
      .expect(200),
  );
  await request(harness.server)
    .post(`${PREFIX}/me/2fa/enable`)
    .set(bearer({ token }))
    .send({ code: totpCode(secret) })
    .expect(204);
  return { email, token, secret };
}

/** A start with a right password and a right code. Each code works once (#413), so the used one is forgotten first. */
async function reenroll(account: Account) {
  await forgetUsedCode(harness, account.email);
  return request(harness.server)
    .post(`${PREFIX}/me/2fa/reenroll`)
    .set(bearer(account))
    .send({ password: PASSWORD, code: totpCode(account.secret) });
}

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
    proxy: process.env['TRUST_PROXY'],
  };
  process.env['RATE_LIMIT_ENABLED'] = 'true';
  // The sign-ins in `enrolled` arrive from this spec's own forwarded address, so they
  // do not spend the shared 127.0.0.1 `auth` counter that
  // `rate-limit.e2e-spec.ts` (running in parallel) asserts on.
  process.env['TRUST_PROXY'] = 'loopback';
  try {
    harness = await createAuthHarness('rate-limit-reenroll');
  } finally {
    restore('RATE_LIMIT_ENABLED', saved.enabled);
    restore('TRUST_PROXY', saved.proxy);
  }

  const limiter = harness.app.get<unknown>(RATE_LIMITER);
  if (!(limiter instanceof ResilientRateLimiter) || !(limiter.redis instanceof RedisRateLimiter)) {
    throw new Error('fixture: RATE_LIMIT_ENABLED did not take effect for this application');
  }
  await limiter.redis.ready();
  alice = await enrolled('rl-alice');
  bob = await enrolled('rl-bob');
}, 90_000);

afterAll(async () => {
  await clearCounters();
  await redis.quit();
  await harness.reset();
  await harness.close();
});

beforeEach(clearCounters);

describe('two_factor_reenroll, per authenticated user', () => {
  it('answers 429 with Retry-After past the limit; another account is not throttled', async () => {
    for (let index = 0; index < TWO_FACTOR_REENROLL_LIMIT.max; index++) {
      expect((await reenroll(alice)).status).toBe(200);
    }

    const throttled = await reenroll(alice);
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
    expect(errorBody(throttled).code).toBe('rate_limited');

    // Same address, different account: its own counter.
    expect((await reenroll(bob)).status).toBe(200);
  });
});
