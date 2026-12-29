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
  dataOf,
  errorBody,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as } from './support/hospital-admin-fixture';

/**
 * The per-user `patient_directory_search` bucket over HTTP: the list and the
 * export share one allowance per staff account; paging without a term and a
 * doctor's own search are not counted. Enables the limit for its own
 * application only, from its own forwarded address (see
 * `rate-limit-patient-ai.e2e-spec.ts`).
 */
const API = '/api/v1';
const OWN_ADDRESS = '198.51.100.79';
const LIMIT = 3;
const OWN_COUNTERS = `${RATE_LIMIT_KEY_PREFIX}patient_directory_search:*`;

let harness: AuthHarness;
let redis: Redis;
const tokens: Record<string, string> = {};

async function signIn(role: 'reception' | 'pharmacy' | 'doctor'): Promise<string> {
  const email = testEmail(`rlpd-${role}`);
  const post = (path: string) =>
    request(harness.server).post(`${API}${path}`).set('X-Forwarded-For', OWN_ADDRESS);
  await post('/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  if (role === 'doctor') await makeClinicalDoctor(harness.prisma, email);
  else {
    const row = await harness.prisma.role.findUniqueOrThrow({ where: { code: role } });
    await harness.prisma.user.update({ where: { email }, data: { roleId: row.id } });
    await makeClinicalStaff(harness.prisma, email);
  }
  const login = await post('/auth/login').send({ email, password: 'Medora123!', rememberMe: false });
  return dataOf<{ accessToken: string }>(login).accessToken;
}

const get = (who: string, path: string, query: Record<string, string>) =>
  request(harness.server).get(`${API}${path}`).query(query).set(as(tokens[who]!));

async function clearCounters(): Promise<void> {
  const keys = await redis.keys(OWN_COUNTERS);
  if (keys.length > 0) await redis.del(...keys);
}

beforeAll(async () => {
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  const own = {
    RATE_LIMIT_ENABLED: 'true',
    RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX: String(LIMIT),
    TRUST_PROXY: 'loopback',
  };
  const saved = Object.keys(own).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, own);
  try {
    harness = await createAuthHarness('rate-limit-patient-directory');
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
  for (const role of ['reception', 'pharmacy', 'doctor'] as const) tokens[role] = await signIn(role);
}, 90_000);

afterAll(async () => {
  await clearCounters();
  await redis.quit();
  await harness.reset();
  await harness.close();
});

beforeEach(clearCounters);

describe('patient_directory_search, per authenticated user', () => {
  it('is one allowance for the list and the export, and one per account', async () => {
    const q = 'Nobody Of This Name';
    expect((await get('reception', '/patients', { q })).status).toBe(200);
    expect((await get('reception', '/patients', { q })).status).toBe(200);
    expect((await get('reception', '/patients/export', { q })).status).toBe(200);
    for (const path of ['/patients', '/patients/export']) {
      const response = await get('reception', path, { q });
      expect(response.status).toBe(429);
      expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect(errorBody(response).code).toBe('rate_limited');
    }
    // Another account, and the same account paging without a term, go on.
    expect((await get('pharmacy', '/patients', { q })).status).toBe(200);
    expect((await get('reception', '/patients', { page: '1' })).status).toBe(200);
  });

  it('does not count a doctor searching their own patients', async () => {
    for (let index = 0; index < LIMIT + 2; index += 1) {
      expect((await get('doctor', '/patients', { q: 'Nobody' })).status).toBe(200);
    }
    expect(await redis.keys(OWN_COUNTERS)).toHaveLength(0);
  });
});
