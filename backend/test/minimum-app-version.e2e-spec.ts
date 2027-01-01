import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resetEnvForTesting } from '../src/config/env';
import { MemoryRateLimiter, RATE_LIMITER, ResilientRateLimiter } from '../src/shared/rate-limit';
import { type AuthHarness, createAuthHarness } from './support/auth-app';

/**
 * `X-Minimum-App-Version` (#500): the patient app's version floor.
 *
 * The harness registers `applyMinimumAppVersion` as `main.ts` does. The
 * environment is memoised, so each block builds its own application and
 * the variables are restored at once.
 */
const HEADER = 'x-minimum-app-version';
const MOBILE = { 'X-Client-Type': 'mobile' };
const HEALTH = '/api/v1/health';
const LOGIN = '/api/v1/auth/login';
const REFRESH = '/api/v1/auth/refresh';
const LIMIT = 2;

async function harnessWith(suite: string, env: Readonly<Record<string, string>>): Promise<AuthHarness> {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  resetEnvForTesting();
  try {
    return await createAuthHarness(suite, {
      // This application's own counter: the Redis one is shared with the
      // rate-limit suites, which count exact attempts from this address.
      overrides: [{ token: RATE_LIMITER, value: new ResilientRateLimiter(null, new MemoryRateLimiter()) }],
    });
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    resetEnvForTesting();
  }
}

const failedLogin = (harness: AuthHarness, headers: Record<string, string>) =>
  request(harness.server)
    .post(LOGIN)
    .set(headers)
    .send({ email: `nobody@${harness.domain}`, password: 'Wrong-password-1', rememberMe: false });

describe('with a minimum configured', () => {
  let harness: AuthHarness;

  beforeAll(async () => {
    harness = await harnessWith('min-app-version-set', {
      PATIENT_APP_MINIMUM_VERSION: '1.4.0',
      RATE_LIMIT_ENABLED: 'true',
      RATE_LIMIT_AUTH_MAX: String(LIMIT),
    });
  }, 90_000);

  afterAll(async () => {
    await harness?.close();
  });

  it('is on a successful response to the mobile client', async () => {
    const response = await request(harness.server).get(HEALTH).set(MOBILE);

    expect(response.status).toBe(200);
    expect(response.headers[HEADER]).toBe('1.4.0');
  });

  it.each([
    ['401, no session', 401, () => request(harness.server).get('/api/v1/me/profile').set(MOBILE)],
    ['404, no such route', 404, () => request(harness.server).get('/api/v1/no-such-route').set(MOBILE)],
    [
      '400, unreadable JSON',
      400,
      () =>
        request(harness.server).post(REFRESH).set(MOBILE).set('Content-Type', 'application/json').send('{"a":'),
    ],
    [
      '413, body too large',
      413,
      () =>
        request(harness.server)
          .post(REFRESH)
          .set(MOBILE)
          .set('Content-Type', 'application/json')
          .send(JSON.stringify({ padding: 'x'.repeat(200 * 1024) })),
    ],
  ])('is on an error response: %s', async (_name, status, send) => {
    const response = await send();

    expect(response.status).toBe(status);
    expect(response.headers[HEADER]).toBe('1.4.0');
  });

  it('is on a failed sign-in and on the 429 after it', async () => {
    for (let attempt = 0; attempt < LIMIT; attempt += 1) {
      const refused = await failedLogin(harness, MOBILE);
      expect(refused.status).toBe(401);
      expect(refused.headers[HEADER]).toBe('1.4.0');
    }

    const limited = await failedLogin(harness, MOBILE);
    expect(limited.status).toBe(429);
    expect(limited.headers[HEADER]).toBe('1.4.0');
  });

  it('is on a 304, so a revalidating app still learns the minimum', async () => {
    const first = await request(harness.server).get(HEALTH).set(MOBILE);
    const again = await request(harness.server)
      .get(HEALTH)
      .set(MOBILE)
      .set('If-None-Match', first.headers['etag'] ?? '');

    expect(again.status).toBe(304);
    expect(again.headers[HEADER]).toBe('1.4.0');
  });

  it.each([
    ['no client type', {}],
    ['another client type', { 'X-Client-Type': 'web' }],
    ['the wrong case', { 'X-Client-Type': 'Mobile' }],
  ])('is absent for a web client: %s', async (_name, headers: Record<string, string>) => {
    const ok = await request(harness.server)
      .get(HEALTH)
      .set('Origin', 'http://localhost:5173')
      .set(headers);
    const refused = await request(harness.server).get('/api/v1/me/profile').set(headers);

    expect(ok.status).toBe(200);
    expect(refused.status).toBe(401);
    expect(ok.headers).not.toHaveProperty(HEADER);
    expect(refused.headers).not.toHaveProperty(HEADER);
    expect(String(ok.headers['access-control-expose-headers']).toLowerCase()).not.toContain(HEADER);
  });
});

describe.each([
  ['unset', {}],
  ['empty', { PATIENT_APP_MINIMUM_VERSION: '' }],
])('with the minimum %s', (name, env: Record<string, string>) => {
  let harness: AuthHarness;

  beforeAll(async () => {
    harness = await harnessWith(`min-app-version-${name}`, env);
  }, 90_000);

  afterAll(async () => {
    await harness?.close();
  });

  it('sends the mobile client no header', async () => {
    const ok = await request(harness.server).get(HEALTH).set(MOBILE);
    const refused = await request(harness.server).get('/api/v1/me/profile').set(MOBILE);

    expect(ok.status).toBe(200);
    expect(refused.status).toBe(401);
    expect(ok.headers).not.toHaveProperty(HEADER);
    expect(refused.headers).not.toHaveProperty(HEADER);
  });
});

describe('with an invalid minimum', () => {
  it('main.ts exits 1 and names the variable', () => {
    const backend = resolve(__dirname, '..');
    const child = spawnSync(join(backend, 'node_modules', '.bin', 'tsx'), [join(backend, 'src', 'main.ts')], {
      cwd: backend,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, NODE_OPTIONS: '', PATIENT_APP_MINIMUM_VERSION: '1.4' },
    });

    expect(child.status).toBe(1);
    expect(child.stderr).toContain('Invalid environment configuration:');
    expect(child.stderr).toContain('PATIENT_APP_MINIMUM_VERSION — must be a version such as 1.4.0');
  }, 70_000);
});
