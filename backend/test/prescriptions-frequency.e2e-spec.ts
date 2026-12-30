/**
 * The catalogue's frequencies, held by the server (#483).
 *
 * The web form already refused an unlisted frequency; the API accepted any
 * text ("Every hour", "sometimes") and signed it without a warning. For a new
 * prescription, what the catalogue lists passes and anything else is refused.
 * One stored already is signed and renewed as it is (owner decision
 * 2026-12-28), through every other check. This is not a dose check.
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
  soleRecordOf,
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

/** Ends a signed course, so that the next test does not meet it as a duplicate or an interaction. */
async function endCourse(publicId: string): Promise<void> {
  const ended = await post(`${PRESCRIPTIONS}/${publicId}/discontinue`, { reason: 'Course finished' });
  expect(ended.status, JSON.stringify(ended.body)).toBe(200);
}

async function signIn(local: string, hospital: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, hospital));
  return dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
}

beforeAll(async () => {
  harness = await createAuthHarness('rx-frequency');

  token = await signIn('rx-frequency', 'a');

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

describe('a prescription stored before the rule keeps working', () => {
  it.each(['Every hour', 'sometimes', '3x/day'])('a draft that says "%s" is signed with its text unchanged', async (text) => {
    const { id } = dataOf<{ id: string }>(await create(drug('Amoxil'), 'Twice daily'));
    await makeLegacy(id, text);

    const signed = await post(`${PRESCRIPTIONS}/${id}/sign`);
    expect(signed.status, JSON.stringify(signed.body)).toBe(200);
    expect(dataOf<{ status: string; frequency: string }>(signed)).toMatchObject({
      status: 'active',
      frequency: text,
    });
    await endCourse(id);
  });

  it('is renewed as a draft with its text unchanged, and only signing makes that one active', async () => {
    const { id } = dataOf<{ id: string }>(await create(drug('Glucophage'), 'Twice daily'));
    expect((await post(`${PRESCRIPTIONS}/${id}/sign`)).status).toBe(200);
    await makeLegacy(id, 'sometimes');

    const response = await post(`${PRESCRIPTIONS}/${id}/renew`);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const renewal = dataOf<{ id: string; status: string; frequency: string }>(response);
    expect(renewal).toMatchObject({ status: 'draft', frequency: 'sometimes' });
    expect(renewal.id).not.toBe(id);

    // The course being renewed has ended; two at once would be a duplicate.
    await endCourse(id);
    const signed = await post(`${PRESCRIPTIONS}/${renewal.id}/sign`);
    expect(signed.status, JSON.stringify(signed.body)).toBe(200);
    await endCourse(renewal.id);
  });

  it('does not open the door for a new one: the same text is still refused on create', async () => {
    const before = await stored();
    expect((await create(drug('Glucophage'), 'sometimes')).status).toBe(422);
    expect(await stored()).toBe(before);
  });
});

/** Only the frequency check was lifted. Each of these held before #486 too. */
describe('an old prescription with an unlisted frequency still meets every other check', () => {
  const legacyDraft = async (medication: string): Promise<string> => {
    const { id } = dataOf<{ id: string }>(await create(drug(medication), drug(medication).frequencies[0]!));
    await makeLegacy(id, 'sometimes');
    return id;
  };
  const expectStillDraft = async (publicId: string) =>
    expect(
      await harness.prisma.prescription.findUniqueOrThrow({
        where: { publicId },
        select: { status: true, signedAt: true },
      }),
    ).toEqual({ status: 'DRAFT', signedAt: null });

  it('a recorded allergy blocks the signature, with no override', async () => {
    const id = await legacyDraft('Amoxil');
    const patient = await harness.prisma.patient.findUniqueOrThrow({
      where: { publicId: patientId },
      select: { id: true },
    });
    const allergy = await harness.prisma.patientAllergy.create({
      data: {
        ...(await soleRecordOf(harness.prisma, patient.id)),
        patientId: patient.id,
        allergen: 'Penicillin',
        severity: 'SEVERE',
        reaction: 'Anaphylaxis',
      },
      select: { id: true },
    });
    try {
      for (const body of [{}, { acknowledgedWarningIds: ['any'], reason: 'Mild, long ago.' }]) {
        const refused = await post(`${PRESCRIPTIONS}/${id}/sign`, body);
        expect(refused.status).toBe(409);
        expect(errorBody(refused).code).toBe('allergy_conflict');
      }
      await expectStillDraft(id);
    } finally {
      await harness.prisma.patientAllergy.delete({ where: { id: allergy.id } });
    }
  });

  it('a severe interaction still needs an acknowledgment', async () => {
    const live = dataOf<{ id: string }>(await create(drug('Coumadin'), drug('Coumadin').frequencies[0]!)).id;
    expect((await post(`${PRESCRIPTIONS}/${live}/sign`)).status).toBe(200);
    const id = await legacyDraft('Amoxil');

    const refused = await post(`${PRESCRIPTIONS}/${id}/sign`);
    expect(refused.status).toBe(409);
    expect(errorBody(refused).code).toBe('acknowledgment_required');
    await expectStillDraft(id);
    await endCourse(live);
  });

  it('another doctor, of the same hospital or of another, can neither sign nor renew it', async () => {
    const draft = await legacyDraft('Amoxil');
    const course = dataOf<{ id: string }>(await create(drug('Lipitor'), drug('Lipitor').frequencies[0]!)).id;
    expect((await post(`${PRESCRIPTIONS}/${course}/sign`)).status).toBe(200);
    await makeLegacy(course, 'sometimes');
    const before = await stored();

    for (const hospital of ['a', 'b']) {
      const other = await signIn(`rx-frequency-${hospital}`, hospital);
      const as = (path: string) =>
        request(harness.server).post(path).set('Authorization', `Bearer ${other}`).send({});
      expect((await as(`${PRESCRIPTIONS}/${draft}/sign`)).status, hospital).toBe(404);
      expect((await as(`${PRESCRIPTIONS}/${course}/renew`)).status, hospital).toBe(404);
    }
    await expectStillDraft(draft);
    expect(await stored()).toBe(before);
    await endCourse(course);
  });

  it('a draft cannot be renewed', async () => {
    const refused = await post(`${PRESCRIPTIONS}/${await legacyDraft('Amoxil')}/renew`);
    expect(refused.status).toBe(409);
    expect(errorBody(refused).code).toBe('invalid_status_transition');
  });
});
