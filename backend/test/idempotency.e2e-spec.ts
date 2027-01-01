import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MessageRepository } from '../src/modules/messaging/repositories/message.repository';
import { CacheService } from '../src/shared/cache';
import { IdempotencyStore } from '../src/shared/idempotency';
import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * `Idempotency-Key` — ADR-014, API §0.5 ("replays return the original
 * result"), MG §8.4 ("prescription send, appointment create, message
 * send").
 *
 * ADR-014's own testing line is the spine of this file: "A replayed POST
 * with the same key returns the original result and does not create a
 * second row. Two different users using the same key string get their own
 * results." Every replay is asserted against the **table**, not only the
 * response — a replay that answered correctly while writing a second
 * signed prescription would be the defect this exists to prevent.
 */
let harness: AuthHarness;
let store: IdempotencyStore;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PATIENTS = '/api/v1/patients';
const PRESCRIPTIONS = '/api/v1/prescriptions';
const CONVERSATIONS = '/api/v1/conversations';
const RECORDS = '/api/v1/medical-records';
const PASSWORD = 'Medora123!';

interface Account {
  readonly token: string;
  readonly userId: string;
}

let doctor: Account;
let colleague: Account;
let patientId = '';
let amoxilId = '';
const charts: string[] = [];

async function signIn(local: string): Promise<Account> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  // Clinical standing at the fixture hospital (§2.6, DR-05).
  await makeClinicalDoctor(harness.prisma, email);

  const token = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  const user = await harness.prisma.user.findUniqueOrThrow({ where: { email } });

  return { token, userId: user.id };
}

async function createPatient(token: string): Promise<string> {
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${token}`)
    .send({
      fullName: 'Rana Retry',
      dateOfBirth: '1990-06-01',
      gender: 'female',
      bloodType: 'B+',
      phone: '+20 100 222 3344',
      allergies: [],
      chronicConditions: [],
    });
  expect(response.status).toBe(201);
  const id = dataOf<{ id: string }>(response).id;
  charts.push(id);

  return id;
}

function draftBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    patientId,
    medicationId: amoxilId,
    strength: '500 mg',
    dosage: '500 mg',
    frequency: 'Three times daily',
    durationDays: 7,
    quantity: 21,
    refillsAllowed: 0,
    instructions: 'Take with food.',
    startDate: '2026-09-14T00:00:00.000Z',
    ...overrides,
  };
}

function postDraft(account: Account, key: string | undefined, body = draftBody()) {
  const call = request(harness.server)
    .post(PRESCRIPTIONS)
    .set('Authorization', `Bearer ${account.token}`);

  return (key === undefined ? call : call.set('Idempotency-Key', key)).send(body);
}

function prescriptionCount(): Promise<number> {
  return harness.prisma.prescription.count({ where: { patient: { publicId: patientId } } });
}

function uniqueKey(label: string): string {
  return `${label}-${String(Date.now())}-${Math.random().toString(36).slice(2)}`;
}

beforeAll(async () => {
  harness = await createAuthHarness('idempotency');
  store = harness.app.get(IdempotencyStore);

  doctor = await signIn('idem-doctor');
  colleague = await signIn('idem-colleague');
  patientId = await createPatient(doctor.token);

  amoxilId = (
    await harness.prisma.medication.findFirstOrThrow({
      where: { name: 'Amoxil' },
      select: { id: true },
    })
  ).id;
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;

  if (charts.length > 0) {
    const owned = { patient: { publicId: { in: charts } } };
    await harness.prisma.medicalRecord.deleteMany({ where: owned });
    await harness.prisma.patientMedication.deleteMany({ where: owned });
    await harness.prisma.prescription.deleteMany({ where: owned });
    const rows = await harness.prisma.patient.findMany({
      where: { publicId: { in: charts } },
      select: { id: true },
    });
    await purgeHospitalRecords(
      harness.prisma,
      rows.map((row) => row.id),
    );
    await harness.prisma.patient.deleteMany({ where: { publicId: { in: charts } } });
  }

  // `idempotency_records` cascades from `users`, which `reset` removes.
  await harness.reset();
  await harness.close();
});

describe('a replayed POST returns the original result and writes nothing', () => {
  it('creates one draft for two requests with one key', async () => {
    const key = uniqueKey('draft');
    const before = await prescriptionCount();

    const first = await postDraft(doctor, key);
    const second = await postDraft(doctor, key);

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(dataOf<{ id: string }>(second).id).toBe(dataOf<{ id: string }>(first).id);
    expect(second.body).toEqual(first.body);
    expect(await prescriptionCount()).toBe(before + 1);
  });

  it('signs once: a replayed /sign returns the signature instead of a 409', async () => {
    const draft = dataOf<{ id: string }>(await postDraft(doctor, undefined));
    const key = uniqueKey('sign');

    const sign = () =>
      request(harness.server)
        .post(`${PRESCRIPTIONS}/${draft.id}/sign`)
        .set('Authorization', `Bearer ${doctor.token}`)
        .set('Idempotency-Key', key)
        .send({});

    const first = await sign();
    const second = await sign();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(dataOf<{ signedAt: string }>(second).signedAt).toBe(
      dataOf<{ signedAt: string }>(first).signedAt,
    );

    // Without the key, the same retry is the double-submit the machine refuses.
    const unkeyed = await request(harness.server)
      .post(`${PRESCRIPTIONS}/${draft.id}/sign`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({});
    expect(unkeyed.status).toBe(409);
  });

  it('sends one message for two requests with one key', async () => {
    const thread = await request(harness.server)
      .post(CONVERSATIONS)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ participantIds: [colleague.userId], topic: 'Retry safety' });
    expect(thread.status).toBe(201);
    const conversationId = dataOf<{ id: string }>(thread).id;
    const key = uniqueKey('message');

    const send = () =>
      request(harness.server)
        .post(`${CONVERSATIONS}/${conversationId}/messages`)
        .set('Authorization', `Bearer ${doctor.token}`)
        .set('Idempotency-Key', key)
        .send({ body: 'Please review the new results.' });

    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);

    expect(await harness.prisma.message.count({ where: { conversationId } })).toBe(1);
  });

  it('leaves the default path alone: no header, two drafts', async () => {
    const before = await prescriptionCount();

    expect((await postDraft(doctor, undefined)).status).toBe(201);
    expect((await postDraft(doctor, undefined)).status).toBe(201);

    expect(await prescriptionCount()).toBe(before + 2);
  });
});

describe('a key is one request, for one user', () => {
  it('refuses the same key with a different body: 422 idempotency_key_reused', async () => {
    const key = uniqueKey('mismatch');
    await postDraft(doctor, key);

    const reused = await postDraft(doctor, key, draftBody({ quantity: 42 }));

    expect(reused.status).toBe(422);
    expect(errorBody(reused).code).toBe('idempotency_key_reused');
  });

  it('refuses the same key on another endpoint', async () => {
    const key = uniqueKey('endpoint');
    const draft = dataOf<{ id: string }>(await postDraft(doctor, key));

    const elsewhere = await request(harness.server)
      .post(`${PRESCRIPTIONS}/${draft.id}/sign`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .set('Idempotency-Key', key)
      .send(draftBody());

    expect(elsewhere.status).toBe(422);
    expect(errorBody(elsewhere).code).toBe('idempotency_key_reused');
  });

  it('treats a reordered body as the same request', async () => {
    const key = uniqueKey('order');
    const body = draftBody();
    const reversed = Object.fromEntries(Object.entries(body).reverse());

    const first = await postDraft(doctor, key, body);
    const second = await postDraft(doctor, key, reversed);

    expect(second.status).toBe(201);
    expect(dataOf<{ id: string }>(second).id).toBe(dataOf<{ id: string }>(first).id);
  });

  it('never returns one user’s result to another user holding the same key', async () => {
    const key = uniqueKey('shared');
    const colleaguePatient = await createPatient(colleague.token);

    const mine = await postDraft(doctor, key);
    const theirs = await postDraft(colleague, key, draftBody({ patientId: colleaguePatient }));

    expect(theirs.status).toBe(201);
    expect(theirs.headers['idempotency-replayed']).toBeUndefined();
    expect(dataOf<{ id: string }>(theirs).id).not.toBe(dataOf<{ id: string }>(mine).id);
  });

  it('refuses a malformed key with 422 naming the header', async () => {
    const response = await postDraft(doctor, 'x'.repeat(129));

    expect(response.status).toBe(422);
    expect(errorBody(response).fieldErrors).toHaveProperty('Idempotency-Key');
  });
});

describe('failures, concurrency and expiry', () => {
  it('releases the key when the request fails, so the corrected retry executes', async () => {
    const key = uniqueKey('release');

    const failed = await postDraft(doctor, key, draftBody({ quantity: 0 }));
    expect(failed.status).toBe(422);

    const retried = await postDraft(doctor, key);
    expect(retried.status).toBe(201);
    expect(retried.headers['idempotency-replayed']).toBeUndefined();
  });

  it('lets one of two concurrent first requests execute', async () => {
    const key = uniqueKey('race');
    const before = await prescriptionCount();

    const responses = await Promise.all([postDraft(doctor, key), postDraft(doctor, key)]);
    const statuses = responses.map((response) => response.status);

    expect(await prescriptionCount()).toBe(before + 1);
    expect(statuses).toContain(201);
    for (const status of statuses) expect([201, 409]).toContain(status);

    const loser = responses.find((response) => response.status === 409);
    if (loser !== undefined) {
      expect(errorBody(loser).code).toBe('idempotency_request_in_progress');
    }
  });

  it('executes again once the 24 h window has passed', async () => {
    const key = uniqueKey('expired');
    const first = await postDraft(doctor, key);

    await harness.prisma.idempotencyRecord.updateMany({
      where: { userId: doctor.userId, key },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    const second = await postDraft(doctor, key);

    expect(second.status).toBe(201);
    expect(dataOf<{ id: string }>(second).id).not.toBe(dataOf<{ id: string }>(first).id);
  });

  it('purges expired records and keeps live ones', async () => {
    const live = uniqueKey('live');
    const stale = uniqueKey('stale');
    await postDraft(doctor, live);
    await postDraft(doctor, stale);
    await harness.prisma.idempotencyRecord.updateMany({
      where: { userId: doctor.userId, key: stale },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    // As JobRunnerService runs the sweep: under explicit `system` scope
    // (idempotency_records is owner-scoped under RLS, M1).
    expect(await asJob(store).purgeExpired()).toBeGreaterThanOrEqual(1);

    const keys = (
      await harness.prisma.idempotencyRecord.findMany({
        where: { userId: doctor.userId, key: { in: [live, stale] } },
        select: { key: true },
      })
    ).map((row) => row.key);
    expect(keys).toEqual([live]);
  });
});

/**
 * The create routes that could duplicate clinical data on a retry:
 * registration (each call mints a new `PT-…` handle and MRN), the medical
 * record and its notes, and the chart's notes, vitals, history and alerts.
 * The key is optional on all of them — no header keeps the unkeyed path.
 */
describe('a busy database, with and without a key (ADR-057)', () => {
  /** What the pool answers when no connection comes free in time. */
  const busy = () => new Error('timeout exceeded when trying to connect');
  let conversationId = '';

  beforeAll(async () => {
    const thread = await request(harness.server)
      .post(CONVERSATIONS)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ participantIds: [colleague.userId], topic: 'Busy database' });
    expect(thread.status).toBe(201);
    conversationId = dataOf<{ id: string }>(thread).id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const send = (key?: string) => {
    const call = request(harness.server)
      .post(`${CONVERSATIONS}/${conversationId}/messages`)
      .set('Authorization', `Bearer ${doctor.token}`);
    return (key === undefined ? call : call.set('Idempotency-Key', key)).send({ body: 'Is the ward round at nine?' });
  };
  const messages = () => harness.prisma.message.count({ where: { conversationId } });
  const keys = (key: string) => harness.prisma.idempotencyRecord.count({ where: { userId: doctor.userId, key } });

  it.each([
    ['with a key', () => uniqueKey('busy')],
    ['without a key', () => undefined],
  ])('answers a retryable 503 %s when the message was not saved, and the retry sends it once', async (_case, makeKey) => {
    const key = makeKey();
    const before = await messages();
    vi.spyOn(MessageRepository.prototype, 'send').mockRejectedValueOnce(busy());

    const refused = await send(key);
    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('2');
    expect(errorBody(refused).code).toBe('service_unavailable');
    expect(await messages()).toBe(before);
    if (key !== undefined) expect(await keys(key)).toBe(0);

    const retried = await send(key);
    expect(retried.status).toBe(201);
    expect(retried.headers['idempotency-replayed']).toBeUndefined();
    expect(await messages()).toBe(before + 1);
  });

  it('gives the key back at a second attempt, so the retry sends the message once', async () => {
    const key = uniqueKey('busy-release');
    const before = await messages();
    vi.spyOn(MessageRepository.prototype, 'send').mockRejectedValueOnce(busy());
    vi.spyOn(IdempotencyStore.prototype, 'release').mockRejectedValueOnce(busy());

    expect((await send(key)).status).toBe(503);
    expect(await keys(key)).toBe(0);

    expect((await send(key)).status).toBe(201);
    expect(await messages()).toBe(before + 1);
  });

  it('does not ask for a retry when the key could not be given back', async () => {
    const key = uniqueKey('busy-held');
    const before = await messages();
    vi.spyOn(MessageRepository.prototype, 'send').mockRejectedValueOnce(busy());
    vi.spyOn(IdempotencyStore.prototype, 'release').mockRejectedValue(busy());

    const failed = await send(key);
    expect(failed.status).toBe(500);
    expect(failed.headers['retry-after']).toBeUndefined();

    // Nothing was sent, and a new key sends it.
    expect(errorBody(await send(key)).code).toBe('idempotency_request_in_progress');
    expect(await messages()).toBe(before);
    expect((await send(uniqueKey('busy-held-new'))).status).toBe(201);
    expect(await messages()).toBe(before + 1);
  });

  it('does not ask for a retry when the message was saved, and a retry does not send it again', async () => {
    const key = uniqueKey('busy-after');
    const before = await messages();
    vi.spyOn(CacheService.prototype, 'invalidate').mockRejectedValueOnce(busy());

    const failed = await send(key);
    expect(failed.status).toBe(500);
    expect(failed.headers['retry-after']).toBeUndefined();
    expect(await messages()).toBe(before + 1);

    const retried = await send(key);
    expect(retried.status).toBe(409);
    expect(errorBody(retried).code).toBe('idempotency_request_committed');
    expect(await messages()).toBe(before + 1);
  });
});

describe('create routes that could duplicate a chart or a record', () => {
  function registration(label: string): Record<string, unknown> {
    return {
      fullName: `Idem ${label}`,
      dateOfBirth: '1985-03-02',
      gender: 'male',
      bloodType: 'O+',
      phone: '+20 100 555 0101',
      allergies: [],
      chronicConditions: [],
    };
  }

  function register(account: Account, key: string | undefined, body: Record<string, unknown>) {
    const call = request(harness.server)
      .post(PATIENTS)
      .set('Authorization', `Bearer ${account.token}`);
    return (key === undefined ? call : call.set('Idempotency-Key', key)).send(body);
  }

  async function registered(label: string): Promise<number> {
    return harness.prisma.patient.count({ where: { fullName: `Idem ${label}` } });
  }

  function track(response: request.Response): string {
    const id = dataOf<{ id: string }>(response).id;
    if (!charts.includes(id)) charts.push(id);
    return id;
  }

  it('POST /patients: one key, one chart, the identical response', async () => {
    const label = uniqueKey('reg');
    const key = uniqueKey('reg-key');

    const first = await register(doctor, key, registration(label));
    const second = await register(doctor, key, registration(label));

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(track(second)).toBe(track(first));
    expect(await registered(label)).toBe(1);
  });

  it('POST /patients: two keys, or no key, register twice', async () => {
    const keyed = uniqueKey('reg2');
    track(await register(doctor, uniqueKey('k1'), registration(keyed)));
    track(await register(doctor, uniqueKey('k2'), registration(keyed)));
    expect(await registered(keyed)).toBe(2);

    const unkeyed = uniqueKey('reg3');
    const a = await register(doctor, undefined, registration(unkeyed));
    const b = await register(doctor, undefined, registration(unkeyed));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(track(a)).not.toBe(track(b));
    expect(await registered(unkeyed)).toBe(2);
  });

  it("POST /patients: another user's same key executes, never replays", async () => {
    const label = uniqueKey('reg4');
    const key = uniqueKey('reg-shared');

    const mine = await register(doctor, key, registration(label));
    const theirs = await register(colleague, key, registration(label));

    expect(theirs.status).toBe(201);
    expect(theirs.headers['idempotency-replayed']).toBeUndefined();
    expect(track(theirs)).not.toBe(track(mine));
    expect(await registered(label)).toBe(2);
  });

  function recordBody(complaint: string): Record<string, unknown> {
    return {
      patientId,
      visitDate: '2026-09-10T09:00:00.000Z',
      visitType: 'Consultation',
      priority: 'normal',
      chiefComplaint: complaint,
      historyOfPresentIllness: 'Gradual onset.',
      physicalExamination: 'Unremarkable.',
    };
  }

  function postRecord(account: Account, key: string | undefined, body: Record<string, unknown>) {
    const call = request(harness.server)
      .post(RECORDS)
      .set('Authorization', `Bearer ${account.token}`);
    return (key === undefined ? call : call.set('Idempotency-Key', key)).send(body);
  }

  function recordsWith(complaint: string): Promise<number> {
    return harness.prisma.medicalRecord.count({ where: { chiefComplaint: complaint } });
  }

  it('POST /medical-records: one key, one record, the identical response', async () => {
    const complaint = uniqueKey('record');
    const key = uniqueKey('record-key');

    const first = await postRecord(doctor, key, recordBody(complaint));
    const second = await postRecord(doctor, key, recordBody(complaint));

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await recordsWith(complaint)).toBe(1);
  });

  it('POST /medical-records: two keys, or no key, write twice', async () => {
    const keyed = uniqueKey('record2');
    expect((await postRecord(doctor, uniqueKey('r1'), recordBody(keyed))).status).toBe(201);
    expect((await postRecord(doctor, uniqueKey('r2'), recordBody(keyed))).status).toBe(201);
    expect(await recordsWith(keyed)).toBe(2);

    const unkeyed = uniqueKey('record3');
    expect((await postRecord(doctor, undefined, recordBody(unkeyed))).status).toBe(201);
    expect((await postRecord(doctor, undefined, recordBody(unkeyed))).status).toBe(201);
    expect(await recordsWith(unkeyed)).toBe(2);
  });

  it("POST /medical-records: another user's same key executes, never replays", async () => {
    const complaint = uniqueKey('record4');
    const key = uniqueKey('record-shared');

    const mine = await postRecord(doctor, key, recordBody(complaint));
    const theirs = await postRecord(colleague, key, recordBody(complaint));

    expect(mine.status).toBe(201);
    expect(theirs.status).toBe(201);
    expect(theirs.headers['idempotency-replayed']).toBeUndefined();
    expect(dataOf<{ id: string }>(theirs).id).not.toBe(dataOf<{ id: string }>(mine).id);
    expect(await recordsWith(complaint)).toBe(2);
  });

  it('record notes and the chart tabs write once per key', async () => {
    const record = await postRecord(doctor, undefined, recordBody(uniqueKey('record5')));
    const reference = dataOf<{ id: string }>(record).id;
    const internal = (
      await harness.prisma.patient.findUniqueOrThrow({
        where: { publicId: patientId },
        select: { id: true },
      })
    ).id;
    const title = uniqueKey('note');

    const cases: readonly {
      readonly path: string;
      readonly body: Record<string, unknown>;
      readonly count: () => Promise<number>;
    }[] = [
      {
        path: `${RECORDS}/${reference}/notes`,
        body: { title, body: 'Reviewed.', aiAssisted: false },
        count: () => harness.prisma.recordNote.count({ where: { title } }),
      },
      {
        path: `${PATIENTS}/${patientId}/notes`,
        body: { title, body: 'Reviewed.' },
        count: () => harness.prisma.patientNote.count({ where: { title } }),
      },
      {
        path: `${PATIENTS}/${patientId}/history`,
        body: { kind: 'diagnosis', title, occurredOn: '2020-01-01' },
        count: () => harness.prisma.patientMedicalHistory.count({ where: { title } }),
      },
      {
        path: `${PATIENTS}/${patientId}/alerts`,
        body: { severity: 'warning', message: title },
        count: () => harness.prisma.patientClinicalAlert.count({ where: { message: title } }),
      },
      {
        path: `${PATIENTS}/${patientId}/vitals`,
        body: {
          systolic: 121,
          diastolic: 79,
          heartRate: 71,
          temperatureC: 36.8,
          respiratoryRate: 15,
          oxygenSaturation: 98,
          weightKg: 70,
          heightCm: 175,
          recordedAt: '2026-01-02T03:04:05.000Z',
        },
        count: () =>
          harness.prisma.patientVitalSign.count({
            where: { patientId: internal, recordedAt: new Date('2026-01-02T03:04:05.000Z') },
          }),
      },
    ];

    for (const route of cases) {
      const key = uniqueKey('tab');
      const send = () =>
        request(harness.server)
          .post(route.path)
          .set('Authorization', `Bearer ${doctor.token}`)
          .set('Idempotency-Key', key)
          .send(route.body);

      const first = await send();
      const second = await send();

      expect([route.path, first.status]).toEqual([route.path, 201]);
      expect(second.status).toBe(201);
      expect(second.headers['idempotency-replayed']).toBe('true');
      expect(second.body).toEqual(first.body);
      expect([route.path, await route.count()]).toEqual([route.path, 1]);
    }
  });
});
