/**
 * The dose of a prescription is the strength that was chosen (#483).
 *
 * The web form always sends the chosen strength as the dose. The API stored
 * and signed any other text ("xyz", "20 capsules") without a warning. These
 * tests hold the server to what the form sends, on create, sign and renew.
 *
 * This is not a dose limit: no number here is a clinical maximum. What still
 * needs a clinical decision is pinned in the last block.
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

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PASSWORD = 'Medora123!';
const PRESCRIPTIONS = '/api/v1/prescriptions';

interface CatalogueRow {
  readonly id: string;
  readonly name: string;
  readonly frequencies: string[];
  readonly strengths: { strength: string }[];
}

let harness: AuthHarness;
let token = '';
let patientId = '';
let catalogue: CatalogueRow[] = [];

const post = (path: string, body: Record<string, unknown> = {}) =>
  request(harness.server).post(path).set('Authorization', `Bearer ${token}`).send(body);

const drug = (name: string): CatalogueRow => {
  const row = catalogue.find((entry) => entry.name === name);
  if (row === undefined) throw new Error(`${name} is not in the seeded catalogue`);
  return row;
};

const draftOf = (medication: CatalogueRow, overrides: Record<string, unknown> = {}) => {
  const strength = medication.strengths[0]?.strength;
  return {
    patientId,
    medicationId: medication.id,
    strength,
    dosage: strength,
    frequency: medication.frequencies[0],
    durationDays: 7,
    quantity: 7,
    refillsAllowed: 0,
    instructions: 'As directed.',
    ...overrides,
  };
};

const create = (medication: CatalogueRow, overrides: Record<string, unknown> = {}) =>
  post(PRESCRIPTIONS, draftOf(medication, overrides));

const stored = () => harness.prisma.prescription.count({ where: { patient: { publicId: patientId } } });

/** A prescription from before the rule: written straight to the table. */
const makeLegacy = (publicId: string, dosage: string) =>
  harness.prisma.prescription.update({ where: { publicId }, data: { dosage } });

const REFUSAL = /^The dose must be the chosen strength/;

beforeAll(async () => {
  harness = await createAuthHarness('rx-dose');

  const email = testEmail('rx-dose');
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));
  token = dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const chart = await post('/api/v1/patients', {
    fullName: 'Mona Sabry',
    dateOfBirth: '1988-04-12',
    gender: 'female',
    bloodType: 'A+',
    phone: '+20 100 777 4321',
    allergies: [],
    chronicConditions: [],
  });
  expect(chart.status).toBe(201);
  patientId = dataOf<{ id: string }>(chart).id;

  catalogue = await harness.prisma.medication.findMany({
    where: { name: { in: ['Amoxil', 'Glucophage', 'Lipitor', 'Coumadin', 'Eltroxin'] } },
    select: { id: true, name: true, frequencies: true, strengths: { select: { strength: true }, orderBy: { position: 'asc' } } },
  });
});

afterAll(async () => {
  if (harness === undefined) return;
  const where = { patient: { publicId: patientId } };
  await harness.prisma.patientMedication.deleteMany({ where });
  await harness.prisma.prescription.deleteMany({ where });
  const charts = await harness.prisma.patient.findMany({ where: { publicId: patientId }, select: { id: true } });
  await purgeHospitalRecords(harness.prisma, charts.map((row) => row.id));
  await harness.prisma.patient.deleteMany({ where: { publicId: patientId } });
  await harness.close();
});

describe('creating a prescription', () => {
  it('accepts every catalogue strength as its own dose, for every seeded medication', async () => {
    const pairs = catalogue.flatMap((row) => row.strengths.map(({ strength }) => ({ row, strength })));
    expect(pairs.length).toBeGreaterThanOrEqual(5);

    for (const { row, strength } of pairs) {
      const response = await create(row, { strength, dosage: strength });
      expect(response.status, `${row.name}: ${strength}`).toBe(201);
      expect(dataOf<{ dosage: string }>(response).dosage).toBe(strength);
    }
  });

  it.each([
    ['no amount at all', 'xyz'],
    ['a count of units', '20 capsules'],
    ['a multiple of the strength', '50000 mg'],
    ['zero', '0 mg'],
    ['a negative amount', '-500 mg'],
    ['another unit', '500 g'],
    ['another spelling', '500mg'],
  ])('refuses %s ("%s") for Amoxil 500 mg, and stores nothing', async (_what, dosage) => {
    const before = await stored();
    const response = await create(drug('Amoxil'), { strength: '500 mg', dosage });

    expect(response.status).toBe(422);
    expect(errorBody(response).fieldErrors?.['dosage']).toEqual([
      'The dose must be the chosen strength: 500 mg.',
    ]);
    expect(await stored()).toBe(before);
  });

  it('refuses a listed strength that is not the one chosen', async () => {
    const amoxil = drug('Amoxil');
    const other = amoxil.strengths.find(({ strength }) => strength !== '500 mg')?.strength;
    expect(other).toBeDefined();

    const response = await create(amoxil, { strength: '500 mg', dosage: other });
    expect(response.status).toBe(422);
    expect(errorBody(response).fieldErrors?.['dosage']?.[0]).toMatch(REFUSAL);
  });
});

describe('a prescription stored before the rule', () => {
  it('cannot be signed, stays a draft, and signs once the dose is its strength', async () => {
    const { id } = dataOf<{ id: string }>(await create(drug('Amoxil')));
    const strength = drug('Amoxil').strengths[0]?.strength ?? '';
    await makeLegacy(id, '20 capsules');

    const refused = await post(`${PRESCRIPTIONS}/${id}/sign`);
    expect(refused.status).toBe(422);
    expect(errorBody(refused).fieldErrors?.['dosage']?.[0]).toMatch(REFUSAL);
    expect(
      await harness.prisma.prescription.findUniqueOrThrow({
        where: { publicId: id },
        select: { status: true, signedAt: true },
      }),
    ).toEqual({ status: 'DRAFT', signedAt: null });

    await makeLegacy(id, strength);
    expect((await post(`${PRESCRIPTIONS}/${id}/sign`)).status).toBe(200);
  });

  it('cannot be renewed, and stays readable as it was written', async () => {
    const { id } = dataOf<{ id: string }>(await create(drug('Glucophage')));
    expect((await post(`${PRESCRIPTIONS}/${id}/sign`)).status).toBe(200);
    await makeLegacy(id, 'xyz');

    const before = await stored();
    const refused = await post(`${PRESCRIPTIONS}/${id}/renew`);
    expect(refused.status).toBe(422);
    expect(errorBody(refused).fieldErrors?.['dosage']?.[0]).toMatch(REFUSAL);
    expect(await stored()).toBe(before);

    const read = await request(harness.server)
      .get(`${PRESCRIPTIONS}/${id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(dataOf<{ status: string; dosage: string }>(read)).toMatchObject({
      status: 'active',
      dosage: 'xyz',
    });
  });
});

/**
 * Known gaps, kept visible. No rule may be written for them without an
 * approved source or a Clinical Lead decision; whoever adds one changes the
 * expectation here.
 */
describe('still accepted, waiting for a clinical decision (#483)', () => {
  it('signs 1000 units for one day, and says only that the dose was not checked', async () => {
    const lipitor = drug('Lipitor');
    const check = await post(`${PRESCRIPTIONS}/safety-check`, {
      patientId,
      medicationId: lipitor.id,
      dosage: lipitor.strengths[0]?.strength,
    });
    expect(check.status).toBe(200);
    expect(dataOf<Record<string, unknown>>(check)).toMatchObject({ warnings: [], notChecked: ['dosage'] });

    const created = await create(lipitor, { durationDays: 1, quantity: 1_000 });
    expect(created.status).toBe(201);
    const { id } = dataOf<{ id: string }>(created);
    expect((await post(`${PRESCRIPTIONS}/${id}/sign`)).status).toBe(200);
  });
});
