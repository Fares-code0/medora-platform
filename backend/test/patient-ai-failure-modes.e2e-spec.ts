import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  AI_GATEWAY,
  AiGatewayError,
  type AiDelta,
  type AiGatewayPort,
  type AiGenerationRequest,
} from '../src/shared/ai';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { body as mailBody } from './support/smtp-sink';

/**
 * Failure modes of the patient assistant's send route (#269 hardening).
 *
 * Only the gateway's typed failures that the route can already see are used
 * (`AiGatewayError`: `timeout`, `circuit_open`), plus a client that hangs up
 * mid-stream. The fake gateway stands in for the resilience decorator's
 * output; its own timeout, retry and breaker logic is `resilient-ai-gateway.spec.ts`.
 * No provider, SDK or model is involved.
 */

type Behaviour = 'ok' | 'timeout' | 'circuit_open' | 'hang';
let behaviour: Behaviour = 'ok';
let calls = 0;

const fakeGateway: AiGatewayPort = {
  async *generate(_req: AiGenerationRequest, signal?: AbortSignal): AsyncIterable<AiDelta> {
    calls += 1;
    await Promise.resolve();
    if (behaviour === 'circuit_open') throw new AiGatewayError('circuit_open');
    if (behaviour === 'timeout') throw new AiGatewayError('timeout');
    yield { text: 'first ' };
    if (behaviour === 'hang') {
      // Waits for the caller to go away, as a stalled provider stream would.
      await new Promise<void>((resolve) => {
        if (signal?.aborted === true) resolve();
        signal?.addEventListener('abort', () => {
          resolve();
        });
      });
      return;
    }
    yield { text: 'answer.' };
  },
  describe: () => ({ name: 'Fake', version: 'test', configured: true }),
};

const ME_AI = '/api/v1/me/ai/conversations';
const PASSWORD = 'Medora123!';

let harness: AuthHarness;
let token = '';

interface StoredMessage {
  role: string;
  content: string;
  status: string;
  error: string | null;
}

async function signUp(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server)
    .post('/api/v1/auth/register')
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post('/api/v1/auth/verify-email')
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD })
    .expect(200);
  return dataOf<{ accessToken: string }>(login).accessToken;
}

async function newThread(): Promise<string> {
  const response = await request(harness.server)
    .post(ME_AI)
    .set('Authorization', `Bearer ${token}`)
    .send({ mode: 'general' })
    .expect(201);
  return dataOf<{ id: string }>(response).id;
}

async function send(id: string, content: string): Promise<{ status: number; raw: string }> {
  const response = await request(harness.server)
    .post(`${ME_AI}/${id}/messages`)
    .set('Authorization', `Bearer ${token}`)
    .send({ content })
    .buffer(true)
    .parse((res, callback) => {
      let raw = '';
      res.on('data', (chunk: Buffer) => {
        raw += chunk.toString('utf8');
      });
      res.on('end', () => {
        callback(null, raw);
      });
    });
  return { status: response.status, raw: String(response.body ?? '') };
}

async function history(id: string): Promise<StoredMessage[]> {
  const response = await request(harness.server)
    .get(`${ME_AI}/${id}`)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  return dataOf<{ messages: StoredMessage[] }>(response).messages;
}

function doneFrame(raw: string): Record<string, unknown> {
  const block = raw.split('\n\n').find((part) => part.startsWith('event: done'));
  return JSON.parse(/data: (.+)/.exec(block ?? '')?.[1] ?? '{}') as Record<string, unknown>;
}

async function eventually<T>(check: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      return await check();
    } catch (cause) {
      if (Date.now() > deadline) throw cause;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

beforeAll(async () => {
  harness = await createAuthHarness('patient-ai-failure', {
    overrides: [{ token: AI_GATEWAY, value: fakeGateway }],
  });
  token = await signUp('paif-a');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.reset();
  await harness.close();
});

beforeEach(() => {
  behaviour = 'ok';
  calls = 0;
});

describe('patient assistant send: gateway failures reach the patient safely', () => {
  it.each([
    ['timeout', 'The assistant took too long to answer. Try again.'],
    ['circuit_open', 'The assistant is temporarily unavailable. Try again shortly.'],
  ] as const)('a %s is stored as a retryable error with the fixed sentence', async (kind, sentence) => {
    const id = await newThread();
    behaviour = kind;

    const { status, raw } = await send(id, 'What does a blood test measure?');
    expect(status).toBe(200);
    const done = doneFrame(raw);
    expect(done['status']).toBe('error');
    expect(done['error']).toBe(sentence);

    const messages = await history(id);
    expect(messages.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ]);
    expect(messages[1]?.error).toBe(sentence);

    // The next send of the same question recovers once the provider does.
    behaviour = 'ok';
    const retry = await send(id, 'What does a blood test measure?');
    expect(doneFrame(retry.raw)['status']).toBe('complete');
    expect((await history(id)).map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'complete'],
    ]);
  });

  it('a client that hangs up mid-stream leaves a stopped answer with the partial text', async () => {
    const id = await newThread();
    behaviour = 'hang';

    // The harness already listens on an ephemeral port.
    {
      const port = (harness.server.address() as AddressInfo).port;
      await new Promise<void>((resolve, reject) => {
        const payload = JSON.stringify({ content: 'A long question' });
        let streamed = false;
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port,
            method: 'POST',
            path: `${ME_AI}/${id}/messages`,
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(payload),
              Authorization: `Bearer ${token}`,
            },
          },
          (res) => {
            res.on('data', () => {
              streamed = true;
              req.destroy();
              resolve();
            });
          },
        );
        req.on('error', (cause) => {
          if (streamed) resolve();
          else reject(cause);
        });
        req.setTimeout(5_000, () => {
          req.destroy();
          reject(new Error('the stream never produced a chunk'));
        });
        req.write(payload);
        req.end();
      });

      const answer = await eventually(async () => {
        const messages = await history(id);
        expect(messages).toHaveLength(2);
        expect(messages[1]?.status).toBe('stopped');
        return messages[1];
      });
      expect(answer?.content).toContain('first');
      expect(calls).toBe(1);
    }
  });
});
