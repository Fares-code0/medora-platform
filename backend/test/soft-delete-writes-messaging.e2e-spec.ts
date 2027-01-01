import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * #280 — a removed message is not edited, and a read receipt does not
 * progress it.
 *
 * `message.updateMany` matched by id and conversation only, which the
 * soft-delete extension does not filter. No route removes a message today,
 * so these rows are removed directly: the property is that a removed row
 * stays exactly as it was, and answers 404 like an unknown id.
 */
let harness: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const CONV = '/api/v1/conversations';
const PASSWORD = 'Medora123!';

interface Session {
  readonly token: string;
  readonly userId: string;
}

let alice: Session;
let bob: Session;

async function signUp(local: string): Promise<Session> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  // Clinical standing at the fixture hospital (§2.6, DR-05).
  await makeClinicalDoctor(harness.prisma, email);

  const token = dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const row = await harness.prisma.db.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });

  return { token, userId: row.id };
}

const as = (session: Session) => ({ Authorization: `Bearer ${session.token}` });

async function newThread(author: Session, others: Session[], topic = 'Case review'): Promise<string> {
  const response = await request(harness.server)
    .post(CONV)
    .set(as(author))
    .send({ participantIds: others.map((s) => s.userId), topic })
    .expect(201);

  return dataOf<{ id: string }>(response).id;
}

async function send(author: Session, conversationId: string, body: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${CONV}/${conversationId}/messages`)
    .set(as(author))
    .send({ body })
    .expect(201);

  return dataOf<{ id: string }>(response).id;
}

beforeAll(async () => {
  harness = await createAuthHarness('sd-writes-messaging');
  alice = await signUp('sdw-alice');
  bob = await signUp('sdw-bob');
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.reset();
  await harness.close();
});

beforeEach(async () => {
  await harness.prisma.db.conversation.deleteMany({
    where: { participants: { some: { userId: { in: [alice.userId, bob.userId] } } } },
  });
});

describe('a removed message', () => {
  it('answers 404 to an edit and keeps its body, while a live message edits as before', async () => {
    const id = await newThread(alice, [bob]);
    const live = await send(alice, id, 'live message');
    const removed = await send(alice, id, 'removed message');

    expect(
      (
        await request(harness.server)
          .patch(`${CONV}/${id}/messages/${live}`)
          .set(as(alice))
          .send({ body: 'live message, edited' })
      ).status,
    ).toBe(200);

    await harness.prisma.message.update({ where: { id: removed }, data: { deletedAt: new Date() } });

    const edit = await request(harness.server)
      .patch(`${CONV}/${id}/messages/${removed}`)
      .set(as(alice))
      .send({ body: 'edited after removal' });
    expect(edit.status).toBe(404);

    const row = await harness.prisma.message.findUniqueOrThrow({ where: { id: removed } });
    expect(row.body).toBe('removed message');
    expect(row.editedAt).toBeNull();
    expect(await harness.prisma.messageRevision.count({ where: { messageId: removed } })).toBe(0);
  });

  it('is not given a read receipt, while the live messages around it are', async () => {
    const id = await newThread(alice, [bob]);
    const first = await send(alice, id, 'first');
    const removed = await send(alice, id, 'removed');
    const last = await send(alice, id, 'last');
    await harness.prisma.message.update({ where: { id: removed }, data: { deletedAt: new Date() } });

    const read = await request(harness.server)
      .post(`${CONV}/${id}/read`)
      .set(as(bob))
      .send({ messageId: last });
    expect(read.status).toBe(200);

    const status = async (messageId: string) =>
      (await harness.prisma.message.findUniqueOrThrow({ where: { id: messageId } })).status;
    expect(await status(first)).toBe('READ');
    expect(await status(last)).toBe('READ');
    expect(await status(removed)).not.toBe('READ');
  });
});
