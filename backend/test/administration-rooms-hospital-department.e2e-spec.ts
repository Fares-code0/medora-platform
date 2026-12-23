/**
 * #287 — a Hospital Admin names a room's department by a department of its
 * own hospital (`hospitalDepartmentId`).
 *
 * Asserted against the stored row, not only the response: the catalogue
 * `department_id` always follows the hospital department's link, another
 * hospital's department is answered as an unknown one, and a request that
 * sends only `departmentId` behaves as it did before.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, errorBody, fixtureHospital } from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken, seedDoctorToken } from './support/hospital-admin-fixture';

const ROOMS = '/api/v1/administration/rooms';
const PREFIX = 'RHD287 ';
const MISSING = '00000000-0000-4000-8000-000000000000';

interface RoomView {
  id: string;
  name: string;
  departmentId: string;
  hospitalDepartmentId: string | null;
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let platform = '';
let catalogue1 = '';
let catalogue2 = '';
let removedCatalogue = '';
/** Hospital A's departments, by what makes each one different. */
let linked1 = '';
let linked1Twin = '';
let linked2 = '';
let inactive = '';
let unlinked = '';
let linkedToRemoved = '';
let removed = '';
let foreign = '';

const unique = (label: string) => `${PREFIX}${label} ${randomUUID().slice(0, 8)}`;
const body = (fields: object) => ({ name: unique('room'), kind: 'consultation', capacity: 2, ...fields });
const post = (token: string, payload: object) => request(harness.server).post(ROOMS).set(as(token)).send(payload);
const patch = (token: string, id: string, payload: object) =>
  request(harness.server).patch(`${ROOMS}/${id}`).set(as(token)).send(payload);

async function create(fields: object): Promise<RoomView> {
  const response = await post(adminA, body(fields));
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return dataOf<RoomView>(response);
}

const pairOf = (id: string) =>
  harness.prisma.room.findUniqueOrThrow({
    where: { id },
    select: { hospitalId: true, departmentId: true, hospitalDepartmentId: true },
  });

beforeAll(async () => {
  harness = await createAuthHarness('admin-rooms-hospital-department');
  hospitalA = await fixtureHospital(harness.prisma, 'rhd287a');
  hospitalB = await fixtureHospital(harness.prisma, 'rhd287b');
  adminA = (await seedAdminToken(harness, 'rhd287-admin-a', { hospitalId: hospitalA })).token;
  platform = (await seedAdminToken(harness, 'rhd287-platform', { platform: true })).token;

  const catalogue = async (deletedAt: Date | null = null) =>
    (await harness.prisma.department.create({ data: { name: unique('catalogue'), deletedAt }, select: { id: true } })).id;
  catalogue1 = await catalogue();
  catalogue2 = await catalogue();
  removedCatalogue = await catalogue(new Date());

  const department = async (hospitalId: string, catalogueDepartmentId: string | null, extra: object = {}) =>
    (
      await harness.prisma.hospitalDepartment.create({
        data: { hospitalId, name: unique('department'), catalogueDepartmentId, ...extra },
        select: { id: true },
      })
    ).id;
  linked1 = await department(hospitalA, catalogue1);
  linked1Twin = await department(hospitalA, catalogue1);
  linked2 = await department(hospitalA, catalogue2);
  inactive = await department(hospitalA, catalogue1, { status: 'INACTIVE' });
  unlinked = await department(hospitalA, null);
  linkedToRemoved = await department(hospitalA, removedCatalogue);
  removed = await department(hospitalA, catalogue1, { deletedAt: new Date() });
  foreign = await department(hospitalB, catalogue1);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.room.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await harness.prisma.hospitalDepartment.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await harness.prisma.department.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('#287 — a room names a department of its own hospital', () => {
  it('creates a room from a department the Hospital Admin can list, storing and returning both ids', async () => {
    const listed = await request(harness.server)
      .get(`/api/v1/hospitals/${hospitalA}/departments?pageSize=100`)
      .set(as(adminA))
      .expect(200);
    expect(dataOf<{ items: { id: string }[] }>(listed).items.map((row) => row.id)).toContain(linked1);

    const room = await create({ hospitalDepartmentId: linked1 });
    expect(room).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
    expect(await pairOf(room.id)).toEqual({
      hospitalId: hospitalA,
      departmentId: catalogue1,
      hospitalDepartmentId: linked1,
    });

    const rooms = dataOf<RoomView[]>(await request(harness.server).get(ROOMS).set(as(adminA)).expect(200));
    expect(rooms.find((row) => row.id === room.id)).toMatchObject({ hospitalDepartmentId: linked1 });
  });

  it('moves a room to another department, changing both ids together', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    const moved = await patch(adminA, room.id, { hospitalDepartmentId: linked2 }).expect(200);
    expect(dataOf<RoomView>(moved)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: linked2 });
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: linked2 });
  });

  it('records the department chosen when two share one catalogue entry', async () => {
    const room = await create({ hospitalDepartmentId: linked1Twin });
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1Twin });
  });

  it('gives a room created the older way its hospital department on update', async () => {
    const room = await create({ departmentId: catalogue1 });
    await patch(adminA, room.id, { hospitalDepartmentId: linked2 }).expect(200);
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: linked2 });
  });

  it('leaves both ids alone when an update names neither', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    await patch(adminA, room.id, { capacity: 5 }).expect(200);
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
  });

  it('follows a department that is linked to another catalogue entry, and touches no other room', async () => {
    const relinked = (
      await harness.prisma.hospitalDepartment.create({
        data: { hospitalId: hospitalA, name: unique('department'), catalogueDepartmentId: catalogue1 },
        select: { id: true },
      })
    ).id;
    const room = await create({ hospitalDepartmentId: relinked });
    const other = await create({ hospitalDepartmentId: linked1 });
    const relink = (body: object) =>
      request(harness.server)
        .patch(`/api/v1/hospitals/${hospitalA}/departments/${relinked}`)
        .set(as(adminA))
        .send(body)
        .expect(200);

    await relink({ catalogueDepartmentId: catalogue2 });
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: relinked });
    expect(await pairOf(other.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });

    // `rooms.department_id` is NOT NULL: unlinking leaves the last value.
    await relink({ catalogueDepartmentId: null });
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: relinked });
  });

  it('accepts an inactive department, as employments and affiliations do', async () => {
    const room = await create({ hospitalDepartmentId: inactive });
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: inactive });
  });

  it('refuses another hospital’s, a removed and an unknown department with one identical 422, writing nothing', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    for (const write of [
      (id: string) => post(adminA, body({ hospitalDepartmentId: id })),
      (id: string) => patch(adminA, room.id, { hospitalDepartmentId: id, capacity: 9 }),
    ]) {
      const before = await harness.prisma.room.count({ where: { name: { startsWith: PREFIX } } });
      const answers = [];
      for (const id of [foreign, removed, MISSING]) {
        const response = await write(id);
        expect(response.status, JSON.stringify(response.body)).toBe(422);
        const { code, message, fieldErrors } = errorBody(response);
        answers.push({ code, message, fieldErrors });
      }
      expect(answers[0]!.fieldErrors).toEqual({
        hospitalDepartmentId: ['The department is not part of this hospital'],
      });
      expect(answers[1]).toEqual(answers[0]);
      expect(answers[2]).toEqual(answers[0]);
      expect(await harness.prisma.room.count({ where: { name: { startsWith: PREFIX } } })).toBe(before);
    }
    const row = await harness.prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    expect(row).toMatchObject({ capacity: 2, departmentId: catalogue1, hospitalDepartmentId: linked1 });
  });

  it('answers 422 for a department with no live catalogue link', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    for (const id of [unlinked, linkedToRemoved]) {
      for (const response of [
        await post(adminA, body({ hospitalDepartmentId: id })),
        await patch(adminA, room.id, { hospitalDepartmentId: id }),
      ]) {
        expect(response.status, JSON.stringify(response.body)).toBe(422);
        expect(errorBody(response).fieldErrors).toEqual({
          hospitalDepartmentId: ['The department is not linked to a catalogue department'],
        });
      }
    }
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
  });

  it('accepts both ids when they agree and answers 422 on departmentId when they do not', async () => {
    const room = await create({ hospitalDepartmentId: linked1, departmentId: catalogue1 });
    for (const response of [
      await post(adminA, body({ hospitalDepartmentId: linked1, departmentId: catalogue2 })),
      await patch(adminA, room.id, { hospitalDepartmentId: linked1, departmentId: catalogue2 }),
    ]) {
      expect(response.status, JSON.stringify(response.body)).toBe(422);
      expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual(['departmentId']);
    }
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
  });

  it('answers a duplicate name 409 on create and on rename', async () => {
    const first = await create({ hospitalDepartmentId: linked1 });
    const second = await create({ hospitalDepartmentId: linked1 });
    const duplicate = await post(adminA, { ...body({ hospitalDepartmentId: linked2 }), name: first.name });
    const renamed = await patch(adminA, second.id, { name: first.name, hospitalDepartmentId: linked2 });
    for (const response of [duplicate, renamed]) {
      expect(response.status, JSON.stringify(response.body)).toBe(409);
      expect(errorBody(response).code).toBe('conflict');
    }
    expect(await pairOf(second.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
  });

  it('refuses a Platform Admin, an unscoped administrator and a doctor with 403', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    const none = (await seedAdminToken(harness, 'rhd287-none', 'none')).token;
    const doctor = await seedDoctorToken(harness, 'rhd287-doctor');
    for (const token of [platform, none, doctor]) {
      expect((await post(token, body({ hospitalDepartmentId: linked1 }))).status).toBe(403);
      expect((await patch(token, room.id, { hospitalDepartmentId: linked2 })).status).toBe(403);
    }
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
  });
});

describe('#287 — requests that send only departmentId', () => {
  it('still create a room, with no hospital department', async () => {
    const room = await create({ departmentId: catalogue1 });
    expect(room).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: null });
    expect(await pairOf(room.id)).toEqual({
      hospitalId: hospitalA,
      departmentId: catalogue1,
      hospitalDepartmentId: null,
    });
  });

  it('still answer 422 on departmentId for an unknown department or none at all', async () => {
    for (const fields of [{ departmentId: MISSING }, {}]) {
      const response = await post(adminA, body(fields));
      expect(response.status, JSON.stringify(response.body)).toBe(422);
      expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual(['departmentId']);
    }
  });

  it('keep the hospital department when the catalogue department is unchanged, and clear it when it changes', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    await patch(adminA, room.id, { departmentId: catalogue1, capacity: 3 }).expect(200);
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });

    const changed = await patch(adminA, room.id, { departmentId: catalogue2 }).expect(200);
    expect(dataOf<RoomView>(changed)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: null });
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: null });
  });
});
