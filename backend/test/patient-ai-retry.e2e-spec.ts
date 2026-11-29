import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PatientAiConversationRepository } from '../src/modules/ai/repositories/patient-ai-conversation.repository';
import { AI_GATEWAY, type AiDelta, type AiGatewayPort, type AiGenerationRequest } from '../src/shared/ai';
import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { body as mailBody } from './support/smtp-sink';

/**
 * Retrying a failed patient-AI turn (issue #89, audit R-22).
 *
 * The patient app retries by POSTing the same text again (the request shape
 * has no retry key). The stored history must keep one USER and one ASSISTANT
 * message, and the provider must never be sent an empty / failed turn or the
 * repeated question.
 */

let harness: AuthHarness;

const ME_AI = '/api/v1/me/ai/conversations';
const PASSWORD = 'Medora123!';

type Behaviour = 'fail' | 'ok' | 'slow' | 'slower' | 'empty';
let behaviour: Behaviour = 'ok';
let calls: AiGenerationRequest[] = [];

const fakeGateway: AiGatewayPort = {
  async *generate(req: AiGenerationRequest): AsyncIterable<AiDelta> {
    calls.push(req);
    await Promise.resolve();
    if (behaviour === 'fail') {
      yield { text: 'partial ' };
      throw new Error('provider dropped the stream');
    }
    if (behaviour === 'empty') return;
    // `slow` keeps the first send in flight so a double submit overlaps it.
    if (behaviour === 'slow') await new Promise((resolve) => setTimeout(resolve, 400));
    // `slower` outlasts an aborted waiter's whole lifetime (abort ~300 ms).
    if (behaviour === 'slower') await new Promise((resolve) => setTimeout(resolve, 1500));
    yield { text: 'A complete ' };
    yield { text: 'answer.' };
  },
  describe: () => ({ name: 'Fake', version: 'test', configured: true }),
};

interface Session {
  readonly token: string;
}

let patientA: Session;
let patientB: Session;

async function signUp(local: string): Promise<Session> {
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

  return { token: dataOf<{ accessToken: string }>(login).accessToken };
}

async function thread(token: string): Promise<string> {
  const response = await request(harness.server)
    .post(ME_AI)
    .set('Authorization', `Bearer ${token}`)
    .send({ mode: 'general' })
    .expect(201);

  return dataOf<{ id: string }>(response).id;
}

async function send(token: string, id: string, content: string): Promise<request.Response> {
  return request(harness.server)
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
}

interface StoredMessage {
  role: string;
  content: string;
  status: string;
  error: string | null;
  escalated: boolean;
}

async function history(token: string, id: string): Promise<StoredMessage[]> {
  const response = await request(harness.server)
    .get(`${ME_AI}/${id}`)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);

  return dataOf<{ messages: StoredMessage[] }>(response).messages;
}

const shape = (messages: StoredMessage[]): string[][] =>
  messages.map((m) => [m.role, m.status, m.content]);

beforeAll(async () => {
  harness = await createAuthHarness('patient-ai-retry', {
    overrides: [{ token: AI_GATEWAY, value: fakeGateway }],
  });
  patientA = await signUp('pair-a');
  patientB = await signUp('pair-b');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.reset();
  await harness.close();
});

beforeEach(() => {
  behaviour = 'ok';
  calls = [];
});

describe('retrying a failed patient-AI turn', () => {
  it('stores one question and one complete answer after fail then retry', async () => {
    const id = await thread(patientA.token);
    const question = 'What does a ferritin test measure?';

    behaviour = 'fail';
    const failed = await send(patientA.token, id, question);
    expect(failed.status).toBe(200);
    expect(String(failed.body)).toContain('"status":"error"');
    const afterFailure = await history(patientA.token, id);
    expect(afterFailure.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ]);

    behaviour = 'ok';
    calls = [];
    const retried = await send(patientA.token, id, question);
    expect(retried.status).toBe(200);
    expect(String(retried.body)).toContain('"status":"complete"');

    const stored = await history(patientA.token, id);
    expect(shape(stored)).toEqual([
      ['user', 'complete', question],
      ['assistant', 'complete', 'A complete answer.'],
    ]);
    expect(stored[1]?.error).toBeNull();

    // The provider saw the question exactly once and no failed turn.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.turns).toEqual([{ role: 'user', content: question }]);
  });

  it('keeps one pair across repeated failed retries and a double-submitted retry', async () => {
    const id = await thread(patientA.token);
    const question = 'How much water should I drink daily?';

    behaviour = 'fail';
    await send(patientA.token, id, question);
    await send(patientA.token, id, question);
    expect(await history(patientA.token, id)).toHaveLength(2);

    behaviour = 'slow';
    calls = [];
    const [one, two] = await Promise.all([
      send(patientA.token, id, question),
      send(patientA.token, id, question),
    ]);
    expect([one.status, two.status]).toEqual([200, 200]);
    // M2: the overlapping submit waits for the in-flight answer and replays
    // it; the provider is called once, and both callers receive the answer.
    expect(calls).toHaveLength(1);
    for (const response of [one, two]) {
      expect(String(response.body)).toContain('"status":"complete"');
      expect(String(response.body)).toContain('A complete ');
    }

    const stored = await history(patientA.token, id);
    expect(stored.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(stored[1]?.status).toBe('complete');
    expect(stored[1]?.content).toBe('A complete answer.');

    // A third, later submission of the same text is a genuinely new question.
    calls = [];
    await send(patientA.token, id, question);
    expect((await history(patientA.token, id)).map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
    ]);
  });

  it('never sends the provider empty, failed or duplicated turns on later questions', async () => {
    const id = await thread(patientA.token);

    behaviour = 'ok';
    await send(patientA.token, id, 'First question');

    behaviour = 'fail';
    await send(patientA.token, id, 'Second question');

    behaviour = 'ok';
    await send(patientA.token, id, 'Second question');

    calls = [];
    await send(patientA.token, id, 'Third question');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.turns).toEqual([
      { role: 'user', content: 'First question' },
      { role: 'assistant', content: 'A complete answer.' },
      { role: 'user', content: 'Second question' },
      { role: 'assistant', content: 'A complete answer.' },
      { role: 'user', content: 'Third question' },
    ]);
  });

  it('drops an abandoned failed turn (different question afterwards) from the provider context', async () => {
    const id = await thread(patientA.token);

    behaviour = 'fail';
    await send(patientA.token, id, 'Abandoned question');

    behaviour = 'ok';
    calls = [];
    await send(patientA.token, id, 'A different question');

    // The failed pair stays visible in the stored history...
    expect((await history(patientA.token, id)).map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
      ['user', 'complete'],
      ['assistant', 'complete'],
    ]);
    // ...but neither half of it reaches the provider.
    expect(calls[0]!.turns).toEqual([{ role: 'user', content: 'A different question' }]);
  });

  it('still escalates a red-flag question without calling the model, stored once', async () => {
    const id = await thread(patientA.token);
    const question = 'I have crushing chest pain right now';

    const first = await send(patientA.token, id, question);
    const second = await send(patientA.token, id, question);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(calls).toHaveLength(0);
    expect(String(first.body)).toContain('"escalated":true');

    // Two separate escalations are two separate exchanges, each complete.
    const stored = await history(patientA.token, id);
    expect(stored.map((m) => [m.role, m.escalated])).toEqual([
      ['user', false],
      ['assistant', true],
      ['user', false],
      ['assistant', true],
    ]);
  });

  it("leaves another patient's threads untouched", async () => {
    const mine = await thread(patientA.token);
    const theirs = await thread(patientB.token);
    const question = 'Same words in two threads';

    behaviour = 'fail';
    await send(patientB.token, theirs, question);
    await send(patientA.token, mine, question);

    behaviour = 'ok';
    await send(patientA.token, mine, question);

    expect(shape(await history(patientA.token, mine))).toEqual([
      ['user', 'complete', question],
      ['assistant', 'complete', 'A complete answer.'],
    ]);
    // B's failed turn was not repaired by A's retry.
    expect((await history(patientB.token, theirs)).map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ]);
    // And A cannot reach B's thread at all.
    await request(harness.server)
      .post(`${ME_AI}/${theirs}/messages`)
      .set('Authorization', `Bearer ${patientA.token}`)
      .send({ content: question })
      .expect(404);
  });
});

describe('in-flight placeholders (M2 review follow-ups)', () => {
  it('takes over a stale placeholder at once (a crash), with one provider call', async () => {
    const id = await thread(patientA.token);
    const question = 'Is it fine to take vitamin D with breakfast?';
    const old = new Date(Date.now() - 10 * 60_000);
    await harness.prisma.aiMessage.create({
      data: { conversationId: id, role: 'USER', content: question, status: 'COMPLETE', createdAt: old },
    });
    await harness.prisma.aiMessage.create({
      data: {
        conversationId: id,
        role: 'ASSISTANT',
        content: '',
        status: 'COMPLETE',
        createdAt: new Date(old.getTime() + 1),
      },
    });
    // Named already, as by the crashed first attempt (naming touches the thread).
    await harness.prisma.aiConversation.update({
      where: { id },
      data: { title: 'Vitamin D', updatedAt: old },
    });
    const started = Date.now();
    const response = await send(patientA.token, id, question);
    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(calls).toHaveLength(1);
    expect(shape(await history(patientA.token, id))).toEqual([
      ['user', 'complete', question],
      ['assistant', 'complete', 'A complete answer.'],
    ]);
  });

  it('stores an empty provider answer as a retryable error, never as the placeholder', async () => {
    const id = await thread(patientA.token);
    behaviour = 'empty';
    const response = await send(patientA.token, id, 'What is a normal resting heart rate?');
    expect(String(response.body)).toContain('"status":"error"');
    expect((await history(patientA.token, id)).map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'error'],
    ]);
  });

  it('finishes an answer once: a second writer cannot overwrite it', async () => {
    const id = await thread(patientA.token);
    await send(patientA.token, id, 'How long does a flu last?');
    const [, answer] = await harness.prisma.aiMessage.findMany({
      where: { conversationId: id },
      orderBy: [{ createdAt: 'asc' }, { role: 'asc' }],
    });
    // The semantics under test are the compare-and-set, not RLS: run as a job.
    const repo = asJob(harness.app.get(PatientAiConversationRepository));
    const row = await repo.finishMessage({
      messageId: answer!.id,
      content: '',
      status: 'STOPPED',
      error: null,
    });
    expect([row.status, row.content]).toEqual(['COMPLETE', 'A complete answer.']);
  });

  it('lets only one waiter claim a stale turn', async () => {
    const id = await thread(patientA.token);
    const old = new Date(Date.now() - 10 * 60_000);
    await harness.prisma.aiMessage.create({
      data: { conversationId: id, role: 'USER', content: 'Q', status: 'COMPLETE', createdAt: old },
    });
    const placeholder = await harness.prisma.aiMessage.create({
      data: {
        conversationId: id,
        role: 'ASSISTANT',
        content: '',
        status: 'COMPLETE',
        createdAt: new Date(old.getTime() + 1),
      },
    });
    // The semantics under test are the compare-and-set, not RLS: run as a job.
    const repo = asJob(harness.app.get(PatientAiConversationRepository));
    const claims = await Promise.all([
      repo.claimStaleTurn(id, placeholder.id, placeholder.createdAt),
      repo.claimStaleTurn(id, placeholder.id, placeholder.createdAt),
    ]);
    expect([...claims].sort()).toEqual(['claimed', 'lost']);
  });

  /** Resolves once the assistant placeholder (empty COMPLETE row) exists. */
  async function placeholderAppears(conversationId: string): Promise<Date> {
    for (let i = 0; i < 100; i += 1) {
      const row = await harness.prisma.aiMessage.findFirst({
        where: { conversationId, role: 'ASSISTANT', content: '', status: 'COMPLETE' },
      });
      if (row !== null) return row.createdAt;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('the in-flight placeholder never appeared');
  }

  it('an aborted waiter writes nothing: the original answer is stored intact, one provider call', async () => {
    const id = await thread(patientA.token);
    const question = 'Can I take ibuprofen on an empty stomach?';

    behaviour = 'slower';
    const original = send(patientA.token, id, question);
    await placeholderAppears(id);

    // The second submit is a waiter (the same question is in flight); the
    // client goes away while the original is still generating.
    const waiter = request(harness.server)
      .post(`${ME_AI}/${id}/messages`)
      .set('Authorization', `Bearer ${patientA.token}`)
      .send({ content: question });
    waiter.then(
      () => undefined,
      () => undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 300));
    waiter.abort();

    const response = await original;
    expect(response.status).toBe(200);
    expect(String(response.body)).toContain('"status":"complete"');
    // Give a (wrongly) surviving waiter time to write before asserting.
    await new Promise((resolve) => setTimeout(resolve, 600));

    expect(calls).toHaveLength(1);
    expect(shape(await history(patientA.token, id))).toEqual([
      ['user', 'complete', question],
      ['assistant', 'complete', 'A complete answer.'],
    ]);
  }, 10_000);

  it('waits for a fresh in-flight placeholder instead of taking it over, and replays its answer', async () => {
    const id = await thread(patientA.token);
    const question = 'How often should I get my blood pressure checked?';

    behaviour = 'slow';
    const original = send(patientA.token, id, question);
    const createdAt = await placeholderAppears(id);
    // The placeholder is recent, far below the 120 s stale threshold.
    expect(Date.now() - createdAt.getTime()).toBeLessThan(30_000);

    const second = await send(patientA.token, id, question);
    const first = await original;

    expect(second.status).toBe(200);
    expect(String(second.body)).toContain('"status":"complete"');
    expect(String(second.body)).toContain('A complete ');
    expect(first.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(shape(await history(patientA.token, id))).toEqual([
      ['user', 'complete', question],
      ['assistant', 'complete', 'A complete answer.'],
    ]);
  }, 10_000);
});
