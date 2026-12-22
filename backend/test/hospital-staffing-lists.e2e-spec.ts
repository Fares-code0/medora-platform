/**
 * The hospital staffing list routes (#200): doctor employments, staff
 * affiliations and hospital administrators, over HTTP with real tokens.
 *
 * Fixtures are isolated: two hospitals keyed to this suite, accounts under
 * this suite's email domain, and every staffing row removed afterwards.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken, seedDoctorToken } from './support/hospital-admin-fixture';

const REASON = 'Staffing change recorded by the e2e suite';

interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}
interface EmploymentItem {
  id: string;
  doctorId: string;
  displayName: string;
  role: string;
  department: { id: string; name: string } | null;
  startedAt: string;
  endedAt: string | null;
  active: boolean;
}
interface AffiliationItem {
  id: string;
  staffId: string;
  displayName: string;
  role: string;
  department: { id: string; name: string } | null;
  endedAt: string | null;
  active: boolean;
}
interface AdminItem {
  userId: string;
  displayName: string;
  role: string;
  startedAt: string;
  revokedAt: string | null;
  active: boolean;
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let departmentId = '';
let catalogueDepartmentId = '';
let platform: { token: string; userId: string };
let adminA: { token: string; userId: string };
let doctorToken = '';
const staffIds: string[] = [];

const url = (hospitalId: string, path: string) => `/api/v1/hospitals/${hospitalId}/${path}`;
const get = (token: string, hospitalId: string, path: string, query = '') =>
  request(harness.server).get(`${url(hospitalId, path)}${query}`).set(as(token));
const post = (token: string, hospitalId: string, path: string, body: object) =>
  request(harness.server).post(url(hospitalId, path)).set(as(token)).send(body);

async function seedDoctor(local: string, fullName: string): Promise<{ doctorId: string; userId: string }> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const doctor = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { email } },
    select: { id: true, userId: true },
  });
  await harness.prisma.doctor.update({ where: { id: doctor.id }, data: { fullName } });
  return { doctorId: doctor.id, userId: doctor.userId };
}

async function seedStaff(name: string): Promise<string> {
  const row = await harness.prisma.staffMember.create({
    data: {
      name,
      role: 'NURSE',
      title: 'Fixture staff',
      departmentId: catalogueDepartmentId,
      phone: '+10000000000',
      email: `staff-lists-${randomUUID()}@m6.test`,
      workingHours: '09:00-17:00',
    },
    select: { id: true },
  });
  staffIds.push(row.id);
  return row.id;
}

async function cleanup(): Promise<void> {
  const hospitals = [hospitalA, hospitalB].filter((id) => id !== '');
  await cleanupAdmins(harness);
  await harness.prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.hospitalStaffAffiliation.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.hospitalDepartment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.staffMember.deleteMany({ where: { id: { in: staffIds } } });
  staffIds.length = 0;
}

beforeAll(async () => {
  harness = await createAuthHarness('hospital-staffing-lists');
  hospitalA = await fixtureHospital(harness.prisma, 'staff-lists-a');
  hospitalB = await fixtureHospital(harness.prisma, 'staff-lists-b');
  // Its own catalogue department for seeded staff: other e2e files count the
  // staff in shared departments.
  catalogueDepartmentId = (
    await harness.prisma.department.create({
      data: { name: `E2E Staff Lists ${randomUUID().slice(0, 8)}` },
      select: { id: true },
    })
  ).id;
}, 90_000);

beforeEach(async () => {
  await cleanup();
  await harness.reset();
  departmentId = (
    await harness.prisma.hospitalDepartment.create({
      data: { hospitalId: hospitalA, name: `Cardiology ${randomUUID().slice(0, 6)}` },
      select: { id: true },
    })
  ).id;
  platform = await seedAdminToken(harness, 'listplatform', { platform: true });
  adminA = await seedAdminToken(harness, 'listadmina', { hospitalId: hospitalA });
  doctorToken = await seedDoctorToken(harness, 'listdoctor');
});

afterAll(async () => {
  await cleanup();
  await harness.reset();
  await harness.prisma.hospital.deleteMany({ where: { id: { in: [hospitalA, hospitalB] } } });
  if (catalogueDepartmentId !== '') {
    await harness.prisma.department.deleteMany({ where: { id: catalogueDepartmentId } });
  }
  await harness.close();
});

describe('GET hospitals/:id/doctor-employments', () => {
  it('lists the own hospital for its admin, refuses another hospital, allows a Platform Admin', async () => {
    const d = await seedDoctor('emp1', 'Dr Own Hospital');
    const hired = await post(platform.token, hospitalA, 'doctor-employments', {
      doctorId: d.doctorId,
      departmentId,
      reason: REASON,
    });
    expect(hired.status, JSON.stringify(hired.body)).toBe(201);

    const own = await get(adminA.token, hospitalA, 'doctor-employments');
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const page = dataOf<Page<EmploymentItem>>(own);
    expect(page).toMatchObject({ page: 1, pageSize: 20, totalItems: 1, totalPages: 1 });
    expect(page.items[0]).toMatchObject({
      id: dataOf<{ id: string }>(hired).id,
      doctorId: d.doctorId,
      displayName: 'Dr Own Hospital',
      role: 'doctor',
      department: { id: departmentId },
      endedAt: null,
      active: true,
    });
    expect(Object.keys(page.items[0]!).sort()).toEqual(
      ['active', 'department', 'displayName', 'doctorId', 'endedAt', 'id', 'role', 'startedAt'].sort(),
    );

    expect((await get(adminA.token, hospitalB, 'doctor-employments')).status).toBe(403);
    expect((await get(platform.token, hospitalA, 'doctor-employments')).status).toBe(200);
    expect((await get(platform.token, hospitalB, 'doctor-employments')).status).toBe(200);
  });

  it('refuses a non-admin and an unauthenticated caller', async () => {
    expect((await get(doctorToken, hospitalA, 'doctor-employments')).status).toBe(403);
    expect(
      (await request(harness.server).get(url(hospitalA, 'doctor-employments'))).status,
    ).toBe(401);
  });

  it('hides ended employments by default; status=ended and all include them; end is reflected', async () => {
    const d = await seedDoctor('emp2', 'Dr Ending');
    const id = dataOf<{ id: string }>(
      await post(platform.token, hospitalA, 'doctor-employments', { doctorId: d.doctorId, reason: REASON }),
    ).id;
    const idsOf = async (query: string) =>
      dataOf<Page<EmploymentItem>>(await get(adminA.token, hospitalA, 'doctor-employments', query)).items.map(
        (item) => item.id,
      );

    expect(await idsOf('')).toEqual([id]);
    expect(await idsOf('?status=ended')).toEqual([]);

    const ended = await post(platform.token, hospitalA, `doctor-employments/${id}/end`, { reason: REASON });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);

    expect(await idsOf('')).toEqual([]);
    expect(await idsOf('?status=active')).toEqual([]);
    expect(await idsOf('?status=ended')).toEqual([id]);
    expect(await idsOf('?status=all')).toEqual([id]);
    const [item] = dataOf<Page<EmploymentItem>>(
      await get(adminA.token, hospitalA, 'doctor-employments', '?status=all'),
    ).items;
    expect(item).toMatchObject({ active: false });
    expect(item!.endedAt).not.toBeNull();
  });

  it('searches by name, pages with a stable order, and isolates hospitals', async () => {
    const first = await seedDoctor('emp3a', 'Dr Zanzibar Alpha');
    const second = await seedDoctor('emp3b', 'Dr Zanzibar Beta');
    const other = await seedDoctor('emp3c', 'Dr Elsewhere');
    for (const d of [first, second]) {
      expect(
        (await post(platform.token, hospitalA, 'doctor-employments', { doctorId: d.doctorId, reason: REASON }))
          .status,
      ).toBe(201);
    }
    expect(
      (await post(platform.token, hospitalB, 'doctor-employments', { doctorId: other.doctorId, reason: REASON }))
        .status,
    ).toBe(201);

    const found = dataOf<Page<EmploymentItem>>(
      await get(adminA.token, hospitalA, 'doctor-employments', '?q=zanzibar'),
    );
    expect(found.totalItems).toBe(2);
    expect(
      dataOf<Page<EmploymentItem>>(await get(adminA.token, hospitalA, 'doctor-employments', '?q=elsewhere'))
        .totalItems,
    ).toBe(0);

    const one = dataOf<Page<EmploymentItem>>(
      await get(adminA.token, hospitalA, 'doctor-employments', '?pageSize=1&page=1'),
    );
    const two = dataOf<Page<EmploymentItem>>(
      await get(adminA.token, hospitalA, 'doctor-employments', '?pageSize=1&page=2'),
    );
    expect(one).toMatchObject({ page: 1, pageSize: 1, totalItems: 2, totalPages: 2 });
    expect(two).toMatchObject({ page: 2, pageSize: 1, totalItems: 2, totalPages: 2 });
    expect(one.items[0]!.id).not.toBe(two.items[0]!.id);
    const beyond = dataOf<Page<EmploymentItem>>(
      await get(adminA.token, hospitalA, 'doctor-employments', '?pageSize=1&page=3'),
    );
    expect(beyond.items).toEqual([]);
  });

  it.each(['?status=bogus', '?page=0', '?pageSize=101', '?pageSize=abc', '?q=', `?q=${'x'.repeat(121)}`])(
    'answers a malformed query %s with 422',
    async (query) => {
      expect((await get(adminA.token, hospitalA, 'doctor-employments', query)).status).toBe(422);
    },
  );

  it('answers a malformed hospital id with 404', async () => {
    expect((await get(platform.token, 'not-a-uuid', 'doctor-employments')).status).toBe(404);
  });
});

describe('GET hospitals/:id/staff-affiliations', () => {
  it('lists the own hospital for its admin, refuses another, allows a Platform Admin, refuses a doctor', async () => {
    const staffId = await seedStaff('Nurse Own Hospital');
    const started = await post(adminA.token, hospitalA, 'staff-affiliations', {
      staffId,
      departmentId,
      reason: REASON,
    });
    expect(started.status, JSON.stringify(started.body)).toBe(201);

    const own = await get(adminA.token, hospitalA, 'staff-affiliations');
    expect(own.status, JSON.stringify(own.body)).toBe(200);
    const page = dataOf<Page<AffiliationItem>>(own);
    expect(page.totalItems).toBe(1);
    expect(page.items[0]).toMatchObject({
      id: dataOf<{ id: string }>(started).id,
      staffId,
      displayName: 'Nurse Own Hospital',
      role: 'nurse',
      department: { id: departmentId },
      endedAt: null,
      active: true,
    });

    expect((await get(adminA.token, hospitalB, 'staff-affiliations')).status).toBe(403);
    expect((await get(platform.token, hospitalB, 'staff-affiliations')).status).toBe(200);
    expect((await get(doctorToken, hospitalA, 'staff-affiliations')).status).toBe(403);
  });

  it('filters by status, searches and pages; an end is reflected', async () => {
    const ids: string[] = [];
    for (const name of ['Nurse Quartz One', 'Nurse Quartz Two']) {
      const staffId = await seedStaff(name);
      ids.push(
        dataOf<{ id: string }>(await post(platform.token, hospitalA, 'staff-affiliations', { staffId, reason: REASON }))
          .id,
      );
    }
    const list = async (query: string) =>
      dataOf<Page<AffiliationItem>>(await get(adminA.token, hospitalA, 'staff-affiliations', query));

    expect((await list('')).totalItems).toBe(2);
    expect((await list('?q=quartz')).totalItems).toBe(2);
    expect((await list('?q=nomatch')).totalItems).toBe(0);
    expect(await list('?pageSize=1')).toMatchObject({ totalItems: 2, totalPages: 2 });

    const ended = await post(adminA.token, hospitalA, `staff-affiliations/${ids[0]}/end`, { reason: REASON });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);

    expect((await list('')).items.map((item) => item.id)).toEqual([ids[1]]);
    expect((await list('?status=ended')).items.map((item) => item.id)).toEqual([ids[0]]);
    expect((await list('?status=all')).totalItems).toBe(2);
  });

  it('omits a soft-deleted staff member, whose affiliation the end route would refuse', async () => {
    const kept = await seedStaff('Nurse Onyx Kept');
    const gone = await seedStaff('Nurse Onyx Gone');
    for (const staffId of [kept, gone]) {
      expect((await post(platform.token, hospitalA, 'staff-affiliations', { staffId, reason: REASON })).status).toBe(201);
    }
    await harness.prisma.staffMember.update({ where: { id: gone }, data: { deletedAt: new Date() } });

    const list = async (query: string) =>
      dataOf<Page<AffiliationItem>>(await get(adminA.token, hospitalA, 'staff-affiliations', query));
    expect((await list('?q=onyx')).items.map((item) => item.staffId)).toEqual([kept]);
    expect((await list('?q=onyx&status=all')).items.map((item) => item.staffId)).toEqual([kept]);
  });

  it('answers a malformed query with 422', async () => {
    expect((await get(adminA.token, hospitalA, 'staff-affiliations', '?status=revoked')).status).toBe(422);
    expect((await get(adminA.token, hospitalA, 'staff-affiliations', '?pageSize=0')).status).toBe(422);
  });
  /*
   * #261, D-261-05 (ADR-062): staff identity is platform-wide and the
   * affiliation is the hospital's. Ending an affiliation must not delete the
   * global identity, and one hospital cannot end another hospital's.
   */
  it('ends an affiliation without touching the staff identity, and never ends another hospital’s', async () => {
    const own = await seedStaff('Nurse Ends Here');
    const ownAffiliation = dataOf<{ id: string }>(
      await post(adminA.token, hospitalA, 'staff-affiliations', { staffId: own, departmentId, reason: REASON }).expect(201),
    ).id;
    const before = await harness.prisma.staffMember.findUniqueOrThrow({ where: { id: own } });

    const ended = await post(adminA.token, hospitalA, `staff-affiliations/${ownAffiliation}/end`, { reason: REASON });
    expect(ended.status, JSON.stringify(ended.body)).toBe(200);
    expect((await harness.prisma.hospitalStaffAffiliation.findUniqueOrThrow({ where: { id: ownAffiliation } })).endedAt).not.toBeNull();
    // The global identity is still there, unchanged and not soft-deleted.
    expect(await harness.prisma.staffMember.findUniqueOrThrow({ where: { id: own } })).toEqual(before);

    const elsewhere = await seedStaff('Nurse Other Hospital');
    const foreignAffiliation = dataOf<{ id: string }>(
      await post(platform.token, hospitalB, 'staff-affiliations', { staffId: elsewhere, reason: REASON }).expect(201),
    ).id;
    // Under B's path: refused. Under A's own path: not A's row.
    expect((await post(adminA.token, hospitalB, `staff-affiliations/${foreignAffiliation}/end`, { reason: REASON })).status).toBe(403);
    expect((await post(adminA.token, hospitalA, `staff-affiliations/${foreignAffiliation}/end`, { reason: REASON })).status).toBe(404);
    expect((await harness.prisma.hospitalStaffAffiliation.findUniqueOrThrow({ where: { id: foreignAffiliation } })).endedAt).toBeNull();
  });
});

describe('GET hospitals/:id/admins (platform tier, as the write routes)', () => {
  it('is refused to a Hospital Admin, even for its own hospital, as the assign route is', async () => {
    expect((await get(adminA.token, hospitalA, 'admins')).status).toBe(403);
    expect((await get(adminA.token, hospitalB, 'admins')).status).toBe(403);
    expect(
      (await post(adminA.token, hospitalA, 'admins', { userId: 'usr_x', reason: REASON })).status,
    ).toBe(403);
    expect((await get(doctorToken, hospitalA, 'admins')).status).toBe(403);
  });

  it('lists a hospital\'s administrators for a Platform Admin; assign and revoke are reflected', async () => {
    const candidate = await seedAdminToken(harness, 'listcandidate', 'none');
    const publicId = (
      await harness.prisma.user.findUniqueOrThrow({
        where: { id: candidate.userId },
        select: { publicId: true },
      })
    ).publicId;
    const list = async (query: string, hospitalId = hospitalB) =>
      dataOf<Page<AdminItem>>(await get(platform.token, hospitalId, 'admins', query));

    expect((await list('')).totalItems).toBe(0);

    const assigned = await post(platform.token, hospitalB, 'admins', { userId: publicId, reason: REASON });
    expect(assigned.status, JSON.stringify(assigned.body)).toBe(201);

    const active = await list('');
    expect(active).toMatchObject({ page: 1, pageSize: 20, totalItems: 1, totalPages: 1 });
    expect(active.items[0]).toMatchObject({ userId: publicId, role: 'admin', revokedAt: null, active: true });
    expect(Object.keys(active.items[0]!).sort()).toEqual(
      ['active', 'displayName', 'revokedAt', 'role', 'startedAt', 'userId'].sort(),
    );
    expect((await list('?q=nomatch-xyz')).totalItems).toBe(0);
    expect((await list('', hospitalA)).items.map((item) => item.userId)).not.toContain(publicId);

    const revoked = await post(platform.token, hospitalB, `admins/${publicId}/revoke`, { reason: REASON });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);

    expect((await list('')).totalItems).toBe(0);
    const only = await list('?status=revoked');
    expect(only.items).toHaveLength(1);
    expect(only.items[0]).toMatchObject({ userId: publicId, active: false });
    expect(only.items[0]!.revokedAt).not.toBeNull();
    expect((await list('?status=all')).totalItems).toBe(1);
    expect(await list('?status=all&pageSize=1')).toMatchObject({ totalItems: 1, totalPages: 1 });
  });

  it('answers a malformed query with 422', async () => {
    expect((await get(platform.token, hospitalA, 'admins', '?status=ended')).status).toBe(422);
    expect((await get(platform.token, hospitalA, 'admins', '?page=-1')).status).toBe(422);
  });
});

/**
 * Characterization of the D-02 access pattern for the staffing rosters (#283),
 * recorded before the pattern is consolidated: every permission combination,
 * with the audit row asserted in full.
 */
describe('#283 D-02 characterization — staffing roster access matrix', () => {
  const MISSING = '00000000-0000-4000-8000-000000000000';
  const rosters = [
    { path: 'doctor-employments', entity: 'doctor_employment' },
    { path: 'staff-affiliations', entity: 'hospital_staff_affiliation' },
  ] as const;

  const viewsBy = (actorId: string) =>
    harness.prisma.auditEvent.findMany({
      where: { actorId, eventType: 'hospital.operations_view' },
      orderBy: { occurredAt: 'asc' },
      select: { actorRole: true, hospitalId: true, target: true, payload: true },
    });

  it.each(rosters)('audits a Platform Admin $path read of a known hospital, and an unknown hospital FK-safe (200 empty)', async (roster) => {
    const known = await get(platform.token, hospitalB, roster.path);
    expect(known.status).toBe(200);
    const unknown = await get(platform.token, MISSING, roster.path);
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(200);
    expect(dataOf<Page<unknown>>(unknown)).toMatchObject({ items: [], totalItems: 0 });

    expect(await viewsBy(platform.userId)).toEqual([
      {
        actorRole: 'admin',
        hospitalId: hospitalB,
        target: `${roster.entity}:${hospitalB}`,
        payload: { resource: roster.entity, scope: 'one_hospital' },
      },
      {
        actorRole: 'admin',
        hospitalId: null,
        target: `${roster.entity}:${MISSING}`,
        payload: { resource: roster.entity, scope: 'unknown_hospital' },
      },
    ]);
  });

  it.each(rosters)('does not audit a Hospital Admin $path read of its own hospital; another or a nonexistent hospital is 403 forbidden', async (roster) => {
    expect((await get(adminA.token, hospitalA, roster.path)).status).toBe(200);
    for (const other of [hospitalB, MISSING]) {
      const response = await get(adminA.token, other, roster.path);
      expect(response.status, JSON.stringify(response.body)).toBe(403);
      expect(errorBody(response).code).toBe('forbidden');
    }
    expect(await viewsBy(adminA.userId)).toEqual([]);
  });

  it('audits a Platform Admin admins-roster read of a known and an unknown hospital; refuses the rest', async () => {
    expect((await get(platform.token, hospitalA, 'admins')).status).toBe(200);
    expect((await get(platform.token, MISSING, 'admins')).status).toBe(200);
    expect(await viewsBy(platform.userId)).toEqual([
      {
        actorRole: 'admin',
        hospitalId: hospitalA,
        target: `hospital_admin_assignment:${hospitalA}`,
        payload: { resource: 'hospital_admin_assignment', scope: 'one_hospital' },
      },
      {
        actorRole: 'admin',
        hospitalId: null,
        target: `hospital_admin_assignment:${MISSING}`,
        payload: { resource: 'hospital_admin_assignment', scope: 'unknown_hospital' },
      },
    ]);
    const none = await seedAdminToken(harness, 'listnone', 'none');
    for (const path of ['admins', 'doctor-employments', 'staff-affiliations']) {
      const response = await get(none.token, hospitalA, path);
      expect(response.status, path).toBe(403);
      expect(errorBody(response).code).toBe('forbidden');
    }
    expect(await viewsBy(none.userId)).toEqual([]);
  });
});
