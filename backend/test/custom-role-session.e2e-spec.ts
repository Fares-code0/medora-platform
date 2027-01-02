import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';

/**
 * #134 — an account with a custom role: what its session says, which routes
 * its grants open, and how a change to them reaches a live session, on this
 * instance and on another one. `other` is a second application on the same
 * database and Redis.
 */
const API = '/api/v1';
const PASSWORD = 'Medora123!';
const TAG = 'CRSX';

interface SessionUser {
  readonly role: string;
  readonly baseRole: string | null;
  readonly permissions: readonly string[];
}

let harness: AuthHarness;
let other: AuthHarness;
let hospitalId = '';
let patientId = '';
const roles: string[] = [];

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const get = (path: string, token: string, h = harness) => request(h.server).get(`${API}${path}`).set(as(token));

async function customRole(base: string | null, grants: readonly string[]): Promise<{ id: string; code: string }> {
  const code = `crs_${randomUUID().slice(0, 8)}`;
  const baseRole =
    base === null ? null : await harness.prisma.role.findUniqueOrThrow({ where: { code: base }, select: { id: true } });
  const permissions = await harness.prisma.permission.findMany({ where: { code: { in: [...grants] } } });
  const role = await harness.prisma.role.create({
    data: {
      code,
      label: `CRS ${code}`,
      isSystem: false,
      baseRoleId: baseRole?.id ?? null,
      hospitalId,
      permissions: { create: permissions.map((permission) => ({ permissionId: permission.id })) },
    },
    select: { id: true, code: true },
  });
  roles.push(role.id);
  return role;
}

async function account(local: string, roleId: string, kind: 'doctor' | 'staff'): Promise<{ email: string; userId: string }> {
  const email = testEmail(`crs-${local}`);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  if (kind === 'doctor') await makeClinicalDoctor(harness.prisma, email, hospitalId);
  else await makeClinicalStaff(harness.prisma, email, hospitalId);
  const user = await harness.prisma.user.update({ where: { email }, data: { roleId }, select: { id: true } });
  return { email, userId: user.id };
}

async function signIn(email: string): Promise<{ token: string; user: SessionUser; cookie: string }> {
  const response = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const { accessToken, user } = dataOf<{ accessToken: string; user: SessionUser }>(response);
  const cookies = (response.headers['set-cookie'] ?? []) as unknown as string[];
  const cookie = cookies.find((value) => value.startsWith('medora_rt='))?.split(';')[0] ?? '';
  return { token: accessToken, user, cookie };
}

const refresh = (cookie: string, h = harness) => request(h.server).post(`${API}/auth/refresh`).set('Cookie', cookie);

beforeAll(async () => {
  harness = await createAuthHarness('custom-role-session');
  other = await createAuthHarness('custom-role-session-other');
  hospitalId = await fixtureHospital(harness.prisma, 'a');
  const [record] = await createPatientRecords(harness.prisma, TAG, 1);
  patientId = record!.publicId;
  await recordPatientAt(harness.prisma, record!.id, hospitalId);
}, 120_000);

afterAll(async () => {
  await destroyPatientRecords(harness.prisma, TAG);
  await other.reset();
  await other.close();
  await harness.reset();
  await harness.prisma.role.deleteMany({ where: { id: { in: roles } } });
  await harness.close();
});

describe('the session of a custom role', () => {
  it('names its base role and its own grants, alike at sign-in, refresh and /auth/session', async () => {
    const role = await customRole('doctor', ['patients.view', 'messages.send']);
    const { email } = await account('project', role.id, 'doctor');
    const signedIn = await signIn(email);
    const expected = { role: role.code, baseRole: 'doctor', permissions: ['messages.send', 'patients.view'] };
    expect(signedIn.user).toMatchObject(expected);
    expect(dataOf<SessionUser>(await get('/auth/session', signedIn.token))).toMatchObject(expected);
    const refreshed = await refresh(signedIn.cookie);
    expect(refreshed.status).toBe(200);
    expect(dataOf<{ user: SessionUser }>(refreshed).user).toMatchObject(expected);
  });

  it('leaves baseRole null for a system role', async () => {
    const doctor = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'doctor' } });
    const { email } = await account('system', doctor.id, 'doctor');
    expect((await signIn(email)).user).toMatchObject({ role: 'doctor', baseRole: null });
  });

  it('gives a role with no valid base no base and no permission, whatever it was granted', async () => {
    for (const [local, base] of [['nobase', null], ['adminbase', 'admin']] as const) {
      // Written as the owner: the application's own role is refused such a row.
      const role = await customRole(base, ['patients.view']);
      const { email, userId } = await account(local, role.id, 'doctor');
      const permission = await harness.prisma.permission.findUniqueOrThrow({ where: { code: 'patients.view' } });
      await harness.prisma.userPermission.create({ data: { userId, permissionId: permission.id, allowed: true } });

      const { user, token } = await signIn(email);
      expect(user).toMatchObject({ role: role.code, baseRole: null, permissions: [] });
      expect((await get('/patients', token)).status).toBe(403);
    }
  });
});

describe('what the grants open', () => {
  it('opens the granted routes only', async () => {
    const role = await customRole('reception', ['messages.send']);
    const { email } = await account('routes', role.id, 'staff');
    const { token, user } = await signIn(email);
    expect(user).toMatchObject({ baseRole: 'reception', permissions: ['messages.send'] });

    expect((await get('/conversations', token)).status).toBe(200);
    // Reception holds patients.view; this role was not granted it.
    for (const path of ['/patients', '/roles', '/audit-events', '/ai/conversations']) {
      expect((await get(path, token)).status, path).toBe(403);
    }
  });

  it('keeps an override inside the base role’s ceiling', async () => {
    const role = await customRole('reception', ['messages.send']);
    const { email, userId } = await account('ceiling', role.id, 'staff');
    for (const code of ['records.view', 'roles.manage', 'patients.view']) {
      const permission = await harness.prisma.permission.findUniqueOrThrow({ where: { code } });
      await harness.prisma.userPermission.create({ data: { userId, permissionId: permission.id, allowed: true } });
    }
    const { user, token } = await signIn(email);
    expect([...user.permissions].sort()).toEqual(['messages.send', 'patients.view']);
    expect((await get('/roles', token)).status).toBe(403);
  });

  it('does not infer a doctor’s reach from the base role: the chart answers as an unknown one', async () => {
    const role = await customRole('doctor', ['patients.view', 'records.view']);
    const { email } = await account('reach', role.id, 'doctor');
    const { token } = await signIn(email);
    const real = await get(`/patients/${patientId}`, token);
    const unknown = await get('/patients/PT-TNOBODY', token);
    expect(real.status).not.toBe(200);
    expect(real.status).toBe(unknown.status);
    expect(errorBody(real).message).toBe(errorBody(unknown).message);
  });
});

describe('a change reaches a live session, on every instance', () => {
  it('a grant taken from the role stops the old token and is gone after a refresh', async () => {
    const role = await customRole('doctor', ['patients.view', 'messages.send']);
    const { email } = await account('revoked', role.id, 'doctor');
    const { token, cookie } = await signIn(email);
    for (const h of [harness, other]) expect((await get('/conversations', token, h)).status).toBe(200);

    const permission = await harness.prisma.permission.findUniqueOrThrow({ where: { code: 'messages.send' } });
    await harness.prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: permission.id } });

    for (const h of [harness, other]) {
      expect([401, 403]).toContain((await get('/conversations', token, h)).status);
    }
    const refreshed = await refresh(cookie, other);
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const next = dataOf<{ accessToken: string; user: SessionUser }>(refreshed);
    expect(next.user.permissions).toEqual(['patients.view']);
    for (const h of [harness, other]) expect((await get('/conversations', next.accessToken, h)).status).toBe(403);
  });

  it('another role ends the session', async () => {
    const role = await customRole('doctor', ['patients.view', 'messages.send']);
    const { email, userId } = await account('reassigned', role.id, 'doctor');
    const { token, cookie } = await signIn(email);
    expect((await get('/conversations', token, other)).status).toBe(200);

    const pharmacy = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'pharmacy' } });
    await harness.prisma.user.update({ where: { id: userId }, data: { roleId: pharmacy.id } });

    for (const h of [harness, other]) expect((await get('/conversations', token, h)).status).toBe(401);
    expect((await refresh(cookie, other)).status).toBe(401);
  });

  it('the end of the affiliation ends access at once and the next sign-in', async () => {
    const role = await customRole('reception', ['messages.send']);
    const { email, userId } = await account('left', role.id, 'staff');
    const { token, cookie } = await signIn(email);
    expect((await get('/conversations', token, other)).status).toBe(200);

    await harness.prisma.hospitalStaffAffiliation.updateMany({
      where: { staff: { userId }, endedAt: null },
      data: { endedAt: new Date() },
    });

    for (const h of [harness, other]) expect([401, 403]).toContain((await get('/conversations', token, h)).status);
    expect((await refresh(cookie, other)).status).not.toBe(200);
    const again = await request(harness.server).post(`${API}/auth/login`).send({ email, password: PASSWORD });
    expect(again.status).not.toBe(200);
  });
});
