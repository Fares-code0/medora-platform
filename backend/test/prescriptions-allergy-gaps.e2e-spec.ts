/**
 * Which recorded allergies stop a prescription today, and which do not (#477).
 *
 * Amoxil is of the class "Penicillin". Every allergy below is written the way
 * a clinician might write it. The second and third blocks are KNOWN GAPS: the
 * medicine is still signed. They are pinned so that they stay visible and
 * nobody closes one by guessing which terms mean the same allergy; that list
 * is the Clinical Lead's. Whoever builds it moves the rows to the first block.
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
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

const PASSWORD = 'Medora123!';
const PRESCRIPTIONS = '/api/v1/prescriptions';
const SEVERE = { severity: 'severe', reaction: 'Anaphylaxis' };

interface Warning {
  readonly kind: string;
  readonly severity: string;
  readonly blocking: boolean;
  readonly against: string[];
}

let harness: AuthHarness;
let token = '';
let amoxilId = '';
let strength = '';
const charts: string[] = [];

const post = (path: string, body: Record<string, unknown> = {}) =>
  request(harness.server).post(path).set('Authorization', `Bearer ${token}`).send(body);

async function chart(allergens: readonly string[] = []): Promise<string> {
  const response = await post('/api/v1/patients', {
    fullName: 'Layla Morsi',
    dateOfBirth: '1988-04-12',
    gender: 'female',
    bloodType: 'A+',
    phone: '+20 100 777 1234',
    allergies: allergens.map((allergen) => ({ allergen, ...SEVERE })),
    chronicConditions: [],
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const { id } = dataOf<{ id: string }>(response);
  charts.push(id);
  return id;
}

async function check(patientId: string): Promise<readonly Warning[]> {
  const response = await post(`${PRESCRIPTIONS}/safety-check`, { patientId, medicationId: amoxilId });
  expect(response.status).toBe(200);
  return dataOf<{ warnings: Warning[] }>(response).warnings;
}

async function draft(patientId: string): Promise<string> {
  const response = await post(PRESCRIPTIONS, {
    patientId,
    medicationId: amoxilId,
    strength,
    dosage: strength,
    frequency: 'Twice daily',
    durationDays: 7,
    quantity: 14,
    refillsAllowed: 0,
    instructions: 'As directed.',
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return dataOf<{ id: string }>(response).id;
}

const sign = (id: string) => post(`${PRESCRIPTIONS}/${id}/sign`);

const statusOf = async (publicId: string) =>
  (await harness.prisma.prescription.findUniqueOrThrow({ where: { publicId }, select: { status: true } })).status;

/** The warning rows as the signature stored them, every column. */
const storedWarnings = (publicId: string) =>
  harness.prisma.prescriptionSafetyWarning.findMany({ where: { prescription: { publicId } } });

/** An allergy that another hospital recorded, or (without a hospital) a legacy row. */
async function recordedElsewhere(publicId: string, allergen: string, hospitalId?: string): Promise<void> {
  const { id: patientId } = await harness.prisma.patient.findUniqueOrThrow({ where: { publicId }, select: { id: true } });
  await harness.prisma.patientAllergy.create({
    data: {
      patientId,
      allergen,
      severity: 'SEVERE',
      reaction: 'Anaphylaxis',
      ...(hospitalId === undefined
        ? {}
        : { hospitalId, hospitalMedicalRecordId: await recordPatientAt(harness.prisma, patientId, hospitalId) }),
    },
  });
}

async function visitWithAllergy(patientId: string, allergen: string): Promise<void> {
  const visit = await post('/api/v1/medical-records', {
    patientId,
    visitDate: '2026-09-10T09:00:00.000Z',
    visitType: 'Consultation',
    priority: 'normal',
    chiefComplaint: 'Persistent headache for two weeks',
    historyOfPresentIllness: 'Gradual onset.',
    physicalExamination: 'Alert and oriented.',
    allergies: [{ allergen, ...SEVERE }],
  });
  expect(visit.status, JSON.stringify(visit.body)).toBe(201);
}

beforeAll(async () => {
  harness = await createAuthHarness('rx-allergy-gaps');
  const email = testEmail('rx-allergy-gaps');
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));
  token = dataOf<{ accessToken: string }>(
    await request(harness.server).post('/api/v1/auth/login').send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const amoxil = await harness.prisma.medication.findFirstOrThrow({
    where: { name: 'Amoxil' },
    select: { id: true, allergyClass: true, strengths: { select: { strength: true }, take: 1 } },
  });
  expect(amoxil.allergyClass).toBe('Penicillin');
  amoxilId = amoxil.id;
  strength = amoxil.strengths[0]?.strength ?? '';
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  const where = { patient: { publicId: { in: charts } } };
  await harness.prisma.patientMedication.deleteMany({ where });
  await harness.prisma.prescription.deleteMany({ where });
  await harness.prisma.medicalRecord.deleteMany({ where });
  const rows = await harness.prisma.patient.findMany({ where: { publicId: { in: charts } }, select: { id: true } });
  await purgeHospitalRecords(harness.prisma, rows.map((row) => row.id));
  await harness.prisma.patient.deleteMany({ where: { publicId: { in: charts } } });
  await harness.close();
});

describe('stops the prescription: the class, the generic name or the brand, exactly', () => {
  it.each(['Penicillin', ' penicillin ', 'Amoxicillin', 'AMOXIL'])('"%s"', async (allergen) => {
    const patientId = await chart([allergen]);
    const id = await draft(patientId);

    expect(await check(patientId)).toMatchObject([{ kind: 'allergy', severity: 'critical', blocking: true }]);
    const response = await sign(id);
    expect(response.status).toBe(409);
    expect(errorBody(response).code).toBe('allergy_conflict');
    expect(await statusOf(id)).toBe('DRAFT');
  });

  it('also when it is recorded after a clear check, before the signature', async () => {
    const patientId = await chart();
    const id = await draft(patientId);
    expect(await check(patientId)).toEqual([]);

    expect((await post(`/api/v1/patients/${patientId}/allergies`, { allergen: 'Penicillin', ...SEVERE })).status).toBe(201);
    expect((await sign(id)).status).toBe(409);
    expect(await statusOf(id)).toBe('DRAFT');
  });
});

describe('KNOWN GAP: an allergy written another way is signed, with a notice', () => {
  it.each(['Penicillins', 'Penicilin', 'Allergic to penicillin', 'بنسلين', 'Ampicillin', 'Augmentin'])(
    '"%s" is named in the notice, and does not stop the signature',
    async (allergen) => {
      const patientId = await chart([allergen]);
      const id = await draft(patientId);

      expect(await check(patientId)).toMatchObject([
        { kind: 'allergy', severity: 'info', blocking: false, against: [expect.stringContaining(allergen)] },
      ]);
      const signed = await sign(id);
      expect(signed.status).toBe(200);
      expect(await statusOf(id)).toBe('ACTIVE');
      // The signed prescription keeps what the check at the signature found.
      const stored = [expect.objectContaining({ severity: 'info', against: [`Recorded allergy: ${allergen}`] })];
      const read = await request(harness.server)
        .get(`${PRESCRIPTIONS}/${id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(dataOf<{ warnings: Warning[] }>(read).warnings).toEqual(stored);
    },
  );

  it('recorded after a clear check, it does not stop the signature either, though the doctor never saw it', async () => {
    const patientId = await chart();
    const id = await draft(patientId);
    expect(await check(patientId)).toEqual([]);

    expect((await post(`/api/v1/patients/${patientId}/allergies`, { allergen: 'Penicillins', ...SEVERE })).status).toBe(201);
    expect((await sign(id)).status).toBe(200);
    // What is stored is the check at the signature, not the one on screen.
    expect(await storedWarnings(id)).toMatchObject([{ severity: 'INFO', against: ['Recorded allergy: Penicillins'] }]);
  });
});

describe('what a signed prescription keeps of the allergies that were not matched', () => {
  const read200 = async (path: string) => {
    const response = await request(harness.server).get(path).set('Authorization', `Bearer ${token}`);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    return response;
  };

  it('the names on this hospital’s list; the others are counted, and another hospital’s is not mentioned', async () => {
    const patientId = await chart(['Penicillins']);
    await recordedElsewhere(patientId, 'Ampicillin');
    await recordedElsewhere(patientId, 'Augmentin', await fixtureHospital(harness.prisma, 'b'));
    await visitWithAllergy(patientId, 'Penicilin');
    const id = await draft(patientId);

    expect((await sign(id)).status).toBe(200);

    const rows = await storedWarnings(id);
    expect(rows.map((row) => row.against)).toEqual([
      [
        'Recorded allergy: Penicillins',
        '1 more: legacy record, source hospital unknown, not named here',
        '1 written only in a visit record, not named here',
      ],
    ]);
    for (const name of ['Ampicillin', 'Augmentin', 'Penicilin']) {
      expect(JSON.stringify(rows), name).not.toContain(name);
    }
  });

  it('stays as it was when the entry is taken off the list, and is in neither the export nor the audit trail', async () => {
    const patientId = await chart(['Penicillins']);
    const id = await draft(patientId);
    expect((await sign(id)).status).toBe(200);

    const [entry] = dataOf<{ id: string }[]>(await read200(`/api/v1/patients/${patientId}/allergies`));
    const removed = await request(harness.server)
      .delete(`/api/v1/patients/${patientId}/allergies/${entry?.id ?? ''}`)
      .set('Authorization', `Bearer ${token}`);
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);

    const read = dataOf<{ patient: { allergies: unknown[] }; warnings: Warning[] }>(
      await read200(`${PRESCRIPTIONS}/${id}`),
    );
    expect(read.patient.allergies).toEqual([]);
    expect(read.warnings.map((warning) => warning.against)).toEqual([['Recorded allergy: Penicillins']]);

    const file = (await read200(`${PRESCRIPTIONS}/export`)).text;
    expect(file).toContain(id);
    expect(file.split('\n').find((line) => line.includes(id))).not.toContain('Penicillins');
    const audit = await harness.prisma.auditEvent.findMany({
      where: { eventType: 'prescription.sign', target: { contains: id } },
    });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain('Penicillins');
  });
});

describe('KNOWN GAP: an allergy written in an earlier visit record is signed, with a notice', () => {
  it('even "Penicillin" itself, and the notice does not name it', async () => {
    const patientId = await chart();
    await visitWithAllergy(patientId, 'Penicillin');
    const id = await draft(patientId);

    expect(await check(patientId)).toMatchObject([
      {
        kind: 'allergy',
        severity: 'info',
        blocking: false,
        against: ['1 written only in a visit record, not named here'],
      },
    ]);
    // The visit does not add it to the patient's allergy list.
    expect(await harness.prisma.patientAllergy.count({ where: { patient: { publicId: patientId } } })).toBe(0);
    expect((await sign(id)).status).toBe(200);
  });
});
