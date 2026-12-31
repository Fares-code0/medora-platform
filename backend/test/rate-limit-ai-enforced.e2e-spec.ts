import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { ConfigService } from '../src/config';
import type { AppEnv } from '../src/config';
import { ESCALATION_MESSAGE } from '../src/modules/ai/services/patient-ai-red-flags';
import { AI_GATEWAY, type AiGatewayPort } from '../src/shared/ai';
import {
  MemoryRateLimiter,
  RATE_LIMITER,
  type RateLimiter,
  type RateLimitResult,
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
  tokenFromLink,
} from './support/auth-app';
import { body as mailBody } from './support/smtp-sink';

/**
 * The assistants are never served without a limit in production or staging
 * (#269, ADR-064 D16): `RATE_LIMIT_ENABLED` is **off** in every case here.
 *
 * The application boots as a test one, then its environment name is changed:
 * booting as production would need its secrets, roles and proxies. Which
 * environments boot is `env.spec.ts`; that the guards read the name on every
 * request is what makes the switch honest. The counter is a real in-memory one
 * behind the port, so an outage can be scripted. `AI_GATEWAY` is a scripted
 * fake: nothing here says anything about a real provider (none is approved).
 */

const PREFIX = '/api/v1';
const PATIENT_THREADS = `${PREFIX}/me/ai/conversations`;
const DOCTOR_THREADS = `${PREFIX}/ai/conversations`;
const PASSWORD = 'Medora123!';
const SEND_MAX = 3;
const THREAD_MAX = 2;

let calls = 0;
const fakeGateway: AiGatewayPort = {
  async *generate() {
    calls += 1;
    await Promise.resolve();
    yield { text: 'A scripted answer.' };
  },
  describe: () => ({ name: 'Fake Assistant', version: 'test', configured: true }),
};

/** `down`: neither Redis nor the memory behind it can count. */
let down = false;
let counters = new MemoryRateLimiter();
const limiter: RateLimiter = {
  hit: async (bucket, subject, windowSeconds): Promise<RateLimitResult> => {
    const hit = down ? null : await counters.hit(`${bucket}:${subject}`, windowSeconds);
    return hit === null ? { source: 'unavailable' } : { source: 'memory', hit };
  },
};

let harness: AuthHarness;
let baseEnv: ConfigService['env'];
let alice = '';
let bob = '';
let doctor = '';

function runAs(appEnv: AppEnv): void {
  Object.assign(harness.app.get(ConfigService), {
    env: {
      ...baseEnv,
      APP_ENV: appEnv,
      RATE_LIMIT_ENABLED: false,
      RATE_LIMIT_PATIENT_AI_MAX: SEND_MAX,
      RATE_LIMIT_AI_DOCTOR_MAX: SEND_MAX,
      RATE_LIMIT_PATIENT_AI_THREAD_MAX: THREAD_MAX,
      RATE_LIMIT_AI_DOCTOR_THREAD_MAX: THREAD_MAX,
    },
  });
}

async function login(email: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false })
    .expect(200);
  return dataOf<{ accessToken: string }>(response).accessToken;
}

async function patientToken(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(`${PREFIX}/auth/verify-email`)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  return login(email);
}

const create = (token: string, base: string) =>
  request(harness.server)
    .post(base)
    .set('Authorization', `Bearer ${token}`)
    .send(base === DOCTOR_THREADS ? { context: { mode: 'general' } } : {});

/** A thread opened while nothing is counted. */
async function thread(token: string, base: string): Promise<string> {
  runAs('test');
  return dataOf<{ id: string }>(await create(token, base).expect(201)).id;
}

const send = (token: string, base: string, id: string, content = 'What does a blood test measure?') =>
  request(harness.server)
    .post(`${base}/${id}/messages`)
    .set('Authorization', `Bearer ${token}`)
    .send({ content })
    .buffer(true);

async function messageCount(token: string, base: string, id: string): Promise<number> {
  const response = await request(harness.server)
    .get(`${base}/${id}`)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  return dataOf<{ messages: unknown[] }>(response).messages.length;
}

beforeAll(async () => {
  harness = await createAuthHarness('rate-limit-ai-enforced', {
    overrides: [
      { token: AI_GATEWAY, value: fakeGateway },
      { token: RATE_LIMITER, value: limiter },
    ],
  });
  baseEnv = harness.app.get(ConfigService).env;

  alice = await patientToken('ai-enforced-alice');
  bob = await patientToken('ai-enforced-bob');
  const email = testEmail('ai-enforced-doctor');
  await request(harness.server).post(`${PREFIX}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'aienforced'));
  doctor = await login(email);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.reset();
  await harness.close();
});

beforeEach(() => {
  down = false;
  counters = new MemoryRateLimiter();
  calls = 0;
});

const assistants = [
  ['patient', PATIENT_THREADS, () => alice],
  ['clinician', DOCTOR_THREADS, () => doctor],
] as const;

describe.each(['production', 'staging'] as const)('%s, with RATE_LIMIT_ENABLED off', (appEnv) => {
  it.each(assistants)('the %s send is 429 with Retry-After past its limit, before the model is called', async (_name, base, token) => {
    const id = await thread(token(), base);
    runAs(appEnv);
    for (let index = 0; index < SEND_MAX; index += 1) {
      expect((await send(token(), base, id, `Question ${String(index)}`)).status).toBe(200);
    }
    expect(calls).toBe(SEND_MAX);

    const refused = await send(token(), base, id);
    expect(refused.status).toBe(429);
    expect(errorBody(refused).code).toBe('rate_limited');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(calls).toBe(SEND_MAX);
    expect(await messageCount(token(), base, id)).toBe(SEND_MAX * 2);
  });

  it.each(assistants)('the %s send is 503 when nothing can count it, never unlimited', async (_name, base, token) => {
    const id = await thread(token(), base);
    runAs(appEnv);
    down = true;
    const refused = await send(token(), base, id);
    expect(refused.status).toBe(503);
    expect(errorBody(refused).code).toBe('rate_limit_unavailable');
    expect(calls).toBe(0);
    expect(await messageCount(token(), base, id)).toBe(0);
  });

  it.each(assistants)('creating and deleting a %s thread share one limit, and fail closed', async (_name, base, token) => {
    runAs(appEnv);
    const id = dataOf<{ id: string }>(await create(token(), base).expect(201)).id;
    await request(harness.server).delete(`${base}/${id}`).set('Authorization', `Bearer ${token()}`).expect(204);
    expect((await create(token(), base)).status).toBe(429);

    down = true;
    const refused = await create(token(), base);
    expect(refused.status).toBe(503);
    expect(errorBody(refused).code).toBe('rate_limit_unavailable');
  });

  it('counts the patient send per account: another patient at the same address is not limited', async () => {
    const [mine, theirs] = [await thread(alice, PATIENT_THREADS), await thread(bob, PATIENT_THREADS)];
    runAs(appEnv);
    for (let index = 0; index <= SEND_MAX; index += 1) await send(alice, PATIENT_THREADS, mine, `Question ${String(index)}`);
    expect((await send(alice, PATIENT_THREADS, mine)).status).toBe(429);
    expect((await send(bob, PATIENT_THREADS, theirs)).status).toBe(200);
  });

  it.each([
    ['over the limit', false],
    ['with nothing able to count', true],
  ])('a patient emergency %s still gets the fixed answer, with no model call and nothing stored', async (_name, outage) => {
    const id = await thread(alice, PATIENT_THREADS);
    runAs(appEnv);
    for (let index = 0; index < SEND_MAX; index += 1) await send(alice, PATIENT_THREADS, id, `Question ${String(index)}`);
    down = outage;
    const before = calls;

    const answered = await send(alice, PATIENT_THREADS, id, 'I have severe chest pain');
    expect(answered.status).toBe(200);
    expect(answered.text).toContain(ESCALATION_MESSAGE.en);
    expect(answered.text).toContain('"escalated":true');
    expect(calls).toBe(before);
    expect(await messageCount(alice, PATIENT_THREADS, id)).toBe(SEND_MAX * 2);

    // It is still ownership-checked: someone else's thread stays a 404.
    expect((await send(alice, PATIENT_THREADS, await thread(bob, PATIENT_THREADS), 'I have severe chest pain')).status).toBe(404);
  });
});

it('development and test keep the flag\u2019s meaning: off is not counted', async () => {
  const id = await thread(alice, PATIENT_THREADS);
  runAs('development');
  down = true;
  expect((await send(alice, PATIENT_THREADS, id)).status).toBe(200);
});
