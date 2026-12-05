/**
 * `GET /patient/departments` — `PATIENT_MOBILE_API_CONTRACT.md` §3.4 P3.4.
 *
 * The department filter chips for `GET /patient/doctors?departmentId=`.
 * Authorized and projected as `/patient/specialties`: any authenticated
 * caller, active catalogue entries only, `{ id, name }` and nothing else.
 *
 * The suite mutates only the department rows it created (RA-M10.1), each
 * named with this file's tag so a parallel suite cannot collide on the
 * catalogue's unique `name`.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { body as mailBody } from './support/smtp-sink';

const PREFIX = '/api/v1';
const DEPARTMENTS = `${PREFIX}/patient/departments`;
const PASSWORD = 'Medora123!';
const TAG = `E2E PDEPT ${randomUUID().slice(0, 8)}`;

let harness: AuthHarness;
let patient: string;
let active: { id: string; name: string };
let inactive: { id: string; name: string };
let deleted: { id: string; name: string };

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeAll(async () => {
  harness = await createAuthHarness('patient-departments');

  const db = harness.prisma;
  active = await db.department.create({
    data: { name: `${TAG} Active`, description: 'internal note: not for patients' },
    select: { id: true, name: true },
  });
  inactive = await db.department.create({
    data: { name: `${TAG} Inactive`, status: 'INACTIVE' },
    select: { id: true, name: true },
  });
  deleted = await db.department.create({
    data: { name: `${TAG} Deleted`, deletedAt: new Date() },
    select: { id: true, name: true },
  });

  const email = testEmail('patient');
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(`${PREFIX}/auth/verify-email`)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email, password: PASSWORD })
    .expect(200);
  patient = dataOf<{ accessToken: string }>(login).accessToken;
}, 120_000);

afterAll(async () => {
  await harness.prisma.department.deleteMany({ where: { name: { startsWith: TAG } } });
  await harness.reset();
  await harness.close();
});

describe('GET /patient/departments (contract §3.4 P3.4)', () => {
  it('refuses an unauthenticated request', async () => {
    await request(harness.server).get(DEPARTMENTS).expect(401);
  });

  it('returns the active catalogue as a flat { id, name } array, ordered by name', async () => {
    const response = await request(harness.server).get(DEPARTMENTS).set(as(patient)).expect(200);
    const departments = dataOf<Record<string, unknown>[]>(response);

    expect(Array.isArray(departments)).toBe(true);
    expect(departments).toContainEqual({ id: active.id, name: active.name });

    // The allow-listed projection: no description, status, head of
    // department or audit column reaches a patient.
    for (const department of departments) {
      expect(Object.keys(department).sort()).toEqual(['id', 'name']);
    }
    expect(JSON.stringify(response.body)).not.toContain('internal note');

    const names = departments.map((department) => department['name'] as string);
    expect(names).toEqual([...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });

  it('omits inactive and soft-deleted departments', async () => {
    const response = await request(harness.server).get(DEPARTMENTS).set(as(patient)).expect(200);
    const ids = dataOf<{ id: string }[]>(response).map((department) => department.id);

    expect(ids).toContain(active.id);
    expect(ids).not.toContain(inactive.id);
    expect(ids).not.toContain(deleted.id);
  });

  it('serves ids that GET /patient/doctors?departmentId= accepts', async () => {
    const response = await request(harness.server)
      .get(`${PREFIX}/patient/doctors?departmentId=${active.id}`)
      .set(as(patient))
      .expect(200);

    // No doctor sits in this suite's fresh department: an empty page, not
    // a validation error, proves the id space is the filter's.
    expect(dataOf<{ items: unknown[] }>(response).items).toEqual([]);
  });
});
