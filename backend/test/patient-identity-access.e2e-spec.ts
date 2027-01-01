import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { maskName } from '../src/shared/phi';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalStaff,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { seedDoctor } from './support/lab-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * How each role reads patient identity: the masked directory (list and
 * export), a treating doctor's own list, and the audit row of a reveal.
 */
vi.setConfig({ testTimeout: 60_000 });

const API = '/api/v1';
const TAG = 'pia';
const STAFF_ROLES = ['reception', 'laboratory', 'pharmacy', 'nurse'] as const;
/** Every role that reads the masked directory of its own hospital. */
const DIRECTORY_ROLES = ['reception', 'laboratory', 'pharmacy', 'hospitalAdmin'] as const;

const NAME = 'Zephyrine Quillfeather';
/** The minted shape: digits, a dash, digits. */
const MRN = '918273-6455';
const PHONE = '+20 100 733 9152';

let harness: AuthHarness;
let hospitalA: string;
let hospitalB: string;
let here: PatientRecord; // hospital a, cared for by doctorA
let elsewhere: PatientRecord; // hospital b, same name and phone
let firstByName: PatientRecord; // hospital a, ahead of `here` by name and after it by id
const tokens: Record<string, string> = {};

interface MaskedRow {
  patientId: string;
  name: string;
  mrn: string;
  phone: string;
  revealed: false;
}

async function staffToken(role: string, local: string, hospitalId: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const row = await harness.prisma.role.findUniqueOrThrow({ where: { code: role } });
  const user = await harness.prisma.user.update({ where: { email }, data: { roleId: row.id }, select: { id: true } });
  await harness.prisma.doctor.deleteMany({ where: { userId: user.id } });
  await makeClinicalStaff(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: 'Medora123!', rememberMe: false });
  return dataOf<{ accessToken: string }>(login).accessToken;
}

const list = (who: string, query: Record<string, string> = {}) =>
  request(harness.server).get(`${API}/patients`).query(query).set(as(tokens[who]!));
const exported = (who: string, query: Record<string, string> = {}) =>
  request(harness.server).get(`${API}/patients/export`).query(query).set(as(tokens[who]!));

/** The ids a list answers, over the two patients of this file. */
async function idsOf(who: string, query: Record<string, string>): Promise<string[]> {
  const response = await list(who, { pageSize: '100', ...query });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return dataOf<{ items: { patientId?: string; id?: string }[] }>(response)
    .items.map((row) => row.patientId ?? row.id ?? '')
    .filter((id) => id === here.publicId || id === elsewhere.publicId);
}

async function csvOf(who: string, query: Record<string, string>): Promise<string> {
  const response = await exported(who, query);
  expect(response.status, response.text).toBe(200);
  return response.text;
}

/** Generated values that can hold any three digits: ids and times. */
const GENERATED =
  /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/gi;
/** Any five neighbouring digits of the phone, however they are spaced: the mask keeps four. */
const PHONE_DIGITS = PHONE.replace(/\D/g, '');
const PHONE_PART = new RegExp(
  Array.from({ length: PHONE_DIGITS.length - 4 }, (_, i) =>
    [...PHONE_DIGITS.slice(i, i + 5)].join('[\\s().-]*'),
  ).join('|'),
);
/** The phone's middle group, alone or with one neighbour, as in `+20 *** 733 ****`. */
const PHONE_MIDDLE = /(?<!\d)0?7339?(?!\d)/;

function clearIdentityIn(text: string): string[] {
  const authored = text.replace(GENERATED, '<generated>');
  return [
    ...[NAME, 'Quillfeather', MRN, PHONE].filter((clear) => text.includes(clear)),
    ...[PHONE_PART, PHONE_MIDDLE].flatMap((part) => part.exec(authored)?.[0] ?? []),
  ];
}

function expectNoClearIdentity(text: string): void {
  expect(clearIdentityIn(text)).toEqual([]);
}

describe('the clear-identity check', () => {
  // #533: a random actor id held `733` and failed the run.
  it.each([
    ['an id', '{"actorId":"6adb03aa-3276-4b7a-aa72-c4497331f484"}'],
    ['a time', '{"occurredAt":"2026-12-30T07:33:07.733Z"}'],
    ['the masked phone and another masked number', '{"phone":"••• ••• 9152","mrn":"••••1733"}'],
  ])('ignores %s', (_label, text) => {
    expect(clearIdentityIn(text)).toEqual([]);
  });

  it.each([
    ['as stored', PHONE],
    ['without spaces', '+201007339152'],
    ['in national form', '0100 733-9152'],
    ['cut short', '1007339'],
    ['one digit past the mask', '••• ••3 9152'],
    ['its middle group alone', '+20 *** 733 ****'],
    ['its middle group and one digit more', '••• 0733 ••••'],
    ['next to an id', `6adb03aa-3276-4b7a-aa72-c4497331f484 ${PHONE}`],
  ])('finds the phone %s', (_label, phone) => {
    expect(clearIdentityIn(JSON.stringify({ phone }))).not.toEqual([]);
  });
});

beforeAll(async () => {
  harness = await createAuthHarness('patient-identity-access');
  hospitalA = await fixtureHospital(harness.prisma, 'a');
  hospitalB = await fixtureHospital(harness.prisma, 'b');
  const [one, two, three] = await createPatientRecords(harness.prisma, TAG, 3);
  here = one!;
  elsewhere = two!;
  firstByName = three!;
  await harness.prisma.patient.update({
    where: { id: here.id },
    data: { fullName: NAME, phone: PHONE, mrn: MRN },
  });
  await harness.prisma.patient.update({ where: { id: elsewhere.id }, data: { fullName: NAME, phone: PHONE } });
  await harness.prisma.patient.update({ where: { id: firstByName.id }, data: { fullName: 'Aaron Ahead' } });
  await recordPatientAt(harness.prisma, firstByName.id, hospitalA);
  const recordId = await recordPatientAt(harness.prisma, here.id, hospitalA);
  await recordPatientAt(harness.prisma, elsewhere.id, hospitalB);

  tokens['doctorA'] = await seedDoctor(harness, 'pia-doctor-a', 'a');
  tokens['doctorB'] = await seedDoctor(harness, 'pia-doctor-b', 'b');
  const doctor = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { is: { email: testEmail('pia-doctor-a') } } },
    select: { id: true, employments: { where: { endedAt: null }, select: { id: true } } },
  });
  await harness.prisma.patientDoctorAssignment.create({
    data: {
      patientId: here.id,
      doctorId: doctor.id,
      hospitalId: hospitalA,
      hospitalMedicalRecordId: recordId,
      doctorEmploymentId: doctor.employments[0]!.id,
      role: 'primary',
    },
  });
  for (const role of STAFF_ROLES) tokens[role] = await staffToken(role, `pia-${role}`, hospitalA);
  tokens['receptionB'] = await staffToken('reception', 'pia-reception-b', hospitalB);
  tokens['hospitalAdmin'] = (await seedAdminToken(harness, 'pia-hadmin', { hospitalId: hospitalA })).token;
  tokens['hospitalAdminB'] = (await seedAdminToken(harness, 'pia-hadmin-b', { hospitalId: hospitalB })).token;
  tokens['platformAdmin'] = (await seedAdminToken(harness, 'pia-padmin', { platform: true })).token;
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.patientDoctorAssignment.deleteMany({
    where: { patientId: { in: [here.id, elsewhere.id] } },
  });
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
}, 120_000);

describe('a doctor’s own list, searched in Arabic digits', () => {
  it.each([
    ['Patient ID', `PT-T${TAG}٠`],
    ['MRN', '٩١٨٢٧٣-٦٤٥٥'],
    ['MRN, in Persian digits', '۹۱۸۲۷۳-۶۴۵۵'],
    ['phone number', '+٢٠ ١٠٠ ٧٣٣ ٩١٥٢'],
  ])('finds the doctor’s own patient by %s, and nobody for another hospital’s doctor', async (_label, q) => {
    expect(await idsOf('doctorA', { q })).toEqual([here.publicId]);
    expect(await idsOf('doctorB', { q })).toEqual([]);
  });
});

describe('the masked patient directory', () => {
  describe.each(DIRECTORY_ROLES)('%s', (role) => {
    it('lists its own hospital, masked', async () => {
      const response = await list(role, { q: here.publicId });
      expect(response.status).toBe(200);
      const { items } = dataOf<{ items: MaskedRow[] }>(response);
      expect(items.map((row) => row.patientId)).toEqual([here.publicId]);
      expect(items[0]?.revealed).toBe(false);
      expectNoClearIdentity(JSON.stringify(response.body));
      expect(await idsOf(role, { q: elsewhere.publicId })).toEqual([]);
    });

    it.each([
      ['a whole name, in any letter case', NAME.toUpperCase()],
      ['its Patient ID, in any letter case', `pt-t${TAG}0`],
      ['its Patient ID, with an Arabic digit', `PT-T${TAG}٠`],
    ])('finds a patient by %s, at its own hospital only', async (_label, q) => {
      expect(await idsOf(role, { q })).toEqual([here.publicId]);
      const csv = await csvOf(role, { q });
      expect(csv).toContain(here.publicId);
      expect(csv).not.toContain(elsewhere.publicId);
      expectNoClearIdentity(csv);
    });

    it.each(['Zephyrine', 'Quillfeathe', 'Z', 'Zephyrine%', '%', 'Zephyrine_Quillfeather', '6455', '733', '0100'])(
      'does not match part of an identifier: %s',
      async (q) => {
        for (const query of [{ q }, { q, scope: 'name' }]) {
          expect(await idsOf(role, query)).toEqual([]);
          expect(await csvOf(role, query)).not.toContain(here.publicId);
        }
      },
    );

    it.each([
      ['q', { q: MRN }],
      ['q', { q: '918273-645' }],
      ['q', { q: PHONE }],
      ['q', { q: '+201007339152' }],
      ['q', { q: '1007339' }],
      ['q', { q: '٩١٨٢٧٣-٦٤٥' }],
      ['q', { q: '+٢٠١٠٠٧٣٣٩١٥٢' }],
      ['scope', { q: MRN, scope: 'mrn' }],
      ['scope', { q: '%', scope: 'mrn' }],
      ['scope', { q: PHONE, scope: 'phone' }],
      ['scope', { q: '733', scope: 'phone' }],
      ['scope', { q: NAME, scope: 'phone' }],
      ['scope', { scope: 'mrn' }],
    ])('refuses a phone number or an MRN as the term, on the list and the export: %s %o', async (field, query) => {
      for (const response of [await list(role, query), await exported(role, query)]) {
        expect(response.status, response.text).toBe(422);
        expect(errorBody(response).code).toBe('directory_search_not_allowed');
        expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual([field]);
        expect(response.text).not.toContain(here.publicId);
      }
    });

    it('answers a phone number or an MRN that exists exactly as one that does not', async () => {
      for (const [real, unknown] of [
        [MRN, '000000-0000'],
        [PHONE, '+20 100 000 0000'],
      ] as const) {
        const [one, other] = [await list(role, { q: real }), await list(role, { q: unknown })];
        expect(one.status).toBe(other.status);
        expect(one.body).toEqual(other.body);
      }
    });

    // A name scope searches names only: identifiers typed under it match nobody.
    it.each([MRN, PHONE])('matches nobody for %s under the name scope', async (q) => {
      expect(await idsOf(role, { q, scope: 'name' })).toEqual([]);
    });

    it.each([
      ['status', 'active'],
      ['gender', 'female'],
      ['riskLevel', 'high'],
      ['condition', 'diabetes'],
      ['ageMin', '30'],
      ['ageMax', '50'],
      ['lastVisitFrom', '2026-01-01T00:00:00Z'],
      ['lastVisitTo', '2026-12-31T00:00:00Z'],
      ['hasUpcoming', 'true'],
      ['bloodType', 'O+'],
      ['allergy', 'severe'],
      ['sort', 'name:desc'],
      ['sort', 'lastVisit:desc'],
      ['sort', 'registered:desc'],
    ])('refuses the %s=%s parameter on the list and the export', async (name, value) => {
      for (const response of [
        await list(role, { [name]: value }),
        await exported(role, { q: here.publicId, [name]: value }),
      ]) {
        expect(response.status, response.text).toBe(422);
        expect(errorBody(response).code).toBe('directory_filter_not_allowed');
        expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual([name]);
        expect(response.text).not.toContain(here.publicId);
      }
    });

    it('orders rows by the patient id it shows, not by name', async () => {
      const response = await list(role, { q: `PT-T${TAG}` });
      const ids = dataOf<{ items: MaskedRow[] }>(response).items.map((row) => row.patientId);
      expect(ids).toEqual([here.publicId, firstByName.publicId]);
    });
  });

  it('answers each hospital with its own patient', async () => {
    for (const who of ['receptionB', 'hospitalAdminB']) {
      expect(await idsOf(who, { q: NAME })).toEqual([elsewhere.publicId]);
    }
  });

  it.each([
    ['platformAdmin', 200], // an empty directory
    ['nurse', 403],
  ] as const)('holds nobody for %s', async (who, status) => {
    for (const response of [
      await list(who, { q: NAME }),
      await list(who),
      await exported(who, { q: NAME }),
      await exported(who),
    ]) {
      expect(response.status).toBe(status);
      expect(response.text).not.toContain(here.publicId);
      expect(response.text).not.toContain(elsewhere.publicId);
      expectNoClearIdentity(response.text);
    }
  });
});

describe('a treating doctor’s own list', () => {
  it.each([
    { q: 'Zephyrine' },
    { q: 'quillf' },
    { q: '733 9152', scope: 'phone' },
    { q: PHONE },
    { q: MRN },
    { q: '918273-64' },
    { q: `PT-T${TAG}0` },
    { gender: 'female' },
    { bloodType: 'O+' },
    { ageMin: '30', ageMax: '60' },
    { sort: 'lastVisit:desc' },
    { sort: 'name:desc' },
  ])('keeps partial search, filters and order: %o', async (query) => {
    expect(await idsOf('doctorA', query)).toEqual([here.publicId]);
    const csv = await csvOf('doctorA', query);
    expect(csv).toContain(NAME);
    expect(csv).toContain(MRN);
    expect(csv).not.toContain(elsewhere.publicId);
  });

  it('shows a doctor at another hospital neither patient', async () => {
    expect(await idsOf('doctorB', { q: 'Zephyrine' })).toEqual([]);
    expect(await idsOf('doctorB', { q: NAME })).toEqual([]);
  });
});


describe('the queue and the waiting room', () => {
  const PERSON = 'Marisol Tanglewood';
  const REASON = 'pia-visit-reason';
  const QUEUE_KEYS = [
    'delayed', 'enqueuedAt', 'estimatedMinutes', 'id', 'patientMrn', 'patientName',
    'priority', 'reason', 'roomId', 'ticket', 'waitingMinutes',
  ];
  const WAITING_KEYS = [
    'appointmentId', 'appointmentTime', 'area', 'checkedInAt', 'id', 'patientMrn', 'patientName',
    'status', 'waitingMinutes',
  ];
  const ids: Record<'/queue' | '/waiting-room', string> = { '/queue': '', '/waiting-room': '' };
  const PATHS = ['/queue', '/waiting-room'] as const;

  const read = (who: string, path: string) =>
    request(harness.server).get(`${API}/administration${path}`).set(as(tokens[who]!));
  const act = (who: string, path: string) =>
    request(harness.server).post(`${API}/administration${path}`).set(as(tokens[who]!)).send({});

  beforeAll(async () => {
    const row = { hospitalId: hospitalA, patientId: here.id, patientName: PERSON };
    ids['/queue'] = (
      await harness.prisma.db.queueEntry.create({
        data: { ...row, ticket: 'PIA-001', reason: REASON, estimatedMinutes: 10 },
        select: { id: true },
      })
    ).id;
    ids['/waiting-room'] = (
      await harness.prisma.db.waitingRoomEntry.create({ data: { ...row, area: 'Main' }, select: { id: true } })
    ).id;
  });

  afterAll(async () => {
    await harness.prisma.db.queueEntry.deleteMany({ where: { patientId: here.id } });
    await harness.prisma.db.waitingRoomEntry.deleteMany({ where: { patientId: here.id } });
  });

  const rowOf = async (who: string, path: (typeof PATHS)[number]) => {
    const response = await read(who, path);
    expect(response.status, response.text).toBe(200);
    // Neither list carries a phone number, an MRN or the visit reason.
    for (const hidden of [PHONE, '9152', MRN, REASON, here.publicId]) expect(response.text).not.toContain(hidden);
    return dataOf<Record<string, unknown>[]>(response).find((row) => row['id'] === ids[path]);
  };

  it.each(PATHS)('%s names the patient to reception and masks the name for the Hospital Admin', async (path) => {
    const keys = path === '/queue' ? QUEUE_KEYS : WAITING_KEYS;
    const desk = await rowOf('reception', path);
    expect(Object.keys(desk!).sort()).toEqual(keys);
    expect(desk!['patientName']).toBe(PERSON);

    const admin = await rowOf('hospitalAdmin', path);
    expect(Object.keys(admin!).sort()).toEqual(keys);
    expect(admin!['patientName']).toBe(maskName(PERSON));
    expect((await read('hospitalAdmin', path)).text).not.toContain('Tanglewood');
  });

  it.each(PATHS)('%s shows another hospital no row, and refuses every other role', async (path) => {
    for (const who of ['receptionB', 'hospitalAdminB']) expect(await rowOf(who, path)).toBeUndefined();
    for (const who of ['platformAdmin', 'doctorA', 'nurse', 'laboratory', 'pharmacy']) {
      const response = await read(who, path);
      expect(response.status, who).toBe(403);
      expect(response.text).not.toContain('Marisol');
    }
  });

  it('masks the name on the row an action answers with too', async () => {
    for (const action of ['call', 'seat']) {
      const response = await act('hospitalAdmin', `/waiting-room/${ids['/waiting-room']}/${action}`);
      expect(response.status, response.text).toBe(200);
      expect(dataOf<{ patientName: string }>(response).patientName).toBe(maskName(PERSON));
    }
    const { id: departmentId } = await harness.prisma.department.findFirstOrThrow({ select: { id: true } });
    const room = await harness.prisma.room.create({
      data: { name: `PIA ${here.publicId}`, kind: 'CONSULTATION', capacity: 1, departmentId, hospitalId: hospitalA },
      select: { id: true },
    });
    const assigned = await request(harness.server)
      .post(`${API}/administration/queue/${ids['/queue']}/assign-room`)
      .set(as(tokens['hospitalAdmin']!))
      .send({ roomId: room.id });
    await harness.prisma.db.queueEntry.updateMany({ where: { roomId: room.id }, data: { roomId: null } });
    await harness.prisma.room.delete({ where: { id: room.id } });
    expect(assigned.status, assigned.text).toBe(200);
    expect(assigned.text).not.toContain('Tanglewood');
  });
});

describe('the audit row of an identity reveal', () => {
  const REASON = 'Confirming identity before a referral letter';
  const reveal = (who: string, id: string) =>
    request(harness.server)
      .post(`${API}/patients/${id}/reveal`)
      .set(as(tokens[who]!))
      .send({ category: 'clinical-review', reason: REASON });

  it('names the hospital, the session, the actor and the purpose', async () => {
    const response = await reveal('doctorA', here.publicId);
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    const user = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('pia-doctor-a') },
      select: { id: true },
    });
    const session = await harness.prisma.session.findFirstOrThrow({
      where: { userId: user.id },
      select: { id: true },
    });
    const rows = await harness.prisma.auditEvent.findMany({
      where: { actorId: user.id, eventType: 'patient_identity.reveal' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      hospitalId: hospitalA,
      sessionId: session.id,
      actorId: user.id,
      target: `patient:${here.publicId}`,
    });
    expect(JSON.stringify(rows[0]?.payload)).toContain('clinical-review');
    expect(JSON.stringify(rows[0])).not.toContain(REASON);
    expectNoClearIdentity(JSON.stringify(rows[0]));
  });

  it('is read by that hospital’s administrator and by no other hospital’s', async () => {
    const read = (who: string) =>
      request(harness.server)
        .get(`${API}/audit-events`)
        .query({ pageSize: 200, category: 'security' })
        .set(as(tokens[who]!));
    // This run's own row: the ledger keeps those of earlier runs.
    const actor = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('pia-doctor-a') },
      select: { id: true },
    });
    const { id } = await harness.prisma.auditEvent.findFirstOrThrow({
      where: { eventType: 'patient_identity.reveal', actorId: actor.id },
      select: { id: true },
    });
    const own = await read('hospitalAdmin');
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    expect(JSON.stringify(own.body)).toContain(id);
    const other = await read('hospitalAdminB');
    expect(other.status, JSON.stringify(other.body)).toBe(200);
    expect(JSON.stringify(other.body)).not.toContain(id);
  });

  it('is not written for a refused reveal', async () => {
    const before = await harness.prisma.auditEvent.count({
      where: { eventType: 'patient_identity.reveal', target: `patient:${here.publicId}` },
    });
    expect((await reveal('doctorB', here.publicId)).status).toBe(404);
    for (const who of [...DIRECTORY_ROLES, 'nurse', 'platformAdmin']) {
      const response = await reveal(who, here.publicId);
      expect([403, 404], who).toContain(response.status);
      expectNoClearIdentity(JSON.stringify(response.body));
    }
    const after = await harness.prisma.auditEvent.count({
      where: { eventType: 'patient_identity.reveal', target: `patient:${here.publicId}` },
    });
    expect(after).toBe(before);
  });
});
