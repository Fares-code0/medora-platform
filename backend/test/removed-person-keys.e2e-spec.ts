/**
 * #271 — a removed person's email, username, licence number and employee id
 * are never given to someone else. The unique indexes count soft-deleted
 * rows; these tests hold what the API makes of that: a clean 409, nothing
 * written, and the removed row exactly as it was (no silent restore).
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  patientRegistrationBody,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken, seedDoctorToken } from './support/hospital-admin-fixture';
import { body as mailBody } from './support/smtp-sink';

const API = '/api/v1';
const REGISTER = `${API}/auth/register`;
const TAG = `rpk-${randomUUID().slice(0, 8)}`;
const REMOVED_AT = new Date('2026-11-01T08:00:00.000Z');

let harness: AuthHarness;
let platformToken = '';
let departmentId = '';

beforeAll(async () => {
  harness = await createAuthHarness('removed-person-keys');
  await cleanupAdmins(harness);
  await harness.reset();
  platformToken = (await seedAdminToken(harness, 'platform', { platform: true })).token;
  departmentId = (
    await harness.prisma.department.create({ data: { name: `${TAG} department` }, select: { id: true } })
  ).id;
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.staffMember.deleteMany({ where: { departmentId } });
  await harness.prisma.department.deleteMany({ where: { id: departmentId } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

/** A registered doctor whose account and profile were then removed. */
async function removedDoctor(local: string, extra: { username?: string; employeeId?: string } = {}) {
  const email = testEmail(local);
  const licence = `${TAG}-${local}`;
  await request(harness.server)
    .post(REGISTER)
    .send(registrationBody({ email, professionalRegistrationNumber: licence }))
    .expect(201);
  const { id } = await harness.prisma.user.update({
    where: { email },
    data: { deletedAt: REMOVED_AT, ...(extra.username === undefined ? {} : { username: extra.username }) },
    select: { id: true },
  });
  await harness.prisma.doctor.update({
    where: { userId: id },
    data: { deletedAt: REMOVED_AT, ...(extra.employeeId === undefined ? {} : { employeeId: extra.employeeId }) },
  });
  const row = () => harness.prisma.user.findUniqueOrThrow({ where: { id }, include: { doctor: true } });
  return { email, licence, row, before: await row() };
}

describe('accounts', () => {
  it.each([
    ['a doctor', registrationBody],
    ['a patient', patientRegistrationBody],
  ])('refuses to register %s with the email of a removed account', async (_who, body) => {
    const removed = await removedDoctor(`mail-${randomUUID().slice(0, 6)}`);

    // Upper case too: the address is the same one.
    for (const email of [removed.email, removed.email.toUpperCase()]) {
      const response = await request(harness.server).post(REGISTER).send(body({ email }));
      expect(response.status, JSON.stringify(response.body)).toBe(409);
      expect(errorBody(response).code).toBe('email_taken');
    }
    expect(await removed.row()).toEqual(removed.before);
  });

  it('refuses an invited administrator the email of a removed account', async () => {
    const removed = await removedDoctor('invited');
    await request(harness.server)
      .post(`${API}/auth/admin-invitations`)
      .set(as(platformToken))
      .send({ email: removed.email, role: 'admin' })
      .expect(201);
    const mail = harness.sink.lastTo(removed.email);
    expect(mail).toBeDefined();

    const response = await request(harness.server)
      .post(`${API}/auth/admin-invitations/accept`)
      .send({
        token: tokenFromLink(mailBody(mail!)),
        password: 'Medora123!',
        acceptTerms: true,
        acceptPrivacy: true,
      });

    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(errorBody(response).code).toBe('email_taken');
    expect(await removed.row()).toEqual(removed.before);
  });

  it('refuses the username of a removed account', async () => {
    const username = `u${randomUUID().slice(0, 8)}`;
    const removed = await removedDoctor('username', { username });
    const token = await seedDoctorToken(harness, 'username-new');

    const response = await request(harness.server)
      .patch(`${API}/me/account`)
      .set(as(token))
      .send({ username: username.toUpperCase() });

    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(errorBody(response).code).toBe('conflict');
    expect(await removed.row()).toEqual(removed.before);
  });
});

describe('doctors', () => {
  it('refuses to register with the licence number of a removed doctor', async () => {
    const removed = await removedDoctor('licence');
    const email = testEmail('licence-new');

    const response = await request(harness.server)
      .post(REGISTER)
      .send(registrationBody({ email, professionalRegistrationNumber: removed.licence }));

    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(errorBody(response).code).toBe('professional_number_taken');
    // No half-made account is left holding the address.
    expect(await harness.prisma.user.count({ where: { email } })).toBe(0);
    expect(await removed.row()).toEqual(removed.before);
  });

  it('refuses to move a profile to the licence number of a removed doctor', async () => {
    const removed = await removedDoctor('licence-move');
    const token = await seedDoctorToken(harness, 'licence-mover');

    const response = await request(harness.server)
      .patch(`${API}/me/profile`)
      .set(as(token))
      .send({ licenseNumber: removed.licence });

    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(errorBody(response).code).toBe('professional_number_taken');
    expect(await removed.row()).toEqual(removed.before);
  });

  it('keeps the employee id of a removed doctor taken', async () => {
    // No route writes an employee id yet, so the index is the whole rule.
    const employeeId = `EMP-${randomUUID().slice(0, 8)}`;
    const removed = await removedDoctor('employee', { employeeId });
    const email = testEmail('employee-new');
    await request(harness.server).post(REGISTER).send(registrationBody({ email })).expect(201);

    await expect(
      harness.prisma.doctor.updateMany({ where: { user: { is: { email } } }, data: { employeeId } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    expect(await removed.row()).toEqual(removed.before);
  });
});

describe('the staff directory', () => {
  const STAFF = `${API}/administration/staff`;
  const body = (email: string) => ({
    name: 'Nadia Halim',
    role: 'nurse',
    title: 'Senior Nurse',
    departmentId,
    status: 'on-duty',
    phone: '+20 100 000 0000',
    email,
    workingHours: '08:00–16:00',
    permissions: [],
  });
  const add = (email: string) =>
    request(harness.server).post(STAFF).set(as(platformToken)).send(body(email));
  const stored = (id: string) => harness.prisma.staffMember.findUniqueOrThrow({ where: { id } });

  async function removedMember(email: string) {
    const { id } = dataOf<{ id: string }>(await add(email).expect(201));
    await request(harness.server).delete(`${STAFF}/${id}`).set(as(platformToken)).expect(204);
    const before = await stored(id);
    expect(before.deletedAt).not.toBeNull();
    // Removing the member does not blank or rewrite the address.
    expect(before.email).toBe(email);
    return { id, before };
  }

  it('refuses a new member the email of a removed one', async () => {
    const email = `${TAG}-new@medora.test`;
    const removed = await removedMember(email);

    for (const again of [email, email.toUpperCase()]) {
      const response = await add(again);
      expect(response.status, JSON.stringify(response.body)).toBe(409);
      expect(errorBody(response).code).toBe('conflict');
      expect(errorBody(response).detail).toContain('removed');
    }
    expect(await stored(removed.id)).toEqual(removed.before);
    expect(await harness.prisma.staffMember.count({ where: { email } })).toBe(1);
  });

  it('refuses to move a member to the email of a removed one', async () => {
    const email = `${TAG}-move@medora.test`;
    const removed = await removedMember(email);
    const own = `${TAG}-mover@medora.test`;
    const { id } = dataOf<{ id: string }>(await add(own).expect(201));

    const response = await request(harness.server)
      .patch(`${STAFF}/${id}`)
      .set(as(platformToken))
      .send({ email });

    expect(response.status, JSON.stringify(response.body)).toBe(409);
    expect(errorBody(response).code).toBe('conflict');
    expect((await stored(id)).email).toBe(own);
    expect(await stored(removed.id)).toEqual(removed.before);
    // A member may still save their own address again.
    await request(harness.server).patch(`${STAFF}/${id}`).set(as(platformToken)).send({ email: own }).expect(200);
  });
});
