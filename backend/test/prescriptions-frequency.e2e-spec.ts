/**
 * The catalogue's frequencies, held by the server (#483).
 *
 * The web form already refused an unlisted frequency; the API accepted any
 * text ("Every hour", "sometimes") and signed it without a warning. What the
 * catalogue lists passes, anything else is refused on create, sign and renew.
 * This is not a dose check.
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

const create = (medication: CatalogueRow, frequency: string) =>
  post(PRESCRIPTIONS, {
    patientId,
    medicationId: medication.id,
    strength: medication.strengths[0]?.strength,
    dosage: medication.strengths[0]?.strength,
    frequency,
    durationDays: 7,
    quantity: 7,
    refillsAllowed: 0,
    instructions: 'As directed.',
  });

const stored = () => harness.prisma.prescription.count({ where: { patient: { publicId: patientId } } });

/** A prescription from before the rule: written straight to the table. */
const makeLegacy = (publicId: string, frequency: string) =>
  harness.prisma.prescription.update({ where: { publicId }, data: { frequency } });

beforeAll(async () => {
  harness = await createAuthHarness('rx-frequency');

  const email = testEmail('rx-frequency');
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));
  token = dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const chart = await post('/api/v1/patients', {
    fullName: 'Layla Morsi',
    dateOfBirth: '1988-04-12',
    gender: 'female',
    bloodType: 'A+',
    phone: '+20 100 777 1234',
    allergies: [],
    chronicConditions: [],
  });
  expect(chart.status).toBe(201);
  patientId = dataOf<{ id: string }>(chart).id;

  catalogue = await harness.prisma.medication.findMany({
    where: { name: { in: ['Amoxil', 'Glucophage', 'Lipitor', 'Coumadin', 'Eltroxin'] } },
    select: { id: true, name: true, frequencies: true, strengths: { select: { strength: true } } },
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
  it('accepts every frequency the catalogue lists, for every seeded medication', async () => {
    const pairs = catalogue.flatMap((row) => row.frequencies.map((frequency) => ({ row, frequency })));
    expect(pairs.length).toBe(7);

    for (const { row, frequency } of pairs) {
      const response = await create(row, frequency);
      expect(response.status, `${row.name}: ${frequency}`).toBe(201);
      expect(dataOf<{ frequency: string }>(response).frequency).toBe(frequency);
    }
  });

  it.each(['Every hour', 'sometimes', 'three times daily', 'Three times daily, or more', 'Once daily at night'])(
    'refuses "%s" for Amoxil, names the listed ones, and stores nothing',
    async (frequency) => {
      const before = await stored();
      const response = await create(drug('Amoxil'), frequency);

      expect(response.status).toBe(422);
      expect(errorBody(response).fieldErrors?.['frequency']).toEqual([
        'This frequency is not listed for this medication. Listed: Twice daily, Three times daily.',
      ]);
      expect(await stored()).toBe(before);
    },
  );

  it('refuses a medication whose catalogue entry lists no frequency', async () => {
    const empty = await harness.prisma.medication.create({
      data: {
        name: `NoFrequency-${String(Date.now())}`,
        genericName: 'Synthetic',
        category: 'ANTIBIOTICS',
        form: 'TABLET',
        route: 'ORAL',
        manufacturer: 'Synthetic',
        strengths: { create: { strength: '10 mg', position: 0 } },
      },
      select: { id: true, name: true, frequencies: true, strengths: { select: { strength: true } } },
    });
    try {
      const response = await create(empty, 'Once daily');
      expect(response.status).toBe(422);
      expect(errorBody(response).fieldErrors?.['frequency']?.[0]).toMatch(/lists no frequency/);
    } finally {
      await harness.prisma.medication.delete({ where: { id: empty.id } });
    }
  });
});

describe('a prescription stored before the rule', () => {
  it('cannot be signed, stays a draft, and signs once the frequency is a listed one', async () => {
    const { id } = dataOf<{ id: string }>(await create(drug('Amoxil'), 'Twice daily'));
    await makeLegacy(id, 'Every hour');

    const refused = await post(`${PRESCRIPTIONS}/${id}/sign`);
    expect(refused.status).toBe(422);
    expect(errorBody(refused).fieldErrors?.['frequency']?.[0]).toMatch(/not listed for this medication/);
    expect(
      await harness.prisma.prescription.findUniqueOrThrow({
        where: { publicId: id },
        select: { status: true, signedAt: true },
      }),
    ).toEqual({ status: 'DRAFT', signedAt: null });

    await makeLegacy(id, 'Twice daily');
    expect((await post(`${PRESCRIPTIONS}/${id}/sign`)).status).toBe(200);
  });

  it('cannot be renewed, stays readable, and renews once the frequency is a listed one', async () => {
    const { id } = dataOf<{ id: string }>(await create(drug('Glucophage'), 'Twice daily'));
    expect((await post(`${PRESCRIPTIONS}/${id}/sign`)).status).toBe(200);
    await makeLegacy(id, 'sometimes');

    const before = await stored();
    const refused = await post(`${PRESCRIPTIONS}/${id}/renew`);
    expect(refused.status).toBe(422);
    expect(await stored()).toBe(before);

    const read = await request(harness.server)
      .get(`${PRESCRIPTIONS}/${id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(dataOf<{ status: string; frequency: string }>(read)).toMatchObject({
      status: 'active',
      frequency: 'sometimes',
    });

    await makeLegacy(id, 'Twice daily');
    const renewed = await post(`${PRESCRIPTIONS}/${id}/renew`);
    expect(renewed.status).toBe(201);
    expect(dataOf<{ frequency: string }>(renewed).frequency).toBe('Twice daily');
  });
});
