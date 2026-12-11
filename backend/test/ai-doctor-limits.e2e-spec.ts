import { request as httpRequest, type ClientRequest, type Server } from 'node:http';

import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  AI_GATEWAY,
  type AiDelta,
  type AiGatewayPort,
  type AiGenerationRequest,
} from '../src/shared/ai';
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
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * The doctor assistant's send limits over HTTP (traceability M-8):
 *
 * - the per-user `ai_doctor` rate-limit bucket on
 *   `POST /ai/conversations/:id/messages` — 429 + Retry-After past the max,
 *   another doctor from the same address unaffected;
 * - the per-account concurrent-generation guard — a second stream while the
 *   first is open is 429 before anything is written, and the slot is freed
 *   when the first client goes away.
 *
 * Enables the limit for its own application only (see `rate-limit.e2e-spec.ts`
 * for why), and signs in from its own forwarded address so the shared
 * 127.0.0.1 `auth` counter other suites assert on is not spent.
 *
 * `AI_GATEWAY` is a scripted fake: nothing here is evidence about a real
 * provider (none is approved).
 */

const PREFIX = '/api/v1';
const CONVERSATIONS = `${PREFIX}/ai/conversations`;
const OWN_ADDRESS = '198.51.100.88';
const PASSWORD = 'Medora123!';
const LIMIT = 2;
const OWN_COUNTERS = `${RATE_LIMIT_KEY_PREFIX}ai_doctor:*`;

/** `stream` answers at once; `hold` sends one delta and waits for the client to leave. */
let mode: 'stream' | 'hold' = 'stream';
let calls = 0;

const fakeGateway: AiGatewayPort = {
  async *generate(_request: AiGenerationRequest, signal?: AbortSignal): AsyncIterable<AiDelta> {
    calls += 1;
    yield { text: 'Hello' };
    if (mode === 'stream') return;
    await new Promise<void>((resolve) => {
      if (signal?.aborted === true) resolve();
      signal?.addEventListener('abort', () => {
        resolve();
      });
    });
  },
  describe: () => ({ name: 'Fake Assistant', version: 'test', configured: true }),
};

let harness: AuthHarness;
let redis: Redis;
let port = 0;
let alice = '';
let bob = '';

async function doctorToken(local: string, hospital: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, hospital));
  const login = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(login).accessToken;
}

async function thread(token: string): Promise<string> {
  const response = await request(harness.server)
    .post(CONVERSATIONS)
    .set('Authorization', `Bearer ${token}`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send({ context: { mode: 'general' } })
    .expect(201);
  return dataOf<{ id: string }>(response).id;
}

const send = (token: string, conversationId: string) =>
  request(harness.server)
    .post(`${CONVERSATIONS}/${conversationId}/messages`)
    .set('Authorization', `Bearer ${token}`)
    .set('X-Forwarded-For', OWN_ADDRESS)
    .send({ content: 'What should I watch for?' });

/** Opens a stream and resolves once its first chunk has arrived; the caller hangs up. */
function openStream(token: string, conversationId: string): Promise<ClientRequest> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ content: 'A long question' });
    let streamed = false;
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: `${CONVERSATIONS}/${conversationId}/messages`,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Authorization: `Bearer ${token}`,
          'X-Forwarded-For': OWN_ADDRESS,
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`stream answered ${String(res.statusCode)}`));
          return;
        }
        res.once('data', () => {
          streamed = true;
          resolve(req);
        });
      },
    );
    req.on('error', (cause) => {
      if (!streamed) reject(cause);
    });
    req.setTimeout(5_000, () => {
      req.destroy();
      reject(new Error('the stream never produced a chunk'));
    });
    req.end(payload);
  });
}

async function eventually(check: () => Promise<boolean>, attempts = 80): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('condition never held');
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
  const names = [
    'RATE_LIMIT_ENABLED',
    'RATE_LIMIT_AI_DOCTOR_MAX',
    'AI_DOCTOR_MAX_CONCURRENT_GENERATIONS',
    'TRUST_PROXY',
  ] as const;
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env['RATE_LIMIT_ENABLED'] = 'true';
  process.env['RATE_LIMIT_AI_DOCTOR_MAX'] = String(LIMIT);
  process.env['AI_DOCTOR_MAX_CONCURRENT_GENERATIONS'] = '1';
  process.env['TRUST_PROXY'] = 'loopback';
  try {
    harness = await createAuthHarness('ai-doctor-limits', {
      overrides: [{ token: AI_GATEWAY, value: fakeGateway }],
    });
  } finally {
    for (const name of names) restore(name, saved[name]);
  }

  const limiter = harness.app.get<unknown>(RATE_LIMITER);
  if (!(limiter instanceof ResilientRateLimiter) || !(limiter.redis instanceof RedisRateLimiter)) {
    throw new Error('fixture: RATE_LIMIT_ENABLED did not take effect for this application');
  }
  await limiter.redis.ready();

  // The concurrency case drives a raw socket, which needs a bound address
  // (the harness may already have bound one).
  const server: Server = harness.server;
  if (!server.listening) {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
  }
  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : 0;

  // This file's own fixture hospital rather than the shared `a`: a suite
  // that changes its hospital's status takes standing (and every `@Can`)
  // from all doctors employed there (#257).
  alice = await doctorToken('ai-limit-alice', 'ailimits');
  bob = await doctorToken('ai-limit-bob', 'ailimits');
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;
  await clearCounters();
  await redis.quit();
  // Threads cascade with their owner (`ai_conversations.owner_id`).
  await harness.reset();
  await harness.close();
});

beforeEach(async () => {
  mode = 'stream';
  await clearCounters();
});

describe('ai_doctor, per authenticated clinician (M-8)', () => {
  it('answers 429 with Retry-After past the limit, before generating; another doctor is not throttled', async () => {
    const conversationId = await thread(alice);
    for (let index = 0; index < LIMIT; index += 1) {
      expect((await send(alice, conversationId)).status).toBe(200);
    }
    const before = calls;
    const throttled = await send(alice, conversationId);
    expect(throttled.status).toBe(429);
    expect(Number(throttled.headers['retry-after'])).toBeGreaterThan(0);
    expect(errorBody(throttled).code).toBe('rate_limited');
    expect(calls).toBe(before);

    // Same address, another account: its own counter.
    expect((await send(bob, await thread(bob))).status).toBe(200);
  });

  it('does not charge a request refused for authentication', async () => {
    for (let index = 0; index < LIMIT + 2; index += 1) {
      expect((await send('not-a-token', 'nope')).status).toBe(401);
    }
  });
});

describe('the per-account concurrent-generation guard (M-8)', () => {
  it('refuses a second stream while the first is open, writes nothing for it, and frees the slot on disconnect', async () => {
    mode = 'hold';
    const first = await thread(alice);
    const second = await thread(alice);

    const open = await openStream(alice, first);
    try {
      const refused = await send(alice, second);
      expect(refused.status).toBe(429);
      expect(errorBody(refused).code).toBe('rate_limited');
      expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

      // Nothing was persisted for the refused send.
      const detail = await request(harness.server)
        .get(`${CONVERSATIONS}/${second}`)
        .set('Authorization', `Bearer ${alice}`)
        .expect(200);
      expect(dataOf<{ messages: unknown[] }>(detail).messages).toEqual([]);

      // Another doctor is not limited by Alice's open stream.
      mode = 'stream';
      expect((await send(bob, await thread(bob))).status).toBe(200);
    } finally {
      open.destroy();
    }

    // The client went away: the first stream is stored `stopped` and the slot is free.
    await eventually(async () => {
      const detail = await request(harness.server)
        .get(`${CONVERSATIONS}/${first}`)
        .set('Authorization', `Bearer ${alice}`);
      const messages = dataOf<{ messages: { role: string; status: string }[] }>(detail).messages;
      return messages.some(
        (message) => message.role === 'assistant' && message.status === 'stopped',
      );
    });
    await clearCounters();
    mode = 'stream';
    await eventually(async () => (await send(alice, second)).status === 200);
  });
});
