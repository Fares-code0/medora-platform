/**
 * The clinician assistant and the hospital boundary (#143; AI_CHECKLIST.md
 * F1, C1, T1, T6, T10; OD-12).
 *
 * Two halves. A stored thread bound to a patient belongs to the hospital the
 * patient was reached at, and its owner finds it only while working there; a
 * thread bound to nobody follows its owner. And what a doctor's request sends
 * the provider is built from their own hospital only, whatever the patient
 * holds elsewhere.
 *
 * Fixture: hospitals A and B; doctors `a` and `mover` at A, `b` at B,
 * `unemployed` with no employment. `shared` is recorded at both hospitals,
 * with a record, a lab order and a prescription at each; `onlyAtB` is
 * recorded at B alone. The mover's tests run in order: each one starts where
 * the previous one left the doctor employed.
 */

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { HospitalStaffingRepository } from '../src/modules/hospitals/repositories/hospital-staffing.repository';
import { AiConversationRepository } from '../src/modules/ai/repositories/ai-conversation.repository';
import { AI_GATEWAY, type AiDelta, type AiGatewayPort, type AiGenerationRequest } from '../src/shared/ai';
import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as as bearer, PASSWORD, seedAdminToken } from './support/hospital-admin-fixture';
import { orderTest, seedPatient } from './support/lab-fixture';

const THREADS = '/api/v1/ai/conversations';

let calls: AiGenerationRequest[] = [];
const fakeGateway: AiGatewayPort = {
  async *generate(req: AiGenerationRequest): AsyncIterable<AiDelta> {
    calls.push(req);
    await Promise.resolve();
    yield { text: 'Noted.' };
  },
  describe: () => ({ name: 'Fake', version: 'test', configured: true }),
};

interface Chart {
  readonly record: string;
  readonly lab: string;
  readonly prescription: string;
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
const tokens: Record<string, string> = {};
let adminB = '';
let shared: { id: string; name: string; mrn: string };
let onlyAtB: { id: string; name: string; mrn: string };
let atA: Chart;
let atB: Chart;

const as = (who: string) => bearer(tokens[who] ?? '');
const idOf = (response: request.Response): string => dataOf<{ id: string }>(response).id;

async function login(who: string): Promise<void> {
  const response = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email: testEmail(who), password: PASSWORD, rememberMe: false });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  tokens[who] = dataOf<{ accessToken: string }>(response).accessToken;
}

async function doctor(who: string, hospitalId: string | null): Promise<void> {
  const email = testEmail(who);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email })).expect(201);
  await markVerified(harness.prisma, email);
  if (hospitalId !== null) await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await login(who);
}

/** A record, a lab order and a prescription, written through the API; `label` marks every free text. */
async function chartOf(who: string, patientId: string, label: string, medication: string): Promise<Chart> {
  const record = await request(harness.server)
    .post('/api/v1/medical-records')
    .set(as(who))
    .send({
      patientId,
      visitDate: '2026-09-10T09:00:00.000Z',
      visitType: 'Consultation',
      priority: 'normal',
      chiefComplaint: `${label} complaint`,
      historyOfPresentIllness: `${label} history`,
      physicalExamination: `${label} examination`,
    });
  expect(record.status, JSON.stringify(record.body)).toBe(201);

  const lab = await orderTest(harness, tokens[who] ?? '', patientId, {
    clinicalIndication: `${label} indication for this test order.`,
  });

  const drug = await harness.prisma.medication.findFirstOrThrow({
    where: { name: medication },
    select: { id: true, frequencies: true, strengths: { select: { strength: true }, orderBy: { position: 'asc' } } },
  });
  const strength = drug.strengths[0]?.strength;
  const prescription = await request(harness.server)
    .post('/api/v1/prescriptions')
    .set(as(who))
    .send({
      patientId,
      medicationId: drug.id,
      strength,
      dosage: strength,
      frequency: drug.frequencies[0],
      durationDays: 7,
      quantity: 7,
      refillsAllowed: 0,
      instructions: `${label} instructions`,
    });
  expect(prescription.status, JSON.stringify(prescription.body)).toBe(201);

  return { record: idOf(record), lab: lab.id, prescription: idOf(prescription) };
}

const open = (who: string, context: Record<string, unknown>) =>
  request(harness.server).post(THREADS).set(as(who)).send({ context });

async function thread(who: string, context: Record<string, unknown>): Promise<string> {
  const response = await open(who, context);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return idOf(response);
}

const send = (who: string, threadId: string, content: string) =>
  request(harness.server).post(`${THREADS}/${threadId}/messages`).set(as(who)).send({ content });

const detail = (who: string, threadId: string) =>
  request(harness.server).get(`${THREADS}/${threadId}`).set(as(who));

const rate = (who: string, messageId: string) =>
  request(harness.server).post(`/api/v1/ai/messages/${messageId}/feedback`).set(as(who)).send({ rating: 'up' });

async function listed(who: string, query = ''): Promise<string[]> {
  const response = await request(harness.server).get(`${THREADS}${query}`).set(as(who)).expect(200);
  return dataOf<{ id: string }[]>(response).map((row) => row.id);
}

async function answerIn(threadId: string): Promise<string> {
  const row = await harness.prisma.aiMessage.findFirstOrThrow({
    where: { conversationId: threadId, role: 'ASSISTANT' },
    select: { id: true },
  });
  return row.id;
}

/** The administrative act that moves a doctor; it revokes their sessions, so they sign in again. */
async function transfer(who: string, toHospitalId: string): Promise<void> {
  const row = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { is: { email: testEmail(who) } } },
    select: { id: true, userId: true },
  });
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: row.id, endedAt: null },
    select: { id: true, hospitalId: true },
  });
  await asJob(harness.app.get(HospitalStaffingRepository)).transfer({
    from: { ...employment, doctorId: row.id, endedAt: null, userId: row.userId },
    toHospitalId,
    departmentId: undefined,
    actorId: row.userId,
    audit: () => Promise.resolve(),
  });
  await login(who);
}

beforeAll(async () => {
  harness = await createAuthHarness('ai-isolation', { overrides: [{ token: AI_GATEWAY, value: fakeGateway }] });
  hospitalA = await fixtureHospital(harness.prisma, 'ai_iso_a');
  hospitalB = await fixtureHospital(harness.prisma, 'ai_iso_b');
  await doctor('ai-iso-a', hospitalA);
  await doctor('ai-iso-mover', hospitalA);
  await doctor('ai-iso-b', hospitalB);
  await doctor('ai-iso-unemployed', null);
  adminB = (await seedAdminToken(harness, 'ai-iso-admin-b', { hospitalId: hospitalB })).token;

  shared = await seedPatient(harness, tokens['ai-iso-a'] ?? '', { fullName: 'Shared Isolation Patient' });
  const row = await harness.prisma.patient.findUniqueOrThrow({
    where: { publicId: shared.id },
    select: { id: true },
  });
  await recordPatientAt(harness.prisma, row.id, hospitalB);
  onlyAtB = await seedPatient(harness, tokens['ai-iso-b'] ?? '', { fullName: 'Elsewhere Isolation Patient' });

  atA = await chartOf('ai-iso-a', shared.id, 'WRITTEN-AT-A', 'Amoxil');
  atB = await chartOf('ai-iso-b', shared.id, 'WRITTEN-AT-B', 'Glucophage');
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  const publicIds = [shared, onlyAtB].flatMap((row) => (row === undefined ? [] : [row.id]));
  const patients = (
    await harness.prisma.patient.findMany({ where: { publicId: { in: publicIds } }, select: { id: true } })
  ).map((row) => row.id);
  const where = { patientId: { in: patients } };
  await harness.prisma.exceptionalAccessGrant.deleteMany({ where });
  await harness.prisma.aiConversation.deleteMany({ where });
  await harness.prisma.labOrder.deleteMany({ where });
  await harness.prisma.patientMedication.deleteMany({ where });
  await harness.prisma.prescription.deleteMany({ where });
  await harness.prisma.medicalRecord.deleteMany({ where });
  await harness.prisma.patientDoctorAssignment.deleteMany({ where });
  await purgeHospitalRecords(harness.prisma, patients);
  await harness.prisma.patient.deleteMany({ where: { id: { in: patients } } });
  await harness.reset();
  await harness.close();
});

beforeEach(() => {
  calls = [];
});

describe('a stored thread follows the hospital its owner works in now (OD-12)', () => {
  let bound = '';
  let boundAnswer = '';
  let general = '';
  let generalAnswer = '';

  it('at A: a patient-bound and a patient-free thread are both the owner’s', async () => {
    bound = await thread('ai-iso-mover', { mode: 'patient', patientId: shared.id });
    general = await thread('ai-iso-mover', { mode: 'general' });
    await send('ai-iso-mover', bound, 'ASKED-AT-A about the patient').expect(200);
    await send('ai-iso-mover', general, 'A question about nobody').expect(200);
    boundAnswer = await answerIn(bound);
    generalAnswer = await answerIn(general);

    expect((await listed('ai-iso-mover')).sort()).toEqual([bound, general].sort());
  });

  it('after a transfer to B: every route answers as if the patient-bound thread did not exist', async () => {
    await transfer('ai-iso-mover', hospitalB);
    const before = await harness.prisma.aiConversation.findUniqueOrThrow({ where: { id: bound } });

    expect(await listed('ai-iso-mover')).toEqual([general]);
    // The title is the doctor's first question, so the search must not find it either.
    expect(await listed('ai-iso-mover', '?q=ASKED-AT-A')).toEqual([]);

    const absent = errorBody(await detail('ai-iso-mover', '00000000-0000-4000-8000-000000000000').expect(404));
    const patch = { title: 'Renamed', favorite: true };
    const refused = [
      await detail('ai-iso-mover', bound),
      await request(harness.server).patch(`${THREADS}/${bound}`).set(as('ai-iso-mover')).send(patch),
      await request(harness.server).delete(`${THREADS}/${bound}`).set(as('ai-iso-mover')),
      await send('ai-iso-mover', bound, 'ASKED-AT-B'),
    ];
    for (const response of refused) {
      expect(response.status).toBe(404);
      expect(errorBody(response).message).toBe(absent.message);
    }
    expect((await rate('ai-iso-mover', boundAnswer)).status).toBe(404);

    // Nothing was generated and nothing was written.
    expect(calls).toHaveLength(0);
    expect(await harness.prisma.aiConversation.findUniqueOrThrow({ where: { id: bound } })).toEqual(before);
    const messages = await harness.prisma.aiMessage.findMany({
      where: { conversationId: bound },
      select: { feedback: true },
    });
    expect(messages).toEqual([{ feedback: null }, { feedback: null }]);
  });

  it('the patient-free thread moves with its owner', async () => {
    await detail('ai-iso-mover', general).expect(200);
    await send('ai-iso-mover', general, 'Another question about nobody').expect(200);
    await rate('ai-iso-mover', generalAnswer).expect(200);
  });

  it('a new thread at B about the same patient carries nothing asked at A', async () => {
    const fresh = await thread('ai-iso-mover', { mode: 'patient', patientId: shared.id });
    await send('ai-iso-mover', fresh, 'Summarise').expect(200);

    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0])).not.toContain('ASKED-AT-A');
    expect((await listed('ai-iso-mover')).sort()).toEqual([fresh, general].sort());
  });

  it('back at A: the thread of A is there again, and the one of B is not', async () => {
    await transfer('ai-iso-mover', hospitalA);

    expect((await listed('ai-iso-mover')).sort()).toEqual([bound, general].sort());
    await detail('ai-iso-mover', bound).expect(200);
    await rate('ai-iso-mover', boundAnswer).expect(200);
    await request(harness.server)
      .patch(`${THREADS}/${bound}`)
      .set(as('ai-iso-mover'))
      .send({ favorite: true })
      .expect(200);
    await send('ai-iso-mover', bound, 'A follow-up').expect(200);
    await request(harness.server).delete(`${THREADS}/${bound}`).set(as('ai-iso-mover')).expect(204);
    expect(await listed('ai-iso-mover')).toEqual([general]);
  });

  it('refuses a send whose thread and context resolve to different hospitals', async () => {
    const atHospitalA = await thread('ai-iso-mover', { mode: 'patient', patientId: shared.id });
    calls.length = 0;
    const repository = harness.app.get(AiConversationRepository);
    const header = repository.header.bind(repository);
    const spy = vi.spyOn(repository, 'header').mockImplementationOnce(async (...args) => {
      const found = await header(...args);
      await transfer('ai-iso-mover', hospitalB);
      return found;
    });

    try {
      expect((await send('ai-iso-mover', atHospitalA, 'A follow-up')).status).toBe(404);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(0);
      expect(await harness.prisma.aiMessage.count({ where: { conversationId: atHospitalA } })).toBe(0);
    } finally {
      spy.mockRestore();
      await transfer('ai-iso-mover', hospitalA);
    }
  });

  it('a patient-bound thread with no hospital is found at none (legacy row)', async () => {
    const owner = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('ai-iso-a') },
      select: { id: true },
    });
    const patient = await harness.prisma.patient.findUniqueOrThrow({
      where: { publicId: shared.id },
      select: { id: true },
    });
    const legacy = await harness.prisma.aiConversation.create({
      data: { ownerId: owner.id, title: 'Legacy', contextMode: 'PATIENT', patientId: patient.id },
      select: { id: true },
    });

    expect(await listed('ai-iso-a')).not.toContain(legacy.id);
    await detail('ai-iso-a', legacy.id).expect(404);
    await send('ai-iso-a', legacy.id, 'Hello').expect(404);
    expect(calls).toHaveLength(0);
  });
});

describe('what a doctor at A sends the provider is built from A (T1)', () => {
  it('holds nothing of B about a patient recorded at both, in every mode', async () => {
    // B's doctor talks about the same patient first, so shared state would show.
    const theirs = await thread('ai-iso-b', { mode: 'patient', patientId: shared.id });
    await send('ai-iso-b', theirs, 'WRITTEN-AT-B question').expect(200);

    const contexts = [
      { mode: 'patient', patientId: shared.id },
      { mode: 'record', patientId: shared.id, refId: atA.record },
      { mode: 'labs', patientId: shared.id, refId: atA.lab },
      { mode: 'pharmacy', patientId: shared.id, refId: atA.prescription },
    ];
    for (const context of contexts) {
      const id = await thread('ai-iso-a', context);
      calls = [];
      await send('ai-iso-a', id, 'Summarise').expect(200);

      expect(calls, context.mode).toHaveLength(1);
      const payload = JSON.stringify(calls[0]);
      // The control: the request is about this patient, and names what was bound.
      expect(payload).toContain(shared.id);
      if (context.refId !== undefined) expect(payload).toContain(context.refId);
      for (const foreign of [atB.record, atB.lab, atB.prescription, 'WRITTEN-AT-B', 'Glucophage', hospitalB]) {
        expect(payload, `${context.mode}: ${foreign}`).not.toContain(foreign);
      }
    }
  });

  it('refuses B’s record, lab order and prescription as a reference, like one that does not exist', async () => {
    const references: [string, string][] = [
      ['record', atB.record],
      ['labs', atB.lab],
      ['pharmacy', atB.prescription],
    ];
    for (const [mode, refId] of references) {
      const refused = await open('ai-iso-a', { mode, patientId: shared.id, refId });
      expect(refused.status, mode).toBe(409);
      expect(errorBody(refused).code).toBe('context_unresolved');
      const absent = await open('ai-iso-a', { mode, patientId: shared.id, refId: 'XX-000000' });
      expect(absent.status, mode).toBe(409);
      expect(errorBody(refused).message.replace(refId, '')).toBe(errorBody(absent).message.replace('XX-000000', ''));
    }
  });

  it('answers a patient recorded only at B as one that does not exist', async () => {
    const refused = await open('ai-iso-a', { mode: 'patient', patientId: onlyAtB.id });
    const absent = await open('ai-iso-a', { mode: 'patient', patientId: 'PT-000000' });
    expect([refused.status, absent.status]).toEqual([404, 404]);
    expect(errorBody(refused).message).toBe(errorBody(absent).message);
  });
});

describe('no clinical standing, no patient context (T10)', () => {
  it('refuses a doctor with no employment', async () => {
    const refused = await open('ai-iso-unemployed', { mode: 'patient', patientId: shared.id });
    expect(refused.status).toBe(403);
  });

  it('refuses the threads of a doctor whose hospital is no longer active', async () => {
    const id = await thread('ai-iso-a', { mode: 'patient', patientId: shared.id });
    await harness.prisma.hospital.update({ where: { id: hospitalA }, data: { status: 'SUSPENDED' } });
    try {
      // Refused by the capability check, before any thread is looked for.
      expect((await detail('ai-iso-a', id)).status).toBe(403);
      expect((await send('ai-iso-a', id, 'Hello')).status).toBe(403);
      expect(calls).toHaveLength(0);
    } finally {
      await harness.prisma.hospital.update({ where: { id: hospitalA }, data: { status: 'ACTIVE' } });
    }
  });

  it('finds only patient-free threads when no current hospital can be named', async () => {
    // The capability check above answers first over HTTP; this is the rule
    // behind it, for a standing that is missing or ambiguous.
    const id = await thread('ai-iso-a', { mode: 'patient', patientId: shared.id });
    const general = await thread('ai-iso-a', { mode: 'general' });
    const { id: ownerId } = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('ai-iso-a') },
      select: { id: true },
    });
    const threads = asJob(harness.app.get(AiConversationRepository));
    const nowhere = { ownerId, hospitalId: null };

    expect((await threads.list(nowhere, {})).map((row) => row.id)).toEqual([general]);
    expect(await threads.header(nowhere, id)).toBeNull();
    expect(await threads.softDelete(nowhere, id)).toBe(false);
  });
});

describe('controlled access at B opens no AI context', () => {
  // Cross-hospital AI context (F2) is not built: an active grant is read
  // through its own route, and the assistant stays at the doctor's hospital.
  const access = (kind: string, patientId: string) =>
    request(harness.server)
      .post('/api/v1/exceptional-access')
      .set(as('ai-iso-a'))
      .send({
        kind,
        patientId,
        hospitalId: hospitalB,
        categories: ['identity', 'labs'],
        reason: 'Patient arrived unconscious at our emergency department',
        durationMinutes: 30,
        password: PASSWORD,
      });

  /** `grants` are live for `onlyAtB` and for `shared`, in that order. */
  async function opensNothing(grants: readonly string[]): Promise<void> {
    // The control: each grant is live for its own route.
    for (const id of grants) {
      await request(harness.server)
        .get(`/api/v1/exceptional-access/${id}/data?category=identity`)
        .set(as('ai-iso-a'))
        .expect(200);
    }
    expect((await open('ai-iso-a', { mode: 'patient', patientId: onlyAtB.id })).status).toBe(404);
    expect((await open('ai-iso-a', { mode: 'labs', patientId: shared.id, refId: atB.lab })).status).toBe(409);
    expect(calls).toHaveLength(0);
  }

  it('an approved Exceptional Access grant', async () => {
    const grants: string[] = [];
    for (const patientId of [onlyAtB.id, shared.id]) {
      const created = await access('EXCEPTIONAL', patientId);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      grants.push(idOf(created));
      const approved = await request(harness.server)
        .post(`/api/v1/exceptional-access/${idOf(created)}/approve`)
        .set(bearer(adminB))
        .send({});
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    }
    await opensNothing(grants);
  });

  it('a live Emergency Override', async () => {
    const grants: string[] = [];
    for (const patientId of [onlyAtB.id, shared.id]) {
      const created = await access('EMERGENCY', patientId);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      expect(dataOf<{ status: string }>(created).status).toBe('ACTIVE');
      grants.push(idOf(created));
    }
    await opensNothing(grants);
  });
});
