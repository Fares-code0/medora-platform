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
      expect((await sign(id)).status).toBe(200);
      expect(await statusOf(id)).toBe('ACTIVE');
    },
  );

  it('recorded after a clear check, it does not stop the signature either, though the doctor never saw it', async () => {
    const patientId = await chart();
    const id = await draft(patientId);
    expect(await check(patientId)).toEqual([]);

    expect((await post(`/api/v1/patients/${patientId}/allergies`, { allergen: 'Penicillins', ...SEVERE })).status).toBe(201);
    expect((await sign(id)).status).toBe(200);
  });
});

describe('KNOWN GAP: an allergy written in an earlier visit record is signed, with a notice', () => {
  it('even "Penicillin" itself, and the notice does not name it', async () => {
    const patientId = await chart();
    const visit = await post('/api/v1/medical-records', {
      patientId,
      visitDate: '2026-09-10T09:00:00.000Z',
      visitType: 'Consultation',
      priority: 'normal',
      chiefComplaint: 'Persistent headache for two weeks',
      historyOfPresentIllness: 'Gradual onset.',
      physicalExamination: 'Alert and oriented.',
      allergies: [{ allergen: 'Penicillin', ...SEVERE }],
    });
    expect(visit.status, JSON.stringify(visit.body)).toBe(201);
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
