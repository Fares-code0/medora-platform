/**
 * #261 (D-02, ADR-061 §10) — the rota and the working week are hospital-owned.
 *
 * Shifts follow the rooms/resources pattern (`HospitalOperationalAccess`):
 *  - a Hospital Admin lists and writes its own hospital's shifts only, the
 *    hospital taken from its server-side assignment, never from the request;
 *  - a shift is written for a staff member actively affiliated with that
 *    hospital, and records the hospital and the affiliation;
 *  - another hospital's shift, and a legacy shift with no hospital, are
 *    answered exactly as an unknown id is (404, row untouched);
 *  - a Platform Admin lists every hospital's (audited, narrowed by
 *    `?hospitalId=`) and every write answers 403.
 *
 * The working week:
 *  - each hospital keeps its own seven rows, unique on (hospital_id, day);
 *  - a hospital that has not saved one reads the platform-wide default
 *    (the hospital-less rows, never assigned to a hospital, #17);
 *  - a Platform Admin reads and saves only the default, and reads a
 *    hospital's week through the audited `?hospitalId=` filter.
 *
 * Synthetic data only. The platform-wide default week is shared with
 * administration-center.e2e-spec, so this suite only ever writes it with the
 * same canonical values that suite uses, and asserts on hospital rows.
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
} from './support/auth-app';
import {
  as,
  cleanupAdmins,
  seedAdminToken,
  seedDoctorToken,
} from './support/hospital-admin-fixture';

const ADMIN = '/api/v1/administration';
const PREFIX = 'WK261 ';
const MISSING = '00000000-0000-4000-8000-000000000000';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const FIVE_DAYS = [true, true, true, true, true, false, false];

interface WeekRow {
  day: string;
  open: boolean;
  startTime: string;
  endTime: string;
  breakLabel: string | null;
}
interface ShiftRow {
  id: string;
  staffId: string;
  kind: string;
  days: boolean[];
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let adminB = '';
let platform = '';
let platformUserId = '';
let adminAUserId = '';
let unscoped = '';
let doctor = '';
let departmentId = '';
const staffIds: string[] = [];

/** The canonical default week administration-center.e2e-spec also writes. */
const canonicalWeek = (): WeekRow[] =>
  DAYS.map((day) => ({
    day,
    open: day !== 'Sun',
    startTime: '08:00',
    endTime: '17:00',
    breakLabel: '13:00–14:00',
  }));
/** A week no other suite writes, so a hospital's own rows are recognisable. */
const hospitalWeek = (label: string): WeekRow[] =>
  DAYS.map((day) => ({
    day,
    open: day === 'Mon',
    startTime: '09:00',
    endTime: '13:00',
    breakLabel: label,
  }));

const get = (token: string, path: string, query = '') =>
  request(harness.server).get(`${ADMIN}${path}${query}`).set(as(token));
const put = (token: string, body: unknown, query = '') =>
  request(harness.server)
    .put(`${ADMIN}/working-days${query}`)
    .set(as(token))
    .send(body as object);
const postShift = (token: string, body: object, query = '') =>
  request(harness.server).post(`${ADMIN}/shifts${query}`).set(as(token)).send(body);
const delShift = (token: string, id: string) =>
  request(harness.server).delete(`${ADMIN}/shifts/${id}`).set(as(token));

async function staffAt(hospitalId: string | null, label: string): Promise<string> {
  const staff = await harness.prisma.db.staffMember.create({
    data: {
      name: `${PREFIX}${label}`,
      role: 'NURSE',
      title: 'Nurse',
      departmentId,
      phone: '+20 100 000 0000',
      email: `wk261.${randomUUID().slice(0, 12)}@medora.test`,
      workingHours: '08:00–16:00',
    },
    select: { id: true },
  });
  staffIds.push(staff.id);
  if (hospitalId !== null) {
    await harness.prisma.db.hospitalStaffAffiliation.create({
      data: { staffId: staff.id, hospitalId },
    });
  }
  return staff.id;
}

const shiftBody = (staffId: string, kind = 'morning') => ({ staffId, kind, days: FIVE_DAYS });

async function viewRows(actorId: string, target: string, act: () => Promise<void>) {
  const where = { actorId, eventType: 'hospital.operations_view', target };
  const before = new Set(
    (await harness.prisma.auditEvent.findMany({ where, select: { id: true } })).map((r) => r.id),
  );
  await act();
  const rows = await harness.prisma.auditEvent.findMany({
    where,
    select: { id: true, hospitalId: true, target: true, payload: true },
  });
  return rows.filter((row) => !before.has(row.id)).map(({ id: _id, ...row }) => row);
}

async function defaultRows() {
  return harness.prisma.clinicWorkingDay.findMany({
    where: { hospitalId: null },
    orderBy: { day: 'asc' },
  });
}

beforeAll(async () => {
  harness = await createAuthHarness('admin-261-ops');
  hospitalA = await fixtureHospital(harness.prisma, 'wk261a');
  hospitalB = await fixtureHospital(harness.prisma, 'wk261b');
  const seededA = await seedAdminToken(harness, 'wk261-admin-a', { hospitalId: hospitalA });
  adminA = seededA.token;
  adminAUserId = seededA.userId;
  adminB = (await seedAdminToken(harness, 'wk261-admin-b', { hospitalId: hospitalB })).token;
  const seededPlatform = await seedAdminToken(harness, 'wk261-platform', { platform: true });
  platform = seededPlatform.token;
  platformUserId = seededPlatform.userId;
  unscoped = (await seedAdminToken(harness, 'wk261-none', 'none')).token;
  doctor = await seedDoctorToken(harness, 'wk261-doctor');
  departmentId = (
    await harness.prisma.db.department.create({
      data: { name: `${PREFIX}catalogue ${randomUUID().slice(0, 8)}` },
      select: { id: true },
    })
  ).id;
  // The fixture hospitals are reused across runs: start each run with no own week.
  await harness.prisma.clinicWorkingDay.deleteMany({
    where: { hospitalId: { in: [hospitalA, hospitalB] } },
  });
  // A fresh database has no default week yet; give it the canonical one.
  if ((await defaultRows()).length === 0)
    expect((await put(platform, canonicalWeek())).status).toBe(200);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.clinicWorkingDay.deleteMany({
    where: { hospitalId: { in: [hospitalA, hospitalB] } },
  });
  await harness.prisma.staffShiftAssignment.deleteMany({ where: { staffId: { in: staffIds } } });
  await harness.prisma.hospitalStaffAffiliation.deleteMany({
    where: { staffId: { in: staffIds } },
  });
  await harness.prisma.staffMember.deleteMany({ where: { id: { in: staffIds } } });
  await harness.prisma.department.deleteMany({ where: { id: departmentId } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('#261 — the working week is each hospital’s own', () => {
  it('gives a hospital without its own week the platform-wide default', async () => {
    const response = await get(adminB, '/working-days');
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const week = dataOf<WeekRow[]>(response);
    expect(week).toHaveLength(7);
    expect(week.map((row) => row.day)).toEqual([...DAYS]);
    expect(await harness.prisma.clinicWorkingDay.count({ where: { hospitalId: hospitalB } })).toBe(
      0,
    );
  });

  it('saves a Hospital Admin’s week as its own seven rows, leaving the default and other hospitals untouched', async () => {
    const defaultsBefore = await defaultRows();
    const saved = await put(adminA, hospitalWeek('A'));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(dataOf<WeekRow[]>(saved)).toEqual(hospitalWeek('A'));

    const rows = await harness.prisma.clinicWorkingDay.findMany({
      where: { hospitalId: hospitalA },
    });
    expect(rows).toHaveLength(7);
    expect(dataOf<WeekRow[]>(await get(adminA, '/working-days').expect(200))).toEqual(
      hospitalWeek('A'),
    );
    // B still reads the default; the default rows are byte-for-byte unchanged.
    expect(dataOf<WeekRow[]>(await get(adminB, '/working-days').expect(200))).not.toEqual(
      hospitalWeek('A'),
    );
    expect(await harness.prisma.clinicWorkingDay.count({ where: { hospitalId: hospitalB } })).toBe(
      0,
    );
    expect(await defaultRows()).toEqual(defaultsBefore);
  });

  it('updates the same seven rows on a second save (no new rows)', async () => {
    await put(adminA, hospitalWeek('A1')).expect(200);
    const ids = (
      await harness.prisma.clinicWorkingDay.findMany({
        where: { hospitalId: hospitalA },
        select: { id: true },
      })
    )
      .map((row) => row.id)
      .sort();
    await put(adminA, hospitalWeek('A2')).expect(200);
    const after = await harness.prisma.clinicWorkingDay.findMany({
      where: { hospitalId: hospitalA },
    });
    expect(after.map((row) => row.id).sort()).toEqual(ids);
    expect(after.every((row) => row.breakLabel === 'A2')).toBe(true);
  });

  it('never lets a client-supplied hospital move a save or widen a read', async () => {
    await put(adminB, hospitalWeek('B-spoof'), `?hospitalId=${hospitalA}`)
      .set('X-Hospital-Id', hospitalA)
      .expect(200);
    expect(await harness.prisma.clinicWorkingDay.count({ where: { hospitalId: hospitalB } })).toBe(
      7,
    );
    expect(
      (await harness.prisma.clinicWorkingDay.findMany({ where: { hospitalId: hospitalA } })).every(
        (row) => row.breakLabel === 'A2',
      ),
    ).toBe(true);
    // A Hospital Admin naming another hospital reads nothing (an empty filter, not 403).
    const foreign = await get(adminB, '/working-days', `?hospitalId=${hospitalA}`);
    expect(foreign.status).toBe(200);
    expect(dataOf<WeekRow[]>(foreign)).toEqual([]);
    await harness.prisma.clinicWorkingDay.deleteMany({ where: { hospitalId: hospitalB } });
  });

  it('gives a Platform Admin the default unaudited, and a hospital’s week through an audited filter', async () => {
    const plain = await viewRows(platformUserId, 'clinic_working_day:all', async () => {
      expect(dataOf<WeekRow[]>(await get(platform, '/working-days').expect(200))).toHaveLength(7);
    });
    expect(plain).toEqual([]);

    const narrowed = await viewRows(platformUserId, `clinic_working_day:${hospitalA}`, async () => {
      expect(
        dataOf<WeekRow[]>(
          await get(platform, '/working-days', `?hospitalId=${hospitalA}`).expect(200),
        ),
      ).toEqual(hospitalWeek('A2'));
    });
    expect(narrowed).toEqual([
      {
        hospitalId: hospitalA,
        target: `clinic_working_day:${hospitalA}`,
        payload: { resource: 'clinic_working_day', scope: 'one_hospital' },
      },
    ]);

    const unknown = await get(platform, '/working-days', `?hospitalId=${MISSING}`);
    expect(unknown.status).toBe(200);
    expect(dataOf<WeekRow[]>(unknown)).toEqual([]);
  });

  it('lets a Platform Admin save only the default week, never a hospital’s', async () => {
    const before = await harness.prisma.clinicWorkingDay.findMany({
      where: { hospitalId: hospitalA },
      orderBy: { day: 'asc' },
    });
    expect((await put(platform, canonicalWeek(), `?hospitalId=${hospitalA}`)).status).toBe(200);
    expect(
      await harness.prisma.clinicWorkingDay.findMany({
        where: { hospitalId: hospitalA },
        orderBy: { day: 'asc' },
      }),
    ).toEqual(before);
    expect(await defaultRows()).toHaveLength(7);
  });

  it('refuses an unscoped administrator and a doctor, read and write', async () => {
    // The unscoped administrator reaches the service and is refused there;
    // the doctor is refused earlier, by the role and clinical-standing gates.
    const read = await get(unscoped, '/working-days');
    expect(read.status).toBe(403);
    expect(errorBody(read).code).toBe('forbidden');
    for (const token of [unscoped, doctor]) {
      expect((await get(token, '/working-days')).status).toBe(403);
      expect((await put(token, hospitalWeek('X'))).status).toBe(403);
    }
  });
});

describe('#261 — a shift is its hospital’s own', () => {
  it('creates a shift for staff affiliated with the caller’s hospital, recording the hospital and the affiliation', async () => {
    const staffId = await staffAt(hospitalA, 'nurse-a');
    const created = await postShift(adminA, shiftBody(staffId));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const view = dataOf<ShiftRow>(created);
    expect(Object.keys(view).sort()).toEqual(['days', 'id', 'kind', 'staffId']);

    const row = await harness.prisma.staffShiftAssignment.findUniqueOrThrow({
      where: { id: view.id },
    });
    const affiliation = await harness.prisma.hospitalStaffAffiliation.findFirstOrThrow({
      where: { staffId, hospitalId: hospitalA, endedAt: null },
    });
    expect(row.hospitalId).toBe(hospitalA);
    expect(row.hospitalStaffAffiliationId).toBe(affiliation.id);
  });

  it('refuses staff affiliated elsewhere, unaffiliated, with an ended affiliation, or unknown, with 422 staffId and writes nothing', async () => {
    const elsewhere = await staffAt(hospitalB, 'nurse-b');
    const nowhere = await staffAt(null, 'nurse-none');
    const ended = await staffAt(hospitalA, 'nurse-ended');
    await harness.prisma.hospitalStaffAffiliation.updateMany({
      where: { staffId: ended },
      data: { endedAt: new Date() },
    });

    for (const staffId of [elsewhere, nowhere, ended, MISSING]) {
      const response = await postShift(adminA, shiftBody(staffId));
      expect(response.status, staffId).toBe(422);
      expect(errorBody(response).fieldErrors).toHaveProperty('staffId');
    }
    expect(
      await harness.prisma.staffShiftAssignment.count({
        where: { staffId: { in: [elsewhere, nowhere, ended] } },
      }),
    ).toBe(0);
  });

  it('answers a second shift of the same kind for the same staff 409', async () => {
    const staffId = await staffAt(hospitalA, 'nurse-dup');
    await postShift(adminA, shiftBody(staffId, 'evening')).expect(201);
    const duplicate = await postShift(adminA, shiftBody(staffId, 'evening'));
    expect(duplicate.status).toBe(409);
    expect(errorBody(duplicate).code).toBe('conflict');
  });

  it('never lets a client-supplied hospital move a create', async () => {
    const staffId = await staffAt(hospitalB, 'nurse-spoof');
    // B's staff, created by B, while naming A in the query and headers.
    const created = await postShift(adminB, shiftBody(staffId), `?hospitalId=${hospitalA}`)
      .set('X-Hospital-Id', hospitalA)
      .expect(201);
    const row = await harness.prisma.staffShiftAssignment.findUniqueOrThrow({
      where: { id: dataOf<ShiftRow>(created).id },
    });
    expect(row.hospitalId).toBe(hospitalB);
  });

  it('lists each hospital’s own shifts only, and hides legacy shifts from every Hospital Admin', async () => {
    const inA = dataOf<ShiftRow>(
      await postShift(adminA, shiftBody(await staffAt(hospitalA, 'list-a'))).expect(201),
    ).id;
    const inB = dataOf<ShiftRow>(
      await postShift(adminB, shiftBody(await staffAt(hospitalB, 'list-b'))).expect(201),
    ).id;
    const legacy = (
      await harness.prisma.db.staffShiftAssignment.create({
        data: { staffId: await staffAt(null, 'list-legacy'), kind: 'MORNING', days: FIVE_DAYS },
        select: { id: true },
      })
    ).id;

    const seenByA = dataOf<ShiftRow[]>(await get(adminA, '/shifts').expect(200)).map(
      (row) => row.id,
    );
    const seenByB = dataOf<ShiftRow[]>(await get(adminB, '/shifts').expect(200)).map(
      (row) => row.id,
    );
    expect(seenByA).toContain(inA);
    expect(seenByA).not.toContain(inB);
    expect(seenByA).not.toContain(legacy);
    expect(seenByB).toContain(inB);
    expect(seenByB).not.toContain(inA);
    expect(seenByB).not.toContain(legacy);

    const seenByPlatform = dataOf<ShiftRow[]>(await get(platform, '/shifts').expect(200)).map(
      (row) => row.id,
    );
    expect(seenByPlatform).toEqual(expect.arrayContaining([inA, inB, legacy]));
  });

  it('answers another hospital’s and a legacy shift 404 on delete, exactly as an unknown id, and leaves them untouched', async () => {
    const inA = dataOf<ShiftRow>(
      await postShift(adminA, shiftBody(await staffAt(hospitalA, 'del-a'))).expect(201),
    ).id;
    const legacy = (
      await harness.prisma.db.staffShiftAssignment.create({
        data: { staffId: await staffAt(null, 'del-legacy'), kind: 'ON_CALL', days: FIVE_DAYS },
        select: { id: true },
      })
    ).id;

    const unknown = await delShift(adminB, MISSING);
    for (const id of [inA, legacy]) {
      const response = await delShift(adminB, id);
      expect(response.status).toBe(404);
      expect(response.body).toEqual(unknown.body);
    }
    expect((await delShift(adminA, legacy)).status).toBe(404);
    for (const id of [inA, legacy]) {
      expect(
        (await harness.prisma.staffShiftAssignment.findUniqueOrThrow({ where: { id } })).deletedAt,
      ).toBeNull();
    }
    // Positive control: the owning hospital's admin removes its own.
    expect((await delShift(adminA, inA)).status).toBe(204);
    expect(
      (await harness.prisma.staffShiftAssignment.findUniqueOrThrow({ where: { id: inA } }))
        .deletedAt,
    ).not.toBeNull();
  });

  it('lets a Platform Admin read every hospital’s shifts (audited) and narrow by ?hospitalId=, and refuses its writes', async () => {
    const staffId = await staffAt(hospitalA, 'platform-a');
    const inA = dataOf<ShiftRow>(await postShift(adminA, shiftBody(staffId)).expect(201)).id;

    const all = await viewRows(platformUserId, 'staff_shift_assignment:all', async () => {
      await get(platform, '/shifts').expect(200);
    });
    expect(all).toEqual([
      {
        hospitalId: null,
        target: 'staff_shift_assignment:all',
        payload: { resource: 'staff_shift_assignment', scope: 'all_hospitals' },
      },
    ]);
    const narrowed = dataOf<ShiftRow[]>(
      await get(platform, '/shifts', `?hospitalId=${hospitalB}`).expect(200),
    ).map((r) => r.id);
    expect(narrowed).not.toContain(inA);

    const create = await postShift(platform, shiftBody(staffId, 'on-call'));
    expect(create.status).toBe(403);
    expect(errorBody(create).code).toBe('forbidden');
    expect((await delShift(platform, inA)).status).toBe(403);
    expect(
      (await harness.prisma.staffShiftAssignment.findUniqueOrThrow({ where: { id: inA } }))
        .deletedAt,
    ).toBeNull();
    expect(
      await harness.prisma.staffShiftAssignment.count({ where: { staffId, kind: 'ON_CALL' } }),
    ).toBe(0);
  });

  it('does not audit a Hospital Admin reading its own shifts', async () => {
    const rows = await viewRows(adminAUserId, `staff_shift_assignment:${hospitalA}`, async () => {
      await get(adminA, '/shifts').expect(200);
    });
    expect(rows).toEqual([]);
  });

  it('refuses an unscoped administrator and a doctor, read and write', async () => {
    const staffId = await staffAt(hospitalA, 'refused');
    for (const token of [unscoped, doctor]) {
      expect((await get(token, '/shifts')).status).toBe(403);
      expect((await postShift(token, shiftBody(staffId))).status).toBe(403);
      expect((await delShift(token, MISSING)).status).toBe(403);
    }
    expect(await harness.prisma.staffShiftAssignment.count({ where: { staffId } })).toBe(0);
  });
});
