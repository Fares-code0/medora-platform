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

describe('#287 — a room written while its department is being relinked', () => {
  const relinkable = async () =>
    (
      await harness.prisma.hospitalDepartment.create({
        data: { hospitalId: hospitalA, name: unique('department'), catalogueDepartmentId: catalogue1 },
        select: { id: true },
      })
    ).id;

  /** Resolves once another session waits for a lock this transaction holds. */
  async function untilBlocked(tx: Pick<typeof harness.prisma, '$queryRaw'>): Promise<void> {
    for (let round = 0; round < 200; round += 1) {
      // Activity is cached for the transaction; a connection opened since would not show.
      await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
      const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
      if ((row?.waiting ?? 0) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('the room write did not wait for the relink');
  }

  /** Resolves once `sessions` sessions wait for a lock, whoever holds it. */
  async function untilWaiting(tx: Pick<typeof harness.prisma, '$queryRaw'>, sessions: number): Promise<void> {
    let waiting = 0;
    for (let round = 0; round < 200; round += 1) {
      await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
      const [row] = await tx.$queryRaw<{ waiting: number }[]>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
         WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`;
      waiting = row?.waiting ?? 0;
      if (waiting >= sessions) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`${String(waiting)} of ${String(sessions)} sessions waited`);
  }

  /** Runs `write` while a relink of `department` to catalogue 2 is uncommitted. */
  async function duringRelink(department: string, write: () => request.Test) {
    let response: Promise<request.Response> | undefined;
    await harness.prisma.$transaction(
      async (tx) => {
        await tx.hospitalDepartment.update({
          where: { id: department },
          data: { catalogueDepartmentId: catalogue2 },
        });
        await tx.room.updateMany({
          where: { hospitalDepartmentId: department },
          data: { departmentId: catalogue2 },
        });
        response = Promise.resolve(write());
        await untilBlocked(tx);
      },
      { timeout: 15_000 },
    );
    return response!;
  }

  it('stores the new catalogue department on a room created or moved into it', async () => {
    const forCreate = await relinkable();
    const created = await duringRelink(forCreate, () => post(adminA, body({ hospitalDepartmentId: forCreate })));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(await pairOf(dataOf<RoomView>(created).id)).toMatchObject({
      departmentId: catalogue2,
      hospitalDepartmentId: forCreate,
    });

    const forMove = await relinkable();
    const room = await create({ hospitalDepartmentId: linked1 });
    const moved = await duringRelink(forMove, () => patch(adminA, room.id, { hospitalDepartmentId: forMove }));
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: forMove });
  });

  it('drops the hospital department when an older request names the catalogue department it just left', async () => {
    const department = await relinkable();
    const room = await create({ hospitalDepartmentId: department });
    const response = await duringRelink(department, () => patch(adminA, room.id, { departmentId: catalogue1 }));
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: null });
  });

  it('makes a relink wait for a room write that read the link first, then moves that room', async () => {
    const department = await relinkable();
    let relink: Promise<request.Response> | undefined;
    const roomId = await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM hospital_departments WHERE id = ${department}::uuid FOR SHARE`;
        relink = Promise.resolve(
          request(harness.server)
            .patch(`/api/v1/hospitals/${hospitalA}/departments/${department}`)
            .set(as(adminA))
            .send({ catalogueDepartmentId: catalogue2 }),
        );
        await untilBlocked(tx);
        const room = await tx.room.create({
          data: {
            hospitalId: hospitalA,
            name: unique('room'),
            kind: 'CONSULTATION',
            capacity: 2,
            departmentId: catalogue1,
            hospitalDepartmentId: department,
          },
          select: { id: true },
        });
        return room.id;
      },
      { timeout: 15_000 },
    );
    expect((await relink!).status).toBe(200);
    expect(await pairOf(roomId)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: department });
  });

  it('does not deadlock when a room takes the name of another room the relink has already moved', async () => {
    const department = await relinkable();
    for (let made = 0; made < 3; made += 1) await create({ hospitalDepartmentId: department });
    // In the order the relink reaches them: it moves `first`, waits at `middle`, then needs `last`.
    const [first, middle, last] = await harness.prisma.$queryRaw<{ id: string; name: string }[]>`
      SELECT id::text AS id, name FROM rooms WHERE hospital_department_id = ${department}::uuid ORDER BY ctid`;

    let relink: Promise<request.Response> | undefined;
    let rename: Promise<request.Response> | undefined;
    await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM rooms WHERE id = ${middle!.id}::uuid FOR UPDATE`;
        relink = Promise.resolve(
          request(harness.server)
            .patch(`/api/v1/hospitals/${hospitalA}/departments/${department}`)
            .set(as(adminA))
            .send({ catalogueDepartmentId: catalogue2 }),
        );
        await untilBlocked(tx);
        rename = Promise.resolve(patch(adminA, last!.id, { name: first!.name }));
        await untilWaiting(tx, 2);
      },
      { timeout: 15_000 },
    );

    const answers = await Promise.all([relink!, rename!]);
    expect(answers.map((answer) => answer.status)).toEqual([200, 409]);
    for (const room of [first!, middle!, last!]) {
      expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue2, hospitalDepartmentId: department });
    }
  }, 30_000);

  it('gives every room and department write one turn per hospital, and none to another hospital', async () => {
    const department = await relinkable();
    const room = await create({ hospitalDepartmentId: department });
    const doomed = await create({ hospitalDepartmentId: department });
    const adminB = (await seedAdminToken(harness, 'rhd287-admin-b', { hospitalId: hospitalB })).token;
    const relink = (fields: object) =>
      request(harness.server).patch(`/api/v1/hospitals/${hospitalA}/departments/${department}`).set(as(adminA)).send(fields);

    let waiting: Promise<request.Response>[] = [];
    await harness.prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT pg_advisory_xact_lock(hashtextextended('medora:hospital-rooms:' || ${hospitalA}::text, 0))::text AS locked`;
        waiting = [
          relink({ catalogueDepartmentId: catalogue2 }),
          relink({ name: unique('department') }),
          patch(adminA, room.id, { name: unique('room') }),
          patch(adminA, doomed.id, { name: room.name }),
          patch(adminA, room.id, { hospitalDepartmentId: linked1 }),
          post(adminA, body({ hospitalDepartmentId: department })),
        ].map((write) => Promise.resolve(write));
        await untilWaiting(tx, waiting.length);

        const elsewhere = await post(adminB, body({ hospitalDepartmentId: foreign }));
        expect(elsewhere.status, JSON.stringify(elsewhere.body)).toBe(201);
        await patch(adminB, dataOf<RoomView>(elsewhere).id, { name: unique('room') }).expect(200);
        // One row and no wait after it, so a removal cannot close a circle.
        await request(harness.server).delete(`${ROOMS}/${doomed.id}`).set(as(adminA)).expect(204);
      },
      { timeout: 15_000 },
    );
    expect((await Promise.all(waiting)).map((answer) => answer.status)).toEqual([200, 200, 200, 404, 200, 201]);
  }, 30_000);

  it('answers more simultaneous writes than the connection pool holds', async () => {
    const room = await create({ hospitalDepartmentId: linked1 });
    const answers = await Promise.all(
      Array.from({ length: 15 }, () => patch(adminA, room.id, { departmentId: catalogue1 })),
    );
    expect(answers.map((answer) => answer.status)).toEqual(Array.from({ length: 15 }, () => 200));
    expect(await pairOf(room.id)).toMatchObject({ departmentId: catalogue1, hospitalDepartmentId: linked1 });
  }, 30_000);

  it('keeps every pair matched, without a deadlock, when both sides write at once', async () => {
    const department = await relinkable();
    const rooms = [
      await create({ hospitalDepartmentId: department }),
      await create({ hospitalDepartmentId: department }),
      await create({ hospitalDepartmentId: linked1 }),
    ];
    for (let round = 0; round < 8; round += 1) {
      const answers = await Promise.all([
        request(harness.server)
          .patch(`/api/v1/hospitals/${hospitalA}/departments/${department}`)
          .set(as(adminA))
          .send({ catalogueDepartmentId: round % 2 === 0 ? catalogue2 : catalogue1 }),
        patch(adminA, rooms[0]!.id, { departmentId: catalogue1 }),
        patch(adminA, rooms[1]!.id, { hospitalDepartmentId: department }),
        patch(adminA, rooms[2]!.id, { hospitalDepartmentId: round % 2 === 0 ? department : linked1 }),
        post(adminA, body({ hospitalDepartmentId: department })),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200, 201]);
      await patch(adminA, rooms[0]!.id, { hospitalDepartmentId: department }).expect(200);
    }
    const mismatched = await harness.prisma.$queryRaw`
      SELECT r.id FROM rooms r JOIN hospital_departments d ON d.id = r.hospital_department_id
       WHERE d.id = ${department}::uuid AND r.department_id <> d.catalogue_department_id`;
    expect(mismatched).toEqual([]);
  }, 30_000);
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
