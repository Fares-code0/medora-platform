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
let userId = '';
let doctorId = '';
let conversationId = '';
/** The `id` of every patient in the doctor's care, by public id. */
const patients = new Map<string, string>();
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
  doctorId = doctor.doctorId;
  userId = (await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  token = dataOf<{ accessToken: string }>(login).accessToken;

  // None has visited, so all of them tie on the last visit.
  const records = await createPatientRecords(harness.prisma, TAG, TIED);
  const [patient] = records;
  if (patient === undefined) throw new Error('fixture: no patient');
  patientId = patient.id;
  chart = `/patients/${patient.publicId}`;
  for (const { id, publicId } of records) {
    patients.set(publicId, id);
    await recordPatientAt(harness.prisma, id, doctor.hospitalId);
    const own = await clinicalStampFor(harness.prisma, doctorId, id);
    if (id === patientId) stamp = own;
    await harness.prisma.patientDoctorAssignment.create({
      data: { ...own, patientId: id, doctorId, role: 'primary' },
    });
  }
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.labOrder.deleteMany({ where: { publicId: { startsWith: `LAB-T${TAG}` } } });
  if (conversationId !== '') await harness.prisma.conversation.deleteMany({ where: { id: conversationId } });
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

  it('returns every patient once when none has a last visit', async () => {
    const seen = await walk<{ id: string }>('/patients?sort=lastVisit:desc', (row) => row.id);

    expect(new Set(seen).size).toBe(TIED);
    expect(seen.map((publicId) => patients.get(publicId))).toEqual([...patients.values()].sort());
  });

  it('returns every lab order once when all share a priority and request time', async () => {
    const test = await harness.prisma.labTestCatalogue.findFirstOrThrow({ select: { id: true } });
    const ids = newIds();
    const orders = new Map(ids.map((id, index) => [`LAB-T${TAG}${index}`, id]));
    await harness.prisma.labOrder.createMany({
      data: [...orders].map(([publicId, id]) => ({
        ...stamp,
        id,
        publicId,
        patientId,
        testId: test.id,
        orderedBy: doctorId,
        clinicalIndication: 'Synthetic',
        requestedAt: new Date('2026-01-05T08:00:00.000Z'),
      })),
    });

    for (const sort of ['priority:desc', 'requestedAt:desc']) {
      const seen = await walk<{ id: string }>(`/lab-orders?sort=${sort}`, (row) => row.id);

      expect(new Set(seen).size).toBe(TIED);
      expect(seen.map((publicId) => orders.get(publicId))).toEqual([...ids].sort());
    }
  });

  it('returns every message once when a thread is read by cursor through one send time', async () => {
    const ids = newIds();
    const thread = await harness.prisma.conversation.create({
      data: { staffHospitalId: stamp.hospitalId, participants: { create: { userId } } },
      select: { id: true },
    });
    conversationId = thread.id;
    await harness.prisma.message.createMany({
      data: ids.map((id) => ({
        id,
        conversationId,
        authorId: userId,
        body: 'Synthetic',
        sentAt: new Date('2026-01-05T08:00:00.000Z'),
      })),
    });

    const seen: string[] = [];
    let before: string | null = null;
    // One request more than the pages there are: the last one is empty.
    for (let reads = 0; reads <= TIED / PAGE_SIZE; reads += 1) {
      const body: { items: { id: string }[]; nextCursor: string | null } = await page(
        `/conversations/${conversationId}/messages?pageSize=${PAGE_SIZE}${before === null ? '' : `&before=${before}`}`,
      );
      seen.push(...body.items.map((row) => row.id));
      before = body.nextCursor;
      if (before === null) break;
    }

    expect(before).toBeNull();
    expect(new Set(seen).size).toBe(TIED);
    expect(seen).toEqual([...ids].sort());
  });
});
