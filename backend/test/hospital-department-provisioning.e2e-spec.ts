/**
 * Standard departments at hospital onboarding (#265 option D, P1 to P4;
 * `docs/multi-hospital/DEPARTMENT_PROVISIONING_AT_ONBOARDING.md` section 6).
 * The criterion each test covers is named in its title.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { TransactionalAuditWriter } from '../src/shared/audit';
import { IdempotencyStore } from '../src/shared/idempotency';

import { type AuthHarness, createAuthHarness, dataOf, errorBody } from './support/auth-app';
import { waitUntil } from './support/barrier';
import {
  as,
  cleanupAdmins,
  makeHospital,
  seedAdminToken,
  seedDoctorToken,
  seedPatientToken,
} from './support/hospital-admin-fixture';

const API = '/api/v1';
const TAG = `prov-${randomUUID().slice(0, 8)}`;
const REASON = 'Staffing change recorded by the e2e suite';

interface HospitalBody {
  id: string;
  publicId: string;
  name: string;
}
interface DepartmentBody {
  id: string;
  name: string;
  status: string;
  catalogueDepartmentId: string | null;
}

let harness: AuthHarness;
let platform: { token: string; userId: string };
const catalogue = { active: '', inactive: '', deleted: '' };
const hospitals: string[] = [];

beforeAll(async () => {
  harness = await createAuthHarness('hospital-provisioning');
  await cleanupAdmins(harness);
  await harness.reset();
  platform = await seedAdminToken(harness, 'platform', { platform: true });
  const entry = async (name: string, data: object): Promise<string> =>
    (
      await harness.prisma.department.create({
        data: { name: `${TAG} ${name}`, description: `About ${name}`, ...data },
        select: { id: true },
      })
    ).id;
  catalogue.active = await entry('active', {});
  catalogue.inactive = await entry('inactive', { status: 'INACTIVE' });
  catalogue.deleted = await entry('deleted', { deletedAt: new Date() });
}, 90_000);

/**
 * Other suites add catalogue rows and delete them again while this one runs;
 * a copied link would refuse their delete. So no hospital outlives its test.
 */
async function removeHospitals(): Promise<void> {
  const where = { hospitalId: { in: hospitals } };
  await harness.prisma.doctorEmployment.deleteMany({ where });
  await harness.prisma.hospitalStaffAffiliation.deleteMany({ where });
  await harness.prisma.hospitalRoleAssignment.deleteMany({ where });
  await harness.prisma.hospitalDepartment.deleteMany({ where });
  await harness.prisma.auditEvent.deleteMany({ where }).catch(() => undefined);
  await harness.prisma.hospital.deleteMany({ where: { id: { in: hospitals } } });
  hospitals.length = 0;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await removeHospitals();
});

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.staffMember.deleteMany({ where: { email: { startsWith: TAG } } });
  await harness.prisma.department.deleteMany({ where: { name: { startsWith: TAG } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

function create(name: string, options: { key?: string; body?: object } = {}) {
  const call = request(harness.server).post(`${API}/hospitals`).set(as(platform.token));
  return (options.key === undefined ? call : call.set('Idempotency-Key', options.key)).send({
    name: `${TAG} ${name}`,
    ...options.body,
  });
}

async function onboard(name: string): Promise<HospitalBody> {
  const response = await create(name);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const body = dataOf<HospitalBody>(response);
  hospitals.push(body.id);
  return body;
}

const rowsOf = (hospitalId: string) =>
  harness.prisma.hospitalDepartment.findMany({ where: { hospitalId } });
const eventsOf = (hospitalId: string) =>
  harness.prisma.auditEvent.findMany({
    where: { hospitalId, eventType: 'hospital.departments_provisioned' },
  });
/** The provisioned row of this suite's own active catalogue entry. */
async function ownRow(hospitalId: string): Promise<{ id: string }> {
  return harness.prisma.hospitalDepartment.findFirstOrThrow({
    where: { hospitalId, catalogueDepartmentId: catalogue.active },
  });
}

describe('creating a hospital provisions the standard departments', () => {
  it('copies each active entry once, INACTIVE and linked, and no inactive or deleted one (1, 3, 8, 9)', async () => {
    const existing = await makeHospital(harness, `${TAG} existing`);
    hospitals.push(existing);
    const hospital = await onboard('copy');

    const rows = await rowsOf(hospital.id);
    expect(rows.every((row) => row.status === 'INACTIVE' && row.deletedAt === null)).toBe(true);
    const links = rows.map((row) => row.catalogueDepartmentId);
    expect(new Set(links).size).toBe(links.length);
    expect(links).not.toContain(null);
    expect(links).toContain(catalogue.active);
    expect(links).not.toContain(catalogue.inactive);
    expect(links).not.toContain(catalogue.deleted);
    // The seeded catalogue came along, not only this suite's entry.
    expect(rows.length).toBeGreaterThanOrEqual(12);
    expect(rows.find((row) => row.catalogueDepartmentId === catalogue.active)).toMatchObject({
      name: `${TAG} active`,
      description: 'About active',
    });

    const events = await eventsOf(hospital.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: platform.userId,
      target: `hospital:${hospital.publicId}`,
      payload: { departments: rows.length, source: 'system_provisioning' },
    });

    expect(await rowsOf(existing)).toEqual([]);
    expect(await eventsOf(existing)).toEqual([]);
  });

  it('leaves neither hospital nor department when the transaction fails (2)', async () => {
    const before = await harness.prisma.hospitalDepartment.count({
      where: { catalogueDepartmentId: catalogue.active },
    });
    const write = vi
      .spyOn(harness.app.get(TransactionalAuditWriter), 'recordWithin')
      .mockRejectedValue(new Error('the event cannot be written'));

    const response = await create('rolled back');
    expect(write).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(500);
    expect(await harness.prisma.hospital.count({ where: { name: `${TAG} rolled back` } })).toBe(0);
    expect(
      await harness.prisma.hospitalDepartment.count({ where: { catalogueDepartmentId: catalogue.active } }),
    ).toBe(before);
  });

  it('replays the first result for the same Idempotency-Key and creates nothing (7)', async () => {
    const key = randomUUID();
    const first = await create('keyed', { key });
    expect(first.status).toBe(201);
    const hospital = dataOf<HospitalBody>(first);
    hospitals.push(hospital.id);
    const departments = (await rowsOf(hospital.id)).length;

    const again = await create('keyed', { key });
    expect(again.status).toBe(201);
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(dataOf<HospitalBody>(again)).toEqual(hospital);

    expect(await harness.prisma.hospital.count({ where: { name: `${TAG} keyed` } })).toBe(1);
    expect(await rowsOf(hospital.id)).toHaveLength(departments);
    expect(await eventsOf(hospital.id)).toHaveLength(1);

    const other = await create('another name', { key });
    expect(other.status).toBe(422);
    expect(errorBody(other).code).toBe('idempotency_key_reused');
  });

  it('two requests with one key at the same moment create one hospital (7)', async () => {
    const key = randomUUID();
    const responses = await Promise.all([1, 2, 3, 4].map(() => create('parallel', { key })));
    const made = await harness.prisma.hospital.findMany({ where: { name: `${TAG} parallel` } });
    hospitals.push(...made.map((row) => row.id));
    expect(made).toHaveLength(1);
    expect(responses.some((response) => response.status === 201)).toBe(true);
    for (const response of responses) expect([201, 409]).toContain(response.status);
  });

  it('gives the key back when the creation failed', async () => {
    const key = randomUUID();
    const spy = vi
      .spyOn(harness.app.get(TransactionalAuditWriter), 'recordWithin')
      .mockRejectedValueOnce(new Error('the event cannot be written'));
    expect((await create('retried', { key })).status).toBe(500);
    spy.mockRestore();

    const retried = await create('retried', { key });
    expect(retried.status, JSON.stringify(retried.body)).toBe(201);
    expect(retried.headers['idempotency-replayed']).toBeUndefined();
    hospitals.push(dataOf<HospitalBody>(retried).id);
  });
});

describe('the key and the hospital commit together (D-06)', () => {
  it('replays the hospital when the server stopped right after the commit', async () => {
    const key = randomUUID();
    // What the interceptor stores after the handler is lost: only what the
    // creation's own transaction stored is left.
    vi.spyOn(harness.app.get(IdempotencyStore), 'complete').mockRejectedValue(new Error('stopped'));
    const first = await create('stopped', { key });
    expect(first.status).toBe(201);
    hospitals.push(dataOf<HospitalBody>(first).id);

    const again = await create('stopped', { key });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.headers['idempotency-replayed']).toBe('true');
    expect(dataOf<HospitalBody>(again)).toEqual(dataOf<HospitalBody>(first));
    expect(await harness.prisma.hospital.count({ where: { name: `${TAG} stopped` } })).toBe(1);
  });

  it('leaves no hospital when the result can no longer be stored', async () => {
    const key = randomUUID();
    const writer = harness.app.get(TransactionalAuditWriter);
    const write = writer.recordWithin.bind(writer);
    // The key is lost while the creation is still open.
    vi.spyOn(writer, 'recordWithin').mockImplementationOnce(async (...args) => {
      await harness.prisma.idempotencyRecord.deleteMany({ where: { userId: platform.userId, key } });
      return write(...args);
    });

    const response = await create('lost key', { key });
    const made = await harness.prisma.hospital.findMany({ where: { name: `${TAG} lost key` } });
    hospitals.push(...made.map((row) => row.id));
    expect(made).toEqual([]);
    expect(response.status, JSON.stringify(response.body)).toBe(409);
  });
});

describe('who manages the provisioned departments', () => {
  it('only the hospital’s own Hospital Admin, before and after one is assigned (4, 5)', async () => {
    const hospital = await onboard('managed');
    const elsewhere = await makeHospital(harness, `${TAG} elsewhere`);
    hospitals.push(elsewhere);
    const row = await ownRow(hospital.id);
    const base = `${API}/hospitals/${hospital.id}/departments`;
    const patch = (token: string, body: object) =>
      request(harness.server).patch(`${base}/${row.id}`).set(as(token)).send(body);
    const platformRefused = async (): Promise<void> => {
      expect((await patch(platform.token, { status: 'ACTIVE' })).status).toBe(403);
      const added = await request(harness.server)
        .post(base)
        .set(as(platform.token))
        .send({ name: `${TAG} by platform` });
      expect(added.status).toBe(403);
    };

    await platformRefused();
    const own = await seedAdminToken(harness, 'own-admin', { hospitalId: hospital.id });
    await platformRefused();
    const foreign = await seedAdminToken(harness, 'foreign-admin', { hospitalId: elsewhere });
    expect((await patch(foreign.token, { status: 'ACTIVE' })).status).toBe(403);

    const activated = await patch(own.token, { status: 'ACTIVE' });
    expect(activated.status, JSON.stringify(activated.body)).toBe(200);
    expect(dataOf<DepartmentBody>(activated)).toMatchObject({
      status: 'ACTIVE',
      catalogueDepartmentId: catalogue.active,
    });
    const renamed = await patch(own.token, { name: `${TAG} renamed` });
    expect(dataOf<DepartmentBody>(renamed).name).toBe(`${TAG} renamed`);
    expect(dataOf<DepartmentBody>(await patch(own.token, { status: 'INACTIVE' })).status).toBe('INACTIVE');
  });

  it('shows a patient only the activated one (6)', async () => {
    const hospital = await onboard('seen by patients');
    const row = await ownRow(hospital.id);
    const patient = await seedPatientToken(harness, 'patient');
    const seen = async (): Promise<string> => {
      const response = await request(harness.server)
        .get(`${API}/patient/hospitals/${hospital.id}`)
        .set(as(patient));
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      return JSON.stringify(response.body);
    };

    const before = await seen();
    for (const department of await rowsOf(hospital.id)) expect(before).not.toContain(department.id);

    await harness.prisma.hospitalDepartment.update({ where: { id: row.id }, data: { status: 'ACTIVE' } });
    const after = await seen();
    expect(after).toContain(row.id);
    for (const department of await rowsOf(hospital.id)) {
      if (department.id !== row.id) expect(after).not.toContain(department.id);
    }
  });
});

describe('P4: nobody is assigned to an inactive department', () => {
  const inactive = { departmentId: ['The department is not active'] };

  it('refuses a new employment and transfer with 422, and leaves an existing one alone', async () => {
    const hospital = await onboard('employs');
    const from = await makeHospital(harness, `${TAG} from`);
    hospitals.push(from);
    const row = await ownRow(hospital.id);
    await seedDoctorToken(harness, 'doctor');
    const doctor = await harness.prisma.doctor.findFirstOrThrow({
      where: { user: { email: { startsWith: 'doctor@hospital-provisioning.' } } },
      select: { id: true },
    });
    const employ = (hospitalId: string, body: object) =>
      request(harness.server)
        .post(`${API}/hospitals/${hospitalId}/doctor-employments`)
        .set(as(platform.token))
        .send({ doctorId: doctor.id, reason: REASON, ...body });
    const transfer = (toHospitalId: string, body: object) =>
      request(harness.server)
        .post(`${API}/doctors/${doctor.id}/transfer`)
        .set(as(platform.token))
        .send({ toHospitalId, reason: REASON, ...body });

    const refused = await employ(hospital.id, { departmentId: row.id });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(errorBody(refused).fieldErrors).toEqual(inactive);
    expect(await harness.prisma.doctorEmployment.count({ where: { doctorId: doctor.id } })).toBe(0);

    expect((await employ(from, {})).status).toBe(201);
    const moved = await transfer(hospital.id, { departmentId: row.id });
    expect(moved.status, JSON.stringify(moved.body)).toBe(422);
    expect(errorBody(moved).fieldErrors).toEqual(inactive);
    // The refused transfer ended nothing.
    expect(
      await harness.prisma.doctorEmployment.count({ where: { hospitalId: from, endedAt: null } }),
    ).toBe(1);

    await harness.prisma.hospitalDepartment.update({ where: { id: row.id }, data: { status: 'ACTIVE' } });
    const accepted = await transfer(hospital.id, { departmentId: row.id });
    expect(accepted.status, JSON.stringify(accepted.body)).toBeLessThan(300);

    // Deactivated later: the doctor stays in it, is listed, and can still be ended.
    await harness.prisma.hospitalDepartment.update({ where: { id: row.id }, data: { status: 'INACTIVE' } });
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { hospitalId: hospital.id, endedAt: null },
    });
    expect(employment.hospitalDepartmentId).toBe(row.id);
    const listed = await request(harness.server)
      .get(`${API}/hospitals/${hospital.id}/doctor-employments`)
      .set(as(platform.token));
    expect(JSON.stringify(listed.body)).toContain(row.id);
    const ended = await request(harness.server)
      .post(`${API}/hospitals/${hospital.id}/doctor-employments/${employment.id}/end`)
      .set(as(platform.token))
      .send({ reason: REASON });
    expect(ended.status, JSON.stringify(ended.body)).toBeLessThan(300);
  });

  it('refuses a new staff affiliation with 422', async () => {
    const hospital = await onboard('affiliates');
    const row = await ownRow(hospital.id);
    const staff = await harness.prisma.staffMember.create({
      data: {
        name: `${TAG} Staff`,
        email: `${TAG}@staff.test`,
        role: 'RECEPTIONIST',
        title: 'Reception',
        workingHours: '09:00-17:00',
        phone: '+20 100 000 0000',
        departmentId: catalogue.active,
      },
      select: { id: true },
    });
    const affiliate = () =>
      request(harness.server)
        .post(`${API}/hospitals/${hospital.id}/staff-affiliations`)
        .set(as(platform.token))
        .send({ staffId: staff.id, departmentId: row.id, reason: REASON });

    const refused = await affiliate();
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(errorBody(refused).fieldErrors).toEqual(inactive);
    await harness.prisma.hospitalDepartment.update({ where: { id: row.id }, data: { status: 'ACTIVE' } });
    expect((await affiliate()).status).toBe(201);
  });

  it('refuses an affiliation when the department is being deactivated at that moment', async () => {
    const hospital = await onboard('races');
    const row = await ownRow(hospital.id);
    await harness.prisma.hospitalDepartment.update({ where: { id: row.id }, data: { status: 'ACTIVE' } });
    const staff = await harness.prisma.staffMember.create({
      data: {
        name: `${TAG} Racing staff`,
        email: `${TAG}-race@staff.test`,
        role: 'RECEPTIONIST',
        title: 'Reception',
        workingHours: '09:00-17:00',
        phone: '+20 100 000 0001',
        departmentId: catalogue.active,
      },
      select: { id: true },
    });

    const affiliated = await harness.prisma.$transaction(
      async (tx) => {
        await tx.hospitalDepartment.update({ where: { id: row.id }, data: { status: 'INACTIVE' } });
        const response = request(harness.server)
          .post(`${API}/hospitals/${hospital.id}/staff-affiliations`)
          .set(as(platform.token))
          .send({ staffId: staff.id, departmentId: row.id, reason: REASON })
          .then((answer) => answer);
        // Commit only once the request waits for this row, so the order is certain.
        await waitUntil(async () => {
          const [waiting] = await harness.prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'
               AND query ILIKE '%hospital_departments%FOR SHARE%'`;
          return (waiting?.n ?? 0) > 0 ? true : undefined;
        }, 'the affiliation to wait for the department');
        return { response };
      },
      { timeout: 20_000 },
    );

    const refused = await affiliated.response;
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(errorBody(refused).fieldErrors).toEqual(inactive);
    expect(await harness.prisma.hospitalStaffAffiliation.count({ where: { staffId: staff.id } })).toBe(0);
  });
});
