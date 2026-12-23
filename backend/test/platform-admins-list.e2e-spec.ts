/**
 * `GET /platform/admins` (#288): who holds Platform Admin scope, over HTTP
 * with real tokens.
 *
 * The grants table is platform-wide and other suites write to it, so every
 * assertion about contents narrows with `q` to a tag unique to this run.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalStaff,
  testEmail,
} from './support/auth-app';
import {
  as,
  cleanupAdmins,
  PASSWORD,
  seedAdminToken,
  seedDoctorToken,
  seedPatientToken,
} from './support/hospital-admin-fixture';

const ROUTE = '/api/v1/platform/admins';
const REASON = 'Platform scope change recorded by the e2e suite';
const TAG = `pal${randomUUID().slice(0, 8)}`;

interface Item {
  userId: string;
  displayName: string;
  startedAt: string;
  revokedAt: string | null;
  active: boolean;
}
interface Page {
  items: Item[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

let harness: AuthHarness;
let hospitalId = '';
let platform: { token: string; userId: string };

const get = (token: string, query = '') => request(harness.server).get(`${ROUTE}${query}`).set(as(token));
const post = (path: string, body: object) =>
  request(harness.server).post(`${ROUTE}${path}`).set(as(platform.token)).send(body);

async function list(query: string): Promise<Page> {
  const response = await get(platform.token, query);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return dataOf<Page>(response);
}

/** Tags the account's display name so `q` finds it; returns its public id. */
async function tag(userId: string, name: string): Promise<string> {
  const row = await harness.prisma.user.update({
    where: { id: userId },
    data: { displayName: `${name} ${TAG}` },
    select: { publicId: true },
  });
  return row.publicId;
}

/** A signed-in member of staff in clinical standing at the fixture hospital. */
async function staffToken(role: 'reception' | 'laboratory' | 'pharmacy'): Promise<string> {
  const local = `pal${role}`;
  await seedDoctorToken(harness, local);
  await harness.prisma.user.update({
    where: { email: testEmail(local) },
    data: { role: { connect: { code: role } } },
  });
  await makeClinicalStaff(harness.prisma, testEmail(local), hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email: testEmail(local), password: PASSWORD, rememberMe: false });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return dataOf<{ accessToken: string }>(login).accessToken;
}

async function cleanup(): Promise<void> {
  await cleanupAdmins(harness);
  await harness.prisma.hospitalStaffAffiliation.deleteMany({ where: { hospitalId } });
  await harness.prisma.staffMember.deleteMany({ where: { email: { endsWith: testEmail('x').slice(1) } } });
  // The granter goes last, in its own statement: deleting it nulls
  // `granted_by` on the others' grants, whose trigger wants their user alive.
  const domain = testEmail('x').slice(1);
  await harness.prisma.user.deleteMany({
    where: { email: { endsWith: domain, not: testEmail('palplatform') } },
  });
  await harness.reset();
}

beforeAll(async () => {
  harness = await createAuthHarness('platform-admins-list');
  hospitalId = await fixtureHospital(harness.prisma, 'platform-admins-list');
  await cleanup();
  platform = await seedAdminToken(harness, 'palplatform', { platform: true });
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;
  await cleanup();
  await harness.prisma.hospital.deleteMany({ where: { id: hospitalId } });
  await harness.close();
});

describe('GET platform/admins — who may read it', () => {
  it('answers a Platform Admin with exactly the documented keys', async () => {
    const publicId = await tag(platform.userId, 'Keys');
    const page = await list(`?q=Keys%20${TAG}`);
    expect(page).toMatchObject({ page: 1, pageSize: 20, totalItems: 1, totalPages: 1 });
    const grant = await harness.prisma.platformAdminGrant.findFirstOrThrow({
      where: { userId: platform.userId },
    });
    // toEqual: no email, internal id, reason, granter or status.
    expect(page.items).toEqual([
      {
        userId: publicId,
        displayName: `Keys ${TAG}`,
        startedAt: grant.grantedAt.toISOString(),
        revokedAt: null,
        active: true,
      },
    ]);
  });

  it('refuses a Hospital Admin and an administrator without scope, auditing no read', async () => {
    const hospitalAdmin = await seedAdminToken(harness, 'palhospital', { hospitalId });
    const unmapped = await seedAdminToken(harness, 'palnone', 'none');
    for (const caller of [hospitalAdmin, unmapped]) {
      const response = await get(caller.token);
      expect(response.status).toBe(403);
      expect(errorBody(response).code).toBe('forbidden');
      expect(
        await harness.prisma.auditEvent.count({
          where: { actorId: caller.userId, eventType: 'hospital.operations_view' },
        }),
      ).toBe(0);
    }
  });

  it('refuses a doctor, a patient, reception, laboratory, pharmacy and an anonymous caller', async () => {
    const tokens = {
      doctor: await seedDoctorToken(harness, 'paldoctor'),
      patient: await seedPatientToken(harness, 'palpatient'),
      reception: await staffToken('reception'),
      laboratory: await staffToken('laboratory'),
      pharmacy: await staffToken('pharmacy'),
    };
    for (const [role, token] of Object.entries(tokens)) {
      expect(token, role).not.toBe('');
      expect((await get(token)).status, role).toBe(403);
    }
    expect((await request(harness.server).get(ROUTE)).status).toBe(401);
  });
});

describe('GET platform/admins — grant and revoke are reflected', () => {
  it('shows a grant, then its revocation as history; the revoked admin can no longer read', async () => {
    const candidate = await seedAdminToken(harness, 'palcandidate', 'none');
    const publicId = await tag(candidate.userId, 'Cycle');
    const q = `q=Cycle%20${TAG}`;
    expect((await list(`?${q}&status=all`)).totalItems).toBe(0);

    const granted = await post('', { userId: publicId, reason: REASON });
    expect(granted.status, JSON.stringify(granted.body)).toBe(201);
    expect((await list(`?${q}`)).items).toMatchObject([{ userId: publicId, revokedAt: null, active: true }]);
    expect((await list(`?${q}&status=revoked`)).totalItems).toBe(0);

    const revoked = await post(`/${publicId}/revoke`, { reason: REASON });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect((await list(`?${q}`)).totalItems).toBe(0);
    const history = await list(`?${q}&status=revoked`);
    expect(history.items).toMatchObject([{ userId: publicId, active: false }]);
    expect(history.items[0]!.revokedAt).not.toBeNull();

    // Granted again: a second row, the first kept.
    expect((await post('', { userId: publicId, reason: REASON })).status).toBe(201);
    expect((await list(`?${q}&status=all`)).items.map((item) => item.active)).toEqual([true, false]);
  });

  it('refuses a Platform Admin whose grant has been revoked', async () => {
    const other = await seedAdminToken(harness, 'palrevoked', { platform: true });
    expect((await get(other.token)).status).toBe(200);
    const publicId = await tag(other.userId, 'Revoked');
    expect((await post(`/${publicId}/revoke`, { reason: REASON })).status).toBe(200);
    // The revocation also ends the session.
    expect((await get(other.token)).status).toBe(401);
  });

  it('refuses on the grant alone: revoked in the table with the session still live is 403', async () => {
    const other = await seedAdminToken(harness, 'palrevoked2', { platform: true });
    expect((await get(other.token)).status).toBe(200);
    await harness.prisma.platformAdminGrant.updateMany({
      where: { userId: other.userId },
      data: { revokedAt: new Date(), revokedBy: platform.userId },
    });
    expect((await get(other.token)).status).toBe(403);
  });

  it('does not call a grant active when its account is not ACTIVE or no longer an administrator', async () => {
    const dormant = await seedAdminToken(harness, 'paldormant', { platform: true });
    await tag(dormant.userId, 'Dormant');
    const q = `q=Dormant%20${TAG}`;
    const expectDormant = async () => {
      expect((await list(`?${q}`)).totalItems).toBe(0);
      expect((await list(`?${q}&status=revoked`)).totalItems).toBe(0);
      expect((await list(`?${q}&status=all`)).items).toMatchObject([{ active: false, revokedAt: null }]);
    };
    const set = (data: object) => harness.prisma.user.update({ where: { id: dormant.userId }, data });

    for (const status of ['INACTIVE', 'LOCKED', 'SUSPENDED']) {
      await set({ status });
      await expectDormant();
    }
    await set({ status: 'ACTIVE', role: { connect: { code: 'doctor' } } });
    await expectDormant();
    await set({ role: { connect: { code: 'admin' } } });
    expect((await list(`?${q}`)).totalItems).toBe(1);
    await set({ deletedAt: new Date() });
    expect((await list(`?${q}&status=all`)).totalItems).toBe(0);
  });
});

describe('GET platform/admins — paging', () => {
  it('pages without overlap when grants share an instant; a page past the end is empty', async () => {
    const grantedAt = new Date();
    const ids: string[] = [];
    for (const local of ['palpage1', 'palpage2', 'palpage3']) {
      const admin = await seedAdminToken(harness, local, 'none');
      ids.push(await tag(admin.userId, 'Paged'));
      await harness.prisma.platformAdminGrant.create({
        data: { userId: admin.userId, reason: REASON, grantedAt },
      });
    }
    const q = `q=Paged%20${TAG}&pageSize=2`;
    const first = await list(`?${q}`);
    const second = await list(`?${q}&page=2`);
    expect(first).toMatchObject({ page: 1, pageSize: 2, totalItems: 3, totalPages: 2 });
    expect(first.items).toHaveLength(2);
    expect(second.items).toHaveLength(1);
    expect([...first.items, ...second.items].map((item) => item.userId).sort()).toEqual([...ids].sort());
    expect(await list(`?${q}&page=3`)).toMatchObject({ items: [], page: 3, totalItems: 3, totalPages: 2 });
  }, 30_000);

  it.each(['page=0', 'page=-1', 'page=x', 'pageSize=0', 'pageSize=101', 'status=ended', 'q='])(
    'answers ?%s with 422',
    async (query) => {
      expect((await get(platform.token, `?${query}`)).status).toBe(422);
    },
  );
});

describe('GET platform/admins — audit', () => {
  it('records one metadata-only row per read, without the search term', async () => {
    const where = { actorId: platform.userId, eventType: 'hospital.operations_view' };
    const before = await harness.prisma.auditEvent.count({ where });
    await list(`?q=${TAG}`);
    expect(await harness.prisma.auditEvent.count({ where })).toBe(before + 1);
    expect(
      await harness.prisma.auditEvent.findFirstOrThrow({
        where,
        orderBy: { occurredAt: 'desc' },
        select: { actorRole: true, hospitalId: true, target: true, payload: true },
      }),
    ).toEqual({
      actorRole: 'admin',
      hospitalId: null,
      target: 'platform_admin_grant:all',
      payload: { resource: 'platform_admin_grant', scope: 'all_hospitals' },
    });
  });
});
