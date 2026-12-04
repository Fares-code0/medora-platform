/**
 * #55 item 2: a resource at another hospital is refused exactly like one
 * that does not exist (ADR-022; pattern AST-F5).
 *
 * The response for "it exists, but at a hospital you do not practise at" and
 * the response for "there is no such row" must be byte-identical: status,
 * body and the content headers that would betray a different code path. Any
 * difference is an oracle that enumerates another hospital's identifiers.
 *
 * Fixture: hospitals A and B, one clinical doctor at each. The doctor at B
 * registers a patient, opens a medical record and orders a lab test through
 * the API, so every row is stamped with B the way production stamps it. The
 * doctor at A then asks for each of them, and for an identifier of the same
 * shape that names nothing.
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { destroyLabFixtures, orderTest } from './support/lab-fixture';

const PASSWORD = 'Medora123!';
const PATIENTS = '/api/v1/patients';
const RECORDS = '/api/v1/medical-records';
const LAB_ORDERS = '/api/v1/lab-orders';

let harness: AuthHarness;
const tokens: Record<string, string> = {};
const patients: string[] = [];
let foreignPatient = '';
let foreignRecord = '';
let foreignOrder = '';

const as = (who: string) => ({ Authorization: `Bearer ${tokens[who] ?? ''}` });

async function doctor(local: string, hospitalId: string): Promise<void> {
  const email = testEmail(local);
  expect((await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }))).status).toBe(
    201,
  );
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  tokens[local] = dataOf<{ accessToken: string }>(login).accessToken;
}

/**
 * A public identifier of the same shape and length as `existing` that names
 * no row: the trailing characters replaced, so a length- or prefix-dependent
 * message cannot tell the two apart either.
 */
function absentLike(existing: string): string {
  const keep = existing.slice(0, existing.length - 4);
  return `${keep}ZZZZ`;
}

/** What a client could compare: the status, the raw body and its framing. */
async function refusal(path: string, who: string) {
  const response = await request(harness.server).get(path).set(as(who));
  return {
    status: response.status,
    body: response.text,
    contentType: response.headers['content-type'],
    contentLength: response.headers['content-length'],
  };
}

beforeAll(async () => {
  harness = await createAuthHarness('iso404');
  const hospitalA = await fixtureHospital(harness.prisma, 'iso404a');
  const hospitalB = await fixtureHospital(harness.prisma, 'iso404b');
  await doctor('iso-a', hospitalA);
  await doctor('iso-b', hospitalB);

  const registered = await request(harness.server)
    .post(PATIENTS)
    .set(as('iso-b'))
    .send({
      fullName: 'Hospital B Isolation Patient',
      dateOfBirth: '1979-03-03',
      gender: 'male',
      bloodType: 'O+',
      phone: '+20 100 555 0144',
      allergies: [],
      chronicConditions: [],
    });
  expect(registered.status, JSON.stringify(registered.body)).toBe(201);
  foreignPatient = dataOf<{ id: string }>(registered).id;
  patients.push(foreignPatient);

  const record = await request(harness.server)
    .post(RECORDS)
    .set(as('iso-b'))
    .send({
      patientId: foreignPatient,
      visitDate: '2026-09-10T09:00:00.000Z',
      visitType: 'Consultation',
      priority: 'normal',
      chiefComplaint: 'Isolation probe',
      historyOfPresentIllness: 'Probe.',
      physicalExamination: 'Probe.',
    });
  expect(record.status, JSON.stringify(record.body)).toBe(201);
  foreignRecord = dataOf<{ id: string }>(record).id;

  foreignOrder = (await orderTest(harness, tokens['iso-b'] ?? '', foreignPatient)).id;
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyLabFixtures(harness, patients);
  await harness.reset();
  await harness.close();
});

describe('a foreign-hospital resource is refused exactly like a missing one (#55, ADR-022)', () => {
  it('the fixture is real: the owning hospital reads each row', async () => {
    for (const path of [
      `${PATIENTS}/${foreignPatient}`,
      `${RECORDS}/${foreignRecord}`,
      `${LAB_ORDERS}/${foreignOrder}`,
    ]) {
      const response = await request(harness.server).get(path).set(as('iso-b'));
      expect(response.status, path).toBe(200);
    }
  });

  const cases: readonly { name: string; foreign: () => string; base: string }[] = [
    { name: 'patient detail', foreign: () => foreignPatient, base: PATIENTS },
    { name: 'patient sub-resource (vitals)', foreign: () => `${foreignPatient}/vitals`, base: PATIENTS },
    { name: 'medical record detail', foreign: () => foreignRecord, base: RECORDS },
    { name: 'lab order detail', foreign: () => foreignOrder, base: LAB_ORDERS },
  ];

  for (const probe of cases) {
    it(`${probe.name}: status, body and framing are byte-identical`, async () => {
      const foreignPath = `${probe.base}/${probe.foreign()}`;
      const [id, ...rest] = probe.foreign().split('/');
      const absentPath = `${probe.base}/${[absentLike(id ?? ''), ...rest].join('/')}`;

      const foreign = await refusal(foreignPath, 'iso-a');
      const absent = await refusal(absentPath, 'iso-a');

      expect(foreign.status, foreign.body).toBe(404);
      expect(foreign).toEqual(absent);
      // Nothing of the foreign row in the refusal, not even its own id.
      expect(foreign.body).not.toContain(id ?? '');
    });
  }
});
