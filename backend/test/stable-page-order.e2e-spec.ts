import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';

/**
 * Paging through rows that tie on the list's sort key (#538).
 *
 * PostgreSQL may order tied rows differently for each `LIMIT`/`OFFSET`, so a
 * sort without a unique last key can skip one row and repeat another. Each
 * walk below reads every page of a fully tied list. It asserts the order of
 * the ties too: a complete walk could be luck, the `id` order cannot be.
 */
let harness: AuthHarness;

const TAG = 'spo538';
const PASSWORD = 'Medora123!';
const TIED = 60;
const PAGE_SIZE = 10;

let token = '';
let patientId = '';
let chart = '';
let stamp: Awaited<ReturnType<typeof clinicalStampFor>>;

/** Random ids, so the order they are inserted in is not the `id` order. */
const newIds = () => Array.from({ length: TIED }, () => randomUUID());

async function page<T>(path: string): Promise<T> {
  const response = await request(harness.server)
    .get(`/api/v1${path}`)
    .set('Authorization', `Bearer ${token}`);
  expect(response.status).toBe(200);
  return dataOf<T>(response);
}

/** Every row's key, in the order the pages return them. */
async function walk<T>(path: string, keyOf: (row: T) => string): Promise<string[]> {
  const seen: string[] = [];
  for (let number = 1; number <= TIED / PAGE_SIZE; number += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const body = await page<{ items: T[]; totalItems: number }>(
      `${path}${separator}page=${number}&pageSize=${PAGE_SIZE}`,
    );
    expect(body.totalItems).toBe(TIED);
    seen.push(...body.items.map(keyOf));
  }
  return seen;
}

beforeAll(async () => {
  harness = await createAuthHarness('stable-page-order');
  await destroyPatientRecords(harness.prisma, TAG);

  const email = testEmail('pager');
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const doctor = await makeClinicalDoctor(harness.prisma, email);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  token = dataOf<{ accessToken: string }>(login).accessToken;

  const [patient] = await createPatientRecords(harness.prisma, TAG, 1);
  if (patient === undefined) throw new Error('fixture: no patient');
  patientId = patient.id;
  chart = `/patients/${patient.publicId}`;
  await recordPatientAt(harness.prisma, patientId, doctor.hospitalId);
  stamp = await clinicalStampFor(harness.prisma, doctor.doctorId, patientId);
  await harness.prisma.patientDoctorAssignment.create({
    data: { ...stamp, patientId, doctorId: doctor.doctorId, role: 'primary' },
  });
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
});

describe('paging through tied rows (#538)', () => {
  it('returns every medication once when all share a status and start date', async () => {
    const ids = newIds();
    await harness.prisma.patientMedication.createMany({
      data: ids.map((id) => ({
        hospitalId: stamp.hospitalId,
        hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
        id,
        patientId,
        name: 'Synthetic',
        dosage: '1 mg',
        frequency: 'Daily',
        startDate: new Date('2026-01-05'),
      })),
    });

    const seen = await walk<{ id: string }>(`${chart}/medications`, (row) => row.id);

    expect(new Set(seen).size).toBe(TIED);
    expect(seen).toEqual([...ids].sort());
  });
});
