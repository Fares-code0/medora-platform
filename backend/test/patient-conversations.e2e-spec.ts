import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PATIENT_REMOVAL_POLICY } from '../src/modules/patients/services/patient-removal.policy';
import { CareTeamRepository } from '../src/modules/messaging/repositories/care-team.repository';
import { ConversationRepository } from '../src/modules/messaging/repositories/conversation.repository';
import { MessageRepository } from '../src/modules/messaging/repositories/message.repository';
import { PrismaService } from '../src/shared/database';
import { RATE_LIMIT_KEY_PREFIX } from '../src/shared/rate-limit/redis-rate-limiter';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  grantPlatformAdmin,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  patientRegistrationBody,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { captureLogs } from './support/captured-logs';
import { duringNextEdit } from './support/message-edit-window';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';
import { nextCode } from './support/totp';

/**
 * #203 — messages between a patient and their care team, over HTTP.
 *
 * Two hospitals. At A: Dr Own (cares for patient 0, and for patient 3 whose
 * record has no account) and Dr Other (reaches the same charts, cares for
 * nobody here). At B: Dr Foreign, who cares for patient 1. The same file runs
 * as the owner and as the restricted runtime role.
 */
const API = '/api/v1';
const PASSWORD = 'Medora123!';
const TAG = 'PCNV';
const LIMIT = 8;
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

interface Session {
  readonly token: string;
  readonly userId: string;
  readonly email: string;
}
interface Doctor extends Session {
  readonly doctorId: string;
}
interface Thread {
  id: string;
  topic: string | null;
  hospital: { id: string; name: string } | null;
  doctor: { doctorId: string; name: string } | null;
  canReply: boolean;
  unreadCount: number;
  lastMessage: { id: string; author: string; body: string } | null;
}
interface Page {
  items: Thread[];
  totalItems: number;
  totalPages: number;
  unreadCount: number;
}
interface Message {
  id: string;
  author: string;
  body: string;
  status: string;
  editedAt: string | null;
}

let harness: AuthHarness;
let redis: Redis;
let hospitalA = '';
let hospitalB = '';
let records: PatientRecord[] = [];
let own: Doctor;
let other: Doctor;
let foreign: Doctor;
let patient: Session;
let patientOfB: Session;
let unlinked: Session;
let reception: Session;
let hospitalAdmin: Session;
let platformAdmin: Session;

const as = (session: Session) => ({ Authorization: `Bearer ${session.token}` });
const get = (session: Session, path: string, query: Record<string, string> = {}) =>
  request(harness.server).get(`${API}${path}`).query(query).set(as(session));
const post = (session: Session, path: string, body: object, key: string | null = randomUUID()) => {
  const call = request(harness.server).post(`${API}${path}`).set(as(session));
  return (key === null ? call : call.set('Idempotency-Key', key)).send(body);
};
const patch = (session: Session, path: string, body: object) =>
  request(harness.server).patch(`${API}${path}`).set(as(session)).send(body);
const remove = (session: Session, path: string) =>
  request(harness.server).delete(`${API}${path}`).set(as(session));

async function signIn(email: string): Promise<Session> {
  const token = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(`${API}/auth/login`)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  const { id } = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { token, userId: id, email };
}

async function register(local: string, body = registrationBody): Promise<string> {
  const email = testEmail(`pcnv-${local}`);
  await request(harness.server).post(`${API}/auth/register`).send(body({ email }));
  await markVerified(harness.prisma, email);
  return email;
}

async function doctorAt(local: string, hospitalId: string): Promise<Doctor> {
  const email = await register(local);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  return { ...(await signIn(email)), doctorId };
}

async function patientAccount(local: string, record?: PatientRecord): Promise<Session> {
  const email = await register(local, patientRegistrationBody);
  const session = await signIn(email);
  if (record !== undefined) await link(record, session.userId);
  return session;
}

const link = (record: PatientRecord, userId: string | null) =>
  harness.prisma.patient.update({ where: { id: record.id }, data: { userId } });

function currentCode(secret: string): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate();
}

async function admin(local: string, at: { hospitalId: string } | 'platform'): Promise<Session> {
  const email = await register(local);
  // An administrator signs in with a second factor.
  const bootstrap = await signIn(email);
  const { secret } = dataOf<{ secret: string }>(
    await post(bootstrap, '/me/2fa/setup', { password: PASSWORD }, null),
  );
  await post(bootstrap, '/me/2fa/enable', { code: currentCode(secret) }, null);
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  const user = await harness.prisma.user.update({ where: { email }, data: { roleId: role.id } });
  if (at === 'platform') await grantPlatformAdmin(harness.prisma, email);
  else {
    await harness.prisma.hospitalRoleAssignment.create({
      data: { userId: user.id, hospitalId: at.hospitalId, roleId: role.id },
    });
  }
  const { otpToken } = dataOf<{ otpToken: string }>(
    await request(harness.server).post(`${API}/auth/login`).send({ email, password: PASSWORD, rememberMe: false }),
  );
  const { accessToken } = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(`${API}/auth/otp/verify`)
      .send({ otpToken, code: nextCode(secret) }),
  );
  return { token: accessToken, userId: user.id, email };
}

async function care(doctor: Doctor, record: PatientRecord, hospitalId: string, role = 'consulting') {
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, hospitalId, endedAt: null },
    select: { id: true },
  });
  return harness.prisma.patientDoctorAssignment.create({
    data: {
      patientId: record.id,
      doctorId: doctor.doctorId,
      role,
      hospitalId,
      hospitalMedicalRecordId: await recordPatientAt(harness.prisma, record.id, hospitalId),
      doctorEmploymentId: employment.id,
    },
    select: { id: true },
  });
}

/** Puts both the relationship and the threads back to their starting point. */
async function resetThreads(): Promise<void> {
  await harness.prisma.conversation.deleteMany({
    where: { OR: [{ patient: { publicId: { startsWith: `PT-T${TAG}` } } }] },
  });
  await harness.prisma.patientDoctorAssignment.deleteMany({
    where: { patientId: { in: records.map((record) => record.id) } },
  });
  await care(own, records[0]!, hospitalA, 'primary');
  await care(foreign, records[1]!, hospitalB, 'primary');
  await care(own, records[3]!, hospitalA, 'primary');
  await link(records[0]!, patient.userId);
}

async function clearCounters(): Promise<void> {
  const keys = await redis.keys(`${RATE_LIMIT_KEY_PREFIX}patient_message:*`);
  if (keys.length > 0) await redis.del(...keys);
}

/** A thread from patient 0 to Dr Own, opened through the API. */
async function opened(body = 'Hello doctor', topic?: string): Promise<string> {
  const response = await post(patient, '/me/conversations', { doctorId: own.doctorId, body, topic });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return dataOf<{ id: string }>(response).id;
}

const thread = async (session: Session, id: string, query: Record<string, string> = {}) =>
  dataOf<{ items: Message[]; nextCursor: string | null }>(
    await get(session, `/me/conversations/${id}/messages`, query),
  );
const page = async (session: Session, query: Record<string, string> = {}) =>
  dataOf<Page>(await get(session, '/me/conversations', query));

beforeAll(async () => {
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  const mine = { RATE_LIMIT_ENABLED: 'true', RATE_LIMIT_PATIENT_MESSAGE_MAX: String(LIMIT), RATE_LIMIT_AUTH_MAX: '500' };
  const saved = Object.keys(mine).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, mine);
  try {
    harness = await createAuthHarness('patient-conversations', {
      // Off in the product (`post-563-corrections.e2e-spec.ts`); what it does is held here.
      overrides: [{ token: PATIENT_REMOVAL_POLICY, value: { available: true } }],
    });
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  hospitalA = await fixtureHospital(harness.prisma, 'pcnva');
  hospitalB = await fixtureHospital(harness.prisma, 'pcnvb');
  records = await createPatientRecords(harness.prisma, TAG, 4);
  for (const index of [0, 2, 3]) await recordPatientAt(harness.prisma, records[index]!.id, hospitalA);
  await recordPatientAt(harness.prisma, records[1]!.id, hospitalB);

  own = await doctorAt('own', hospitalA);
  other = await doctorAt('other', hospitalA);
  foreign = await doctorAt('foreign', hospitalB);
  patient = await patientAccount('patient', records[0]);
  patientOfB = await patientAccount('patient-b', records[1]);
  unlinked = await patientAccount('unlinked');
  hospitalAdmin = await admin('hadmin', { hospitalId: hospitalA });
  platformAdmin = await admin('padmin', 'platform');

  const receptionEmail = await register('reception');
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  await harness.prisma.user.update({ where: { email: receptionEmail }, data: { roleId: role.id } });
  await makeClinicalStaff(harness.prisma, receptionEmail, hospitalA);
  reception = await signIn(receptionEmail);
}, 120_000);

beforeEach(async () => {
  await clearCounters();
  await resetThreads();
});

afterAll(async () => {
  await clearCounters();
  await redis.quit();
  await harness.prisma.conversation.deleteMany({
    where: { patient: { publicId: { startsWith: `PT-T${TAG}` } } },
  });
  await harness.prisma.patientDoctorAssignment.deleteMany({
    where: { patientId: { in: records.map((record) => record.id) } },
  });
  await harness.prisma.hospitalRoleAssignment.deleteMany({ where: { userId: hospitalAdmin.userId } });
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
});

describe('who may write to whom', () => {
  it('lists the live care team only, without account ids', async () => {
    const response = await get(patient, '/me/care-team');
    expect(response.status).toBe(200);
    const { items } = dataOf<{ items: { doctorId: string; role: string; hospital: { id: string } }[] }>(response);
    expect(items).toEqual([
      expect.objectContaining({
        doctorId: own.doctorId,
        role: 'primary',
        hospital: { id: hospitalA, name: expect.any(String) as string },
      }),
    ]);
    expect(JSON.stringify(response.body)).not.toContain(own.userId);
  });

  it('opens a thread with a care team doctor, and gives every other doctor the unknown-id answer', async () => {
    const id = await opened('Hello', 'My medicine');
    const row = await harness.prisma.conversation.findUniqueOrThrow({
      where: { id },
      select: { withPatient: true, patientId: true, hospitalId: true, kind: true, participants: { select: { userId: true } } },
    });
    expect(row).toMatchObject({ withPatient: true, patientId: records[0]!.id, hospitalId: hospitalA, kind: 'DIRECT' });
    expect(row.participants.map((participant) => participant.userId).sort()).toEqual(
      [patient.userId, own.userId].sort(),
    );

    const unknown = await post(patient, '/me/conversations', { doctorId: UNKNOWN, body: 'x' });
    expect(unknown.status).toBe(404);
    for (const doctor of [other, foreign]) {
      const refused = await post(patient, '/me/conversations', { doctorId: doctor.doctorId, body: 'x' });
      expect(refused.status).toBe(404);
      expect(errorBody(refused)).toEqual(errorBody(unknown));
    }
  });

  it('gives an unlinked account empty lists and refuses to start a thread', async () => {
    expect(dataOf<{ items: unknown[] }>(await get(unlinked, '/me/care-team')).items).toEqual([]);
    expect(await page(unlinked)).toMatchObject({ items: [], totalItems: 0, unreadCount: 0 });
    const refused = await post(unlinked, '/me/conversations', { doctorId: own.doctorId, body: 'x' });
    expect(refused.status).toBe(409);
    expect(errorBody(refused).code).toBe('patient_not_linked');
  });

  it('is a patient-only surface', async () => {
    for (const session of [own, reception, hospitalAdmin, platformAdmin]) {
      const refused = await get(session, '/me/conversations');
      expect(refused.status).toBe(403);
      expect(errorBody(refused).code).toBe('patient_only');
    }
  });

  it('lets a care team doctor start one, and nobody else', async () => {
    const path = `/patients/${records[0]!.publicId}/conversations`;
    const started = await post(own, path, { body: 'How are you today?' });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const { id } = dataOf<{ id: string }>(started);
    expect((await page(patient)).items).toEqual([
      expect.objectContaining({ id, unreadCount: 1, canReply: true }),
    ]);

    // Reaches the chart, but is not on the care team.
    const colleague = await post(other, path, { body: 'x' });
    expect(colleague.status).toBe(403);
    expect(errorBody(colleague).code).toBe('care_relationship_required');

    // Another hospital's patient is the unknown patient.
    const unknown = await post(foreign, '/patients/PT-TNOBODY/conversations', { body: 'x' });
    const refused = await post(foreign, path, { body: 'x' });
    expect(refused.status).toBe(404);
    expect(errorBody(refused)).toEqual(errorBody(unknown));

    for (const session of [reception, hospitalAdmin, platformAdmin, patient]) {
      expect([403, 404]).toContain((await post(session, path, { body: 'x' })).status);
    }

    const noAccount = await post(own, `/patients/${records[3]!.publicId}/conversations`, { body: 'x' });
    expect(noAccount.status).toBe(409);
    expect(errorBody(noAccount).code).toBe('patient_account_unavailable');
  });

  it('still refuses a patient account in a thread between colleagues', async () => {
    const refused = await post(own, '/conversations', { participantIds: [patient.userId] });
    expect(refused.status).toBe(422);
  });
});

describe('reading and answering', () => {
  it('carries messages, receipts and unread counts both ways', async () => {
    const id = await opened('First');
    const inbox = dataOf<{ items: { id: string; withPatient: boolean; unreadCount: number }[] }>(
      await get(own, '/conversations'),
    );
    expect(inbox.items).toEqual([expect.objectContaining({ id, withPatient: true, unreadCount: 1 })]);

    const reply = await post(own, `/conversations/${id}/messages`, { body: 'Second' });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);

    const list = await page(patient);
    expect(list).toMatchObject({ totalItems: 1, unreadCount: 1 });
    expect(list.items[0]).toMatchObject({
      hospital: { id: hospitalA },
      doctor: { doctorId: own.doctorId },
      canReply: true,
      unreadCount: 1,
      lastMessage: { author: 'care_team', body: 'Second' },
    });

    const { items } = await thread(patient, id);
    expect(items.map((message) => [message.author, message.body])).toEqual(
      expect.arrayContaining([
        ['me', 'First'],
        ['care_team', 'Second'],
      ]),
    );
    expect(JSON.stringify(items)).not.toContain(own.userId);
    expect(JSON.stringify(items)).not.toContain(patient.userId);

    const last = items.find((message) => message.author === 'care_team')!;
    const read = await post(patient, `/me/conversations/${id}/read`, { messageId: last.id }, null);
    expect(read.status).toBe(200);
    expect((await page(patient)).unreadCount).toBe(0);
    const seen = dataOf<{ items: { id: string; status: string }[] }>(
      await get(own, `/conversations/${id}/messages`),
    );
    expect(seen.items.find((message) => message.id === last.id)?.status).toBe('read');
  });

  it('pages threads and messages', async () => {
    const id = await opened('m0');
    for (const body of ['m1', 'm2']) await post(patient, `/me/conversations/${id}/messages`, { body });
    await opened('second thread');

    const first = await page(patient, { page: '1', pageSize: '1' });
    const second = await page(patient, { page: '2', pageSize: '1' });
    expect(first).toMatchObject({ totalItems: 2, totalPages: 2 });
    expect(new Set([first.items[0]!.id, second.items[0]!.id]).size).toBe(2);

    const newest = await thread(patient, id, { pageSize: '2' });
    expect(newest.items).toHaveLength(2);
    const oldest = await thread(patient, id, { pageSize: '2', before: newest.nextCursor! });
    expect(oldest.items.map((message) => message.body)).toEqual(['m0']);
    expect(oldest.nextCursor).toBeNull();
  });

  it('edits the patient’s own message inside the window only, and never deletes', async () => {
    const id = await opened('typo');
    const mine = (await thread(patient, id)).items[0]!;
    const edited = await patch(patient, `/me/conversations/${id}/messages/${mine.id}`, { body: 'fixed' });
    expect(edited.status).toBe(200);
    expect(dataOf<Message>(edited)).toMatchObject({ body: 'fixed', editedAt: expect.any(String) as string });

    const reply = dataOf<{ id: string }>(await post(own, `/conversations/${id}/messages`, { body: 'theirs' }));
    const theirs = await patch(patient, `/me/conversations/${id}/messages/${reply.id}`, { body: 'x' });
    expect(theirs.status).toBeGreaterThanOrEqual(400);
    expect(theirs.status).toBeLessThan(500);
    expect((await patch(own, `/conversations/${id}/messages/${reply.id}`, { body: 'the doctor’s, fixed' })).status).toBe(200);

    await harness.prisma.message.update({
      where: { id: mine.id },
      data: { sentAt: new Date(Date.now() - 6 * 60_000) },
    });
    expect((await patch(patient, `/me/conversations/${id}/messages/${mine.id}`, { body: 'late' })).status).toBe(409);

    // Each side's edit keeps the text it replaced; a refused one writes nothing.
    const earlier = await harness.prisma.messageRevision.findMany({
      where: { message: { conversationId: id } },
      orderBy: { replacedAt: 'asc' },
      select: { messageId: true, body: true, replacedBy: true },
    });
    expect(earlier).toEqual([
      { messageId: mine.id, body: 'typo', replacedBy: patient.userId },
      { messageId: reply.id, body: 'theirs', replacedBy: own.userId },
    ]);

    expect((await remove(patient, `/me/conversations/${id}/messages/${mine.id}`)).status).toBe(405);
    expect((await remove(patientOfB, `/me/conversations/${id}/messages/${mine.id}`)).status).toBe(404);
  });

  it('refuses files from either side', async () => {
    const id = await opened();
    const fromPatient = await post(patient, `/me/conversations/${id}/messages`, { body: 'x', attachmentIds: [UNKNOWN] });
    const fromDoctor = await post(own, `/conversations/${id}/messages`, { body: 'x', attachmentIds: [UNKNOWN] });
    expect(fromPatient.status).toBe(422);
    expect(fromDoctor.status).toBe(422);
    expect(errorBody(fromDoctor).code).toBe('attachments_not_supported');
    expect(await harness.prisma.message.count({ where: { conversationId: id } })).toBe(1);
  });
});

describe('repeats and limits', () => {
  it('requires a key, replays the same answer, and refuses the key for another body', async () => {
    const body = { doctorId: own.doctorId, body: 'once' };
    expect((await post(patient, '/me/conversations', body, null)).status).toBe(422);

    const key = randomUUID();
    const first = await post(patient, '/me/conversations', body, key);
    const again = await post(patient, '/me/conversations', body, key);
    expect(again.status).toBe(201);
    expect(dataOf(again)).toEqual(dataOf(first));
    expect((await page(patient)).totalItems).toBe(1);

    const { id } = dataOf<{ id: string }>(first);
    const path = `/me/conversations/${id}/messages`;
    expect((await post(patient, path, { body: 'two' }, null)).status).toBe(422);
    const sendKey = randomUUID();
    const sent = await post(patient, path, { body: 'two' }, sendKey);
    const resent = await post(patient, path, { body: 'two' }, sendKey);
    expect(dataOf(resent)).toEqual(dataOf(sent));
    expect(errorBody(await post(patient, path, { body: 'three' }, sendKey)).code).toBe('idempotency_key_reused');
    expect(await harness.prisma.message.count({ where: { conversationId: id } })).toBe(2);
  });

  it('counts starting and sending together, per account', async () => {
    const id = await opened();
    for (let sent = 1; sent < LIMIT; sent += 1) {
      expect((await post(patient, `/me/conversations/${id}/messages`, { body: `n${String(sent)}` })).status).toBe(201);
    }
    const over = await post(patient, `/me/conversations/${id}/messages`, { body: 'too many' });
    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
    expect((await get(patient, `/me/conversations/${id}/messages`)).status).toBe(200);
    expect((await post(patientOfB, '/me/conversations', { doctorId: foreign.doctorId, body: 'x' })).status).toBe(201);
  });
});

describe('isolation', () => {
  it('answers every stranger exactly as for an unknown thread', async () => {
    const id = await opened('private');
    const messageId = (await thread(patient, id)).items[0]!.id;
    const calls = (session: Session, base: string, target: string) => [
      get(session, `${base}/${target}/messages`),
      post(session, `${base}/${target}/messages`, { body: 'x' }),
      patch(session, `${base}/${target}/messages/${messageId}`, { body: 'x' }),
      post(session, `${base}/${target}/read`, { messageId }, null),
    ];
    for (const [session, base, expected] of [
      [patientOfB, '/me/conversations', 404],
      [unlinked, '/me/conversations', 404],
      [other, '/conversations', 404],
      [foreign, '/conversations', 404],
      [reception, '/conversations', 404],
      [platformAdmin, '/conversations', 404],
      // No messaging route is marked `@HospitalScope()`: the guard refuses a
      // hospital administrator before any thread is looked up.
      [hospitalAdmin, '/conversations', 403],
    ] as const) {
      const real = await Promise.all(calls(session, base, id));
      const unknown = await Promise.all(calls(session, base, UNKNOWN));
      real.forEach((response, index) => {
        expect(response.status, JSON.stringify(response.body)).toBe(expected);
        expect(errorBody(response)).toEqual(errorBody(unknown[index]!));
      });
    }
    expect((await get(patient, '/me/conversations/not-an-id/messages')).status).toBe(404);
    expect(await harness.prisma.message.count({ where: { conversationId: id } })).toBe(1);
  });

  it('is found by no stranger’s list or search, and by its own two parties', async () => {
    const id = await opened('findable words', 'findable topic');
    for (const session of [other, foreign, reception, platformAdmin]) {
      for (const path of ['/conversations?q=findable', '/conversations?folder=unread', '/messages/search?q=findable']) {
        const found = await get(session, path);
        expect(found.status, path).toBe(200);
        expect(dataOf<{ items: unknown[] }>(found).items, path).toEqual([]);
      }
    }
    expect(JSON.stringify((await get(own, '/messages/search?q=findable')).body)).toContain(id);
    // The doctor answers, so the thread is in `sent` as well.
    await post(own, `/conversations/${id}/messages`, { body: 'an answer' }).expect(201);
    for (const path of ['/conversations?q=findable', '/conversations?q=TOPIC&folder=sent', '/conversations']) {
      const found = dataOf<Page>(await get(own, path));
      expect([found.items.map((item) => item.id), found.totalItems], path).toEqual([[id], 1]);
    }
    for (const session of [patientOfB, unlinked]) {
      expect((await page(session)).totalItems).toBe(0);
      // The staff routes are not a second way in for a patient, own thread or not.
      expect((await get(session, '/messages/search?q=findable')).status).toBe(403);
    }
    expect((await get(patient, `/conversations/${id}/messages`)).status).toBe(403);
    for (const path of ['/conversations?q=findable', '/messages/search?q=findable']) {
      expect((await get(hospitalAdmin, path)).status, path).toBe(403);
    }
  });

  it('takes no message of another thread in a path, a receipt or a page cursor', async () => {
    const id = await opened('first');
    const second = dataOf<{ id: string }>(
      await post(foreign, `/patients/${records[1]!.publicId}/conversations`, { body: 'for another patient' }),
    ).id;
    const elsewhere = (await thread(patientOfB, second)).items[0]!.id;
    const answers = async (messageId: string) => [
      await patch(patient, `/me/conversations/${id}/messages/${messageId}`, { body: 'x' }),
      await post(patient, `/me/conversations/${id}/read`, { messageId }, null),
      await patch(own, `/conversations/${id}/messages/${messageId}`, { body: 'x' }),
      await post(own, `/conversations/${id}/read`, { messageId }, null),
    ];
    const known = await answers(elsewhere);
    const unknown = await answers(UNKNOWN);
    known.forEach((response, index) => {
      expect(response.status).toBe(404);
      expect(errorBody(response)).toEqual(errorBody(unknown[index]!));
    });
    expect((await thread(patient, id, { before: elsewhere })).items).toEqual([]);
    expect((await thread(patient, id, { before: UNKNOWN })).items).toEqual([]);
  });

  it('never shows the patient a thread between colleagues about them', async () => {
    const internal = await post(own, '/conversations', {
      participantIds: [other.userId],
      patientId: records[0]!.id,
      topic: 'About the patient',
    });
    expect(internal.status, JSON.stringify(internal.body)).toBe(201);
    const { id } = dataOf<{ id: string }>(internal);
    // Even with a participant row, which no route can create.
    await harness.prisma.conversationParticipant.create({ data: { conversationId: id, userId: patient.userId } });
    expect((await page(patient)).totalItems).toBe(0);
    expect((await get(patient, `/me/conversations/${id}/messages`)).status).toBe(404);
  });

  it('is in the platform oversight list without its topic, and in no other', async () => {
    const id = await opened('x', 'Private topic words');
    const response = await get(platformAdmin, '/admin/conversations', { pageSize: '100' });
    expect(response.status).toBe(200);
    expect(JSON.stringify(response.body)).not.toContain('Private topic words');
    const { items } = dataOf<{ items: { id: string; topic: string | null; participantCount: number }[] }>(response);
    expect(items.find((item) => item.id === id)).toMatchObject({ topic: null, participantCount: 2 });
    for (const path of ['/admin/conversations', `/admin/conversations/${id}/content`, '/admin/message-flags']) {
      expect((await get(hospitalAdmin, path)).status, path).toBe(403);
    }
    const asked = { justificationCategory: 'safety', reason: 'Reviewing a reported safety concern', password: PASSWORD };
    expect((await post(hospitalAdmin, `/admin/conversations/${id}/access-request`, asked, null)).status).toBe(403);
    for (const session of [other, reception, own]) {
      const list = await get(session, '/admin/conversations', { pageSize: '100' });
      expect(list.status).toBe(200);
      expect(JSON.stringify(list.body)).not.toContain(id);
    }
  });

  it('is not opened by a content grant while nobody has decided that it may be (ADR-006)', async () => {
    const id = await opened('grant me not');
    const asked = await post(platformAdmin, `/admin/conversations/${id}/access-request`, {
      justificationCategory: 'safety',
      reason: 'Reviewing a reported safety concern',
      password: PASSWORD,
    }, null);
    expect(asked.status).toBe(404);

    await harness.prisma.communicationAccessRequest.create({
      data: {
        conversationId: id,
        requestedBy: platformAdmin.userId,
        justificationCategory: 'safety_flag',
        reason: 'Approved before the rule',
        status: 'approved',
        approvedBy: hospitalAdmin.userId,
        grantedAt: new Date(),
        expiresAt: new Date(Date.now() + 15 * 60_000),
        accessRef: `CAR-PCNV-${randomUUID().slice(0, 8)}`,
      },
    });
    const content = await get(platformAdmin, `/admin/conversations/${id}/content`);
    expect(content.status).toBe(403);
    expect(errorBody(content).code).toBe('grant_required');
    expect(JSON.stringify(content.body)).not.toContain('grant me not');
  });

  it('records that a conversation started, without its words', async () => {
    const id = await opened('secret words', 'secret topic');
    await expect
      .poll(() => harness.prisma.auditEvent.count({ where: { target: { contains: id } } }), { timeout: 5_000 })
      .toBe(1);
    const event = await harness.prisma.auditEvent.findFirstOrThrow({ where: { target: { contains: id } } });
    expect(event).toMatchObject({ eventType: 'conversation.start_with_care_team', hospitalId: hospitalA });
    expect(JSON.stringify(event, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))).not.toContain('secret');
  });
});

describe('the words of a conversation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('are stored in the message, with the text an edit replaced, and in the answer kept for a repeated request, and nowhere else', async () => {
    const id = await opened('marker-first-words', 'marker-topic-words');
    const answered = await post(own, `/conversations/${id}/messages`, { body: 'marker-answer-words' });
    expect(answered.status).toBe(201);
    const mine = dataOf<Message>(await post(patient, `/me/conversations/${id}/messages`, { body: 'marker-second-words' }));
    await patch(patient, `/me/conversations/${id}/messages/${mine.id}`, { body: 'marker-edited-words' }).expect(200);
    await expect
      .poll(() => harness.prisma.auditEvent.count({ where: { target: { contains: id } } }), { timeout: 5_000 })
      .toBeGreaterThan(0);

    const tables = await harness.prisma.$queryRaw<{ name: string }[]>`
      SELECT quote_ident(table_name) AS name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    const holding: string[] = [];
    for (const { name } of tables) {
      const [row] = await harness.prisma.$queryRawUnsafe<{ found: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM public.${name} t WHERE t::text LIKE '%marker-%-words%') AS found`,
      );
      if (row?.found === true) holding.push(name);
    }
    expect(holding.sort()).toEqual(['conversations', 'idempotency_records', 'message_revisions', 'messages']);

    for (const [session, path] of [
      [patient, '/notifications?pageSize=100'],
      [own, '/notifications?pageSize=100'],
      [own, '/dashboard/doctor/action-queue'],
      [hospitalAdmin, '/audit-events?pageSize=100'],
    ] as const) {
      const response = await get(session, path);
      expect(response.status, path).toBe(200);
      expect(JSON.stringify(response.body), path).not.toMatch(/marker-(first|answer|second|edited)-words/);
    }
  });

  it('are in no log line, also when sending fails', async () => {
    const lines = captureLogs();
    const id = await opened('marker-first-words', 'marker-topic-words');
    await post(patient, `/me/conversations/${id}/messages`, { body: 'marker-second-words' }).expect(201);
    await post(patientOfB, `/me/conversations/${id}/messages`, { body: 'marker-second-words' }).expect(404);
    await get(own, '/messages/search?q=marker-second-words').expect(200);
    // A real refusal of the database, with the message as its parameter.
    const { prisma } = harness;
    vi.spyOn(harness.app.get(MessageRepository), 'send').mockImplementationOnce(async (input) => {
      await prisma.message.create({ data: { conversationId: UNKNOWN, authorId: input.authorId, body: input.body } });
      throw new Error('the foreign key should have refused it');
    });
    await post(patient, `/me/conversations/${id}/messages`, { body: 'marker-second-words' }).expect(500);

    const log = lines.join('\n');
    expect(log).toContain(`/me/conversations/${id}/messages`);
    expect(log).toContain('"statusCode":500');
    expect(log).not.toMatch(/marker-(first|second|topic)-words/);
  });
});

/** Takes `messages.send` from Dr Own alone; returns the undo. */
async function withoutMessaging(): Promise<() => Promise<void>> {
  const { id: permissionId } = await harness.prisma.permission.findUniqueOrThrow({ where: { code: 'messages.send' } });
  await harness.prisma.userPermission.create({ data: { userId: own.userId, permissionId, allowed: false } });
  return async () => {
    await harness.prisma.userPermission.deleteMany({ where: { userId: own.userId } });
  };
}

/** Gives Dr Own a custom role based on doctor that holds `messages.send`; returns the undo. */
async function withCustomRole(): Promise<() => Promise<void>> {
  const doctorRole = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'doctor' } });
  const role = await harness.prisma.role.create({
    data: {
      code: `pcnv-${randomUUID().slice(0, 8)}`,
      label: 'Messaging doctor',
      isSystem: false,
      baseRoleId: doctorRole.id,
      permissions: { create: [{ permission: { connect: { code: 'messages.send' } } }] },
    },
  });
  await harness.prisma.user.update({ where: { id: own.userId }, data: { roleId: role.id } });
  return async () => {
    await harness.prisma.user.update({ where: { id: own.userId }, data: { roleId: doctorRole.id } });
    await harness.prisma.role.delete({ where: { id: role.id } });
    // A role change ends the account's sessions.
    own = { ...own, ...(await signIn(own.email)) };
  };
}

describe('the care team rule', () => {
  it('is the same in the service and in Row-Level Security', async () => {
    const repository = harness.app.get(CareTeamRepository);
    const { prisma } = harness;
    const threadId = await opened();
    const member = async () => {
      const inService = (await repository.careTeam(records[0]!.id)).some(
        (candidate) => candidate.userId === own.userId && candidate.hospitalId === hospitalA,
      );
      const [row] = await prisma.$queryRaw<{ member: boolean; open: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM app_rls_private.care_team
                        WHERE user_id = ${own.userId}::uuid AND patient_id = ${records[0]!.id}::uuid
                          AND hospital_id = ${hospitalA}::uuid) AS member,
               app_rls.care_thread_open(${threadId}::uuid) AS open`;
      return {
        inService,
        inDatabase: row?.member,
        openInService: await repository.isOpen(threadId),
        openInDatabase: row?.open,
      };
    };
    const yes = { inService: true, inDatabase: true, openInService: true, openInDatabase: true };
    const no = { inService: false, inDatabase: false, openInService: false, openInDatabase: false };
    // The permission closes the thread in both. In the database the doctor
    // stays a member, who may not write; the guard refuses them every route.
    const readOnly = { ...no, inDatabase: true };
    let undo: () => Promise<void> = () => Promise.resolve();
    const undone = () => undo();
    const doctor = { where: { id: own.doctorId } };
    const user = { where: { id: own.userId } };
    const assignment = { where: { patientId: records[0]!.id, doctorId: own.doctorId } };
    const employment = { where: { doctorId: own.doctorId, hospitalId: hospitalA } };

    expect(await member()).toEqual(yes);
    const cases: readonly [string, () => Promise<unknown>, () => Promise<unknown>, typeof yes][] = [
      ['on vacation', () => prisma.doctor.update({ ...doctor, data: { practiceStatus: 'VACATION' } }), () => prisma.doctor.update({ ...doctor, data: { practiceStatus: 'ACTIVE' } }), yes],
      ['practice suspended', () => prisma.doctor.update({ ...doctor, data: { practiceStatus: 'SUSPENDED' } }), () => prisma.doctor.update({ ...doctor, data: { practiceStatus: 'ACTIVE' } }), no],
      ['not verified', () => prisma.doctor.update({ ...doctor, data: { verificationStatus: 'PENDING' } }), () => prisma.doctor.update({ ...doctor, data: { verificationStatus: 'VERIFIED' } }), no],
      ['profile deleted', () => prisma.doctor.update({ ...doctor, data: { deletedAt: new Date() } }), () => prisma.doctor.update({ ...doctor, data: { deletedAt: null } }), no],
      ['account suspended', () => prisma.user.update({ ...user, data: { status: 'SUSPENDED' } }), () => prisma.user.update({ ...user, data: { status: 'ACTIVE' } }), no],
      ['care revoked', () => prisma.patientDoctorAssignment.updateMany({ ...assignment, data: { revokedAt: new Date() } }), () => prisma.patientDoctorAssignment.updateMany({ ...assignment, data: { revokedAt: null } }), no],
      ['employment ended', () => prisma.doctorEmployment.updateMany({ ...employment, data: { endedAt: new Date() } }), () => prisma.doctorEmployment.updateMany({ ...employment, data: { endedAt: null } }), no],
      ['hospital suspended', () => prisma.hospital.update({ where: { id: hospitalA }, data: { status: 'SUSPENDED' } }), () => prisma.hospital.update({ where: { id: hospitalA }, data: { status: 'ACTIVE' } }), no],
      ['may not use messaging', async () => (undo = await withoutMessaging()), undone, readOnly],
      ['a custom role based on doctor', async () => (undo = await withCustomRole()), undone, no],
    ];
    for (const [name, change, restore, expected] of cases) {
      await change();
      try {
        expect(await member(), name).toEqual(expected);
      } finally {
        await restore();
      }
      expect(await member(), `${name}, restored`).toEqual(yes);
    }
  });

  it.each([
    ['may not use messaging', withoutMessaging],
    ['has a custom role', withCustomRole],
  ])('a doctor who %s is not offered, and the thread is read-only for the patient', async (_name, change) => {
    const id = await opened('still readable');
    const mine = (await thread(patient, id)).items[0]!;
    const team = async () => dataOf<{ items: unknown[] }>(await get(patient, '/me/care-team')).items;
    expect(await team()).toHaveLength(1);

    const undo = await change();
    try {
      expect(await team()).toEqual([]);
      const started = await post(patient, '/me/conversations', { doctorId: own.doctorId, body: 'x' });
      expect(started.status).toBe(404);
      expect((await page(patient)).items).toEqual([
        expect.objectContaining({ id, canReply: false, doctor: expect.objectContaining({ doctorId: own.doctorId }) as object }),
      ]);
      expect((await thread(patient, id)).items.map((message) => message.body)).toEqual(['still readable']);
      for (const refused of [
        await post(patient, `/me/conversations/${id}/messages`, { body: 'x' }),
        await patch(patient, `/me/conversations/${id}/messages/${mine.id}`, { body: 'x' }),
      ]) {
        expect(refused.status).toBe(409);
        expect(errorBody(refused).code).toBe('conversation_closed');
      }
      const row = await harness.prisma.conversationParticipant.findUniqueOrThrow({
        where: { conversationId_userId: { conversationId: id, userId: own.userId } },
      });
      expect(row.unreadCount).toBe(1);
    } finally {
      await undo();
    }
    expect(await team()).toHaveLength(1);
    expect((await page(patient)).items[0]).toMatchObject({ canReply: true });
  });
});

describe('when starting and the end of the relationship overlap', () => {
  const starts = [
    ['the patient', () => post(patient, '/me/conversations', { doctorId: own.doctorId, body: 'x' })],
    ['the doctor', () => post(own, `/patients/${records[0]!.publicId}/conversations`, { body: 'x' })],
  ] as const;

  /** `before` runs after the service's own check and before the insert. */
  function betweenCheckAndInsert(before: () => Promise<unknown>) {
    const repository = harness.app.get(ConversationRepository);
    const create = repository.createCareThread.bind(repository);
    return vi.spyOn(repository, 'createCareThread').mockImplementationOnce(async (input) => {
      await before();
      // The restricted role meets the database's own refusal. The owner is not
      // subject to Row-Level Security, so its refusal is stood in for.
      const [row] = await harness.app.get(PrismaService).$queryRaw<{ active: boolean }[]>`
        SELECT row_security_active('public.messages') AS active`;
      if (row?.active === true) return create(input);
      throw new Error('refused by the database');
    });
  }

  it.each(starts)('%s gets the 409 of a closed conversation, and nothing is left behind', async (_who, start) => {
    const spy = betweenCheckAndInsert(() =>
      harness.prisma.patientDoctorAssignment.updateMany({
        where: { patientId: records[0]!.id, doctorId: own.doctorId },
        data: { revokedAt: new Date() },
      }),
    );
    try {
      const refused = await start();
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(errorBody(refused).code).toBe('conversation_closed');
      expect(await harness.prisma.conversation.count({ where: { patientId: records[0]!.id } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(starts)('%s still gets a 500 for any other failure', async (_who, start) => {
    const spy = vi
      .spyOn(harness.app.get(ConversationRepository), 'createCareThread')
      .mockRejectedValueOnce(new Error('something else'));
    try {
      expect((await start()).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('when an edit and the end of the relationship overlap', () => {
  it.each([
    ['the patient', () => patient, '/me/conversations', 409],
    // The doctor is no longer a party, so for them there is no such message.
    ['the doctor', () => own, '/conversations', 404],
  ] as const)('%s does not change a message of a closed conversation', async (_who, session, base, expected) => {
    const id = await opened('as it was');
    await post(own, `/conversations/${id}/messages`, { body: 'as it was' }).expect(201);
    const mine = (await thread(patient, id)).items.find(
      (message) => (message.author === 'me') === (base === '/me/conversations'),
    )!;
    const repository = harness.app.get(MessageRepository);
    const edit = repository.edit.bind(repository);
    const spy = vi.spyOn(repository, 'edit').mockImplementationOnce(async (input) => {
      await harness.prisma.patientDoctorAssignment.updateMany({
        where: { patientId: records[0]!.id, doctorId: own.doctorId },
        data: { revokedAt: new Date() },
      });
      const [row] = await harness.app.get(PrismaService).$queryRaw<{ active: boolean }[]>`
        SELECT row_security_active('public.messages') AS active`;
      if (row?.active === true) return edit(input);
      // The owner is not subject to Row-Level Security; stand in for its answers.
      if (expected === 404) return 0;
      throw new Error('refused by the database');
    });
    try {
      const refused = await patch(session(), `${base}/${id}/messages/${mine.id}`, { body: 'changed' });
      expect(refused.status, JSON.stringify(refused.body)).toBe(expected);
      const stored = await harness.prisma.message.findUniqueOrThrow({ where: { id: mine.id } });
      expect(stored.body).toBe('as it was');
      expect(await harness.prisma.messageRevision.count({ where: { messageId: mine.id } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    ['the patient', 'before the insert', () => patient, '/me/conversations', 409],
    ['the doctor', 'after the insert', () => own, '/conversations', 404],
  ] as const)('%s, %s of the earlier text: nothing is written', async (_who, moment, session, base, expected) => {
    const id = await opened('as it was');
    await post(own, `/conversations/${id}/messages`, { body: 'as it was' }).expect(201);
    const mine = (await thread(patient, id)).items.find(
      (message) => (message.author === 'me') === (base === '/me/conversations'),
    )!;
    duringNextEdit(harness.app, moment, () =>
      harness.prisma.patientDoctorAssignment.updateMany({
        where: { patientId: records[0]!.id, doctorId: own.doctorId },
        data: { revokedAt: new Date() },
      }),
    );
    try {
      const refused = await patch(session(), `${base}/${id}/messages/${mine.id}`, { body: 'changed' });
      expect(refused.status, JSON.stringify(refused.body)).toBe(expected);
    } finally {
      vi.restoreAllMocks();
    }
    expect(await harness.prisma.message.findUniqueOrThrow({ where: { id: mine.id } })).toMatchObject({ body: 'as it was', editedAt: null });
    expect(await harness.prisma.messageRevision.count({ where: { messageId: mine.id } })).toBe(0);
  });
});

describe('when the relationship ends', () => {
  it('patient record removed: the thread is gone for the doctor, and for the patient', async () => {
    const id = await opened('closing the record');
    const record = { where: { id: records[0]!.id } };
    await harness.prisma.patient.update({ ...record, data: { deletedAt: new Date() } });
    try {
      expect((await get(own, `/conversations/${id}/messages`)).status).toBe(404);
      expect((await post(own, `/conversations/${id}/messages`, { body: 'x' })).status).toBe(404);
      for (const path of ['/conversations', '/conversations?folder=unread', '/conversations?q=closing']) {
        expect(dataOf<Page>(await get(own, path)), path).toMatchObject({ items: [], totalItems: 0 });
      }
      expect(dataOf<{ items: unknown[] }>(await get(own, '/messages/search?q=closing')).items).toEqual([]);
      expect(await harness.app.get(CareTeamRepository).careTeam(records[0]!.id)).toEqual([]);
      expect((await get(patient, `/me/conversations/${id}/messages`)).status).toBe(404);
      expect((await page(patient)).totalItems).toBe(0);
    } finally {
      await harness.prisma.patient.update({ ...record, data: { deletedAt: null } });
    }
    expect((await get(own, `/conversations/${id}/messages`)).status).toBe(200);
  });

  async function expectClosed(id: string): Promise<void> {
    const item = (await page(patient)).items.find((candidate) => candidate.id === id);
    expect(item).toMatchObject({ canReply: false });
    const history = await thread(patient, id);
    expect(history.items.length).toBeGreaterThan(0);
    const mine = history.items.find((message) => message.author === 'me')!;
    for (const refused of [
      await post(patient, `/me/conversations/${id}/messages`, { body: 'x' }),
      await patch(patient, `/me/conversations/${id}/messages/${mine.id}`, { body: 'x' }),
    ]) {
      expect(refused.status).toBe(409);
      expect(errorBody(refused).code).toBe('conversation_closed');
    }

    const doctor = await signIn(own.email);
    expect((await get(doctor, `/conversations/${id}/messages`)).status).toBe(404);
    expect((await post(doctor, `/conversations/${id}/messages`, { body: 'x' })).status).toBe(404);
    expect(dataOf<{ items: unknown[] }>(await get(doctor, '/conversations')).items).toEqual([]);
    expect(dataOf<{ items: unknown[] }>(await get(doctor, '/messages/search', { q: 'closing' })).items).toEqual([]);
  }

  it('revoked care: closed for both, history kept for the patient', async () => {
    const id = await opened('closing one');
    await harness.prisma.conversation.update({
      where: { id },
      data: { lastActivityAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });
    const owed = async () => {
      const response = await get(await signIn(own.email), '/dashboard/doctor/action-queue');
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return JSON.stringify(response.body).includes(id);
    };
    expect(await owed()).toBe(true);
    await harness.prisma.patientDoctorAssignment.updateMany({
      where: { patientId: records[0]!.id, doctorId: own.doctorId },
      data: { revokedAt: new Date() },
    });
    expect(await owed()).toBe(false);
    await expectClosed(id);
    expect((await post(patient, '/me/conversations', { doctorId: own.doctorId, body: 'x' })).status).toBe(404);
  });

  it('transfer to the other hospital: the thread does not follow the doctor', async () => {
    const id = await opened('closing two');
    const moved = await post(platformAdmin, `/doctors/${own.doctorId}/transfer`, {
      toHospitalId: hospitalB,
      reason: 'Moved to the other hospital',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    try {
      await expectClosed(id);
      const row = await harness.prisma.conversationParticipant.findUniqueOrThrow({
        where: { conversationId_userId: { conversationId: id, userId: own.userId } },
      });
      expect(row).toMatchObject({ unreadCount: 0 });
    } finally {
      await harness.prisma.patientDoctorAssignment.deleteMany({ where: { doctorId: own.doctorId } });
      await harness.prisma.doctorEmployment.deleteMany({ where: { doctorId: own.doctorId, hospitalId: hospitalB } });
      await harness.prisma.doctorEmployment.updateMany({
        where: { doctorId: own.doctorId, hospitalId: hospitalA },
        data: { endedAt: null },
      });
      own = { ...own, ...(await signIn(own.email)) };
    }
  });

  it('employment ended by the hospital: the unread count leaves the doctor’s badge', async () => {
    const id = await opened('closing three');
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId: own.doctorId, endedAt: null },
    });
    const ended = await post(
      hospitalAdmin,
      `/hospitals/${hospitalA}/doctor-employments/${employment.id}/end`,
      { reason: 'Left the hospital' },
    );
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    try {
      const row = await harness.prisma.conversationParticipant.findUniqueOrThrow({
        where: { conversationId_userId: { conversationId: id, userId: own.userId } },
      });
      expect(row).toMatchObject({ unreadCount: 0 });
      expect((await page(patient)).items[0]).toMatchObject({ canReply: false });
    } finally {
      await harness.prisma.patientDoctorAssignment.deleteMany({ where: { doctorId: own.doctorId } });
      await harness.prisma.doctorEmployment.update({ where: { id: employment.id }, data: { endedAt: null } });
      own = { ...own, ...(await signIn(own.email)) };
    }
  });

  it('patient record removed by the doctor: the unread count leaves the doctor’s badge', async () => {
    const id = await opened('closing four');
    const { publicId } = await harness.prisma.patient.findUniqueOrThrow({
      where: { id: records[0]!.id },
      select: { publicId: true },
    });
    const unread = () =>
      harness.prisma.conversationParticipant.findUniqueOrThrow({
        where: { conversationId_userId: { conversationId: id, userId: own.userId } },
        select: { unreadCount: true },
      });
    const badge = async () =>
      dataOf<{ messages: number }>(await get(own, '/notifications/badge-counts')).messages;
    expect(await unread()).toEqual({ unreadCount: 1 });
    // Read once, so that the count is in the cache.
    const before = await badge();
    expect(before).toBeGreaterThan(0);
    try {
      expect((await remove(own, `/patients/${publicId}`)).status).toBe(204);
      expect(await unread()).toEqual({ unreadCount: 0 });
      expect(await badge()).toBe(before - 1);
    } finally {
      const mine = { patientId: records[0]!.id, hospitalId: hospitalA };
      await harness.prisma.hospitalMedicalRecord.updateMany({ where: mine, data: { deletedAt: null } });
      await harness.prisma.hospitalPatientState.updateMany({ where: mine, data: { status: 'ACTIVE' } });
    }
  });

  it('account unlinked: the thread leaves the action queue of the doctor, who can no longer answer', async () => {
    const id = await opened('closing queue');
    await harness.prisma.conversation.update({
      where: { id },
      data: { lastActivityAt: new Date(Date.now() - 30 * 3_600_000) },
    });
    const waiting = async (): Promise<number> =>
      dataOf<{ counts: { staleMessages: number } }>(await get(own, '/dashboard/doctor/action-queue')).counts
        .staleMessages;
    const before = await waiting();
    expect(before).toBeGreaterThan(0);
    await link(records[0]!, null);
    try {
      expect(await waiting()).toBe(before - 1);
    } finally {
      await link(records[0]!, patient.userId);
      await harness.prisma.conversation.delete({ where: { id } });
    }
  });

  it('account unlinked: that account sees nothing, and the next account does not inherit it', async () => {
    const id = await opened('closing four');
    await post(own, `/conversations/${id}/messages`, { body: 'answer' });
    const unlinking = await request(harness.server)
      .delete(`${API}/patients/${records[0]!.publicId}/account-link`)
      .set(as(hospitalAdmin))
      .send({ reason: 'Wrong person' });
    expect(unlinking.status, JSON.stringify(unlinking.body)).toBeLessThan(300);
    try {
      const former = await signIn(patient.email);
      expect((await page(former)).totalItems).toBe(0);
      expect((await get(former, `/me/conversations/${id}/messages`)).status).toBe(404);
      const row = await harness.prisma.conversationParticipant.findUniqueOrThrow({
        where: { conversationId_userId: { conversationId: id, userId: patient.userId } },
      });
      expect(row.unreadCount).toBe(0);

      const closed = await post(own, `/conversations/${id}/messages`, { body: 'x' });
      expect(closed.status).toBe(409);
      expect(errorBody(closed).code).toBe('conversation_closed');

      await link(records[0]!, unlinked.userId);
      expect((await page(unlinked)).totalItems).toBe(0);
      expect((await get(unlinked, `/me/conversations/${id}/messages`)).status).toBe(404);
    } finally {
      await link(records[0]!, null);
      patient = await signIn(patient.email);
    }
  });
});
