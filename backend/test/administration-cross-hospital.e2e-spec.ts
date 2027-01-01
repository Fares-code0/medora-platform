/**
 * #56 items 1 and 2, and D-02 — cross-hospital isolation of the administration
 * surface.
 *
 * Gap analysis against `administration-center.e2e-spec.ts`: that suite proves
 * a doctor is refused every group, a Platform Admin is refused the queue and
 * waiting room, and one Hospital Admin operates its own hospital's queue and
 * waiting room. It never has two hospitals, and never has a Hospital Admin
 * call a platform-tier route. This suite covers exactly those two gaps.
 *
 * Conventions asserted (existing behaviour, `AuthorizationGuard` +
 * `OperationsService`):
 *  - `/queue` and `/waiting-room` take NO hospital input: the hospital is the
 *    caller's own assignment (`hospitalOf`), so a `hospitalId` query or header
 *    naming another hospital is ignored, never honoured;
 *  - an entry of another hospital is invisible to every mutation: 404, not 403
 *    (ADR-022 uniformity), and the row is left untouched;
 *  - administrative routes without `@HospitalScope()` are platform-tier: a
 *    Hospital Admin gets 403 `forbidden` before any body is read;
 *  - rooms and resources are hospital-owned (D-02, ADR-061 §10 item 40): a
 *    Hospital Admin manages its own hospital's only, a Platform Admin reads
 *    them (audited) but every write is refused with 403.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { TransactionalAuditWriter } from '../src/shared/audit';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken, seedDoctorToken } from './support/hospital-admin-fixture';

const ADMIN = '/api/v1/administration';
const PREFIX = 'XH56 ';
const MISSING = '00000000-0000-4000-8000-000000000000';

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let adminB = '';
let platform = '';
let platformUserId = '';
let adminAUserId = '';
let catalogue = '';
const staffIds: string[] = [];
const queueIds: string[] = [];
const waitingIds: string[] = [];

async function seedQueue(hospitalId: string, label: string): Promise<string> {
  const row = await harness.prisma.db.queueEntry.create({
    data: {
      hospitalId,
      ticket: `X${randomUUID().slice(0, 8)}`,
      patientName: `${PREFIX}${label}`,
      reason: 'Cross-hospital probe',
      estimatedMinutes: 10,
    },
    select: { id: true },
  });
  queueIds.push(row.id);
  return row.id;
}

async function seedWaiting(hospitalId: string, label: string): Promise<string> {
  const row = await harness.prisma.db.waitingRoomEntry.create({
    data: { hospitalId, patientName: `${PREFIX}${label}`, area: 'Main', status: 'WAITING' },
    select: { id: true },
  });
  waitingIds.push(row.id);
  return row.id;
}

const idsOf = (response: request.Response): string[] =>
  dataOf<{ id: string }[]>(response).map((row) => row.id);

beforeAll(async () => {
  harness = await createAuthHarness('admin-cross-hospital');
  hospitalA = await fixtureHospital(harness.prisma, 'xh56a');
  hospitalB = await fixtureHospital(harness.prisma, 'xh56b');
  const seededA = await seedAdminToken(harness, 'xh56-admin-a', { hospitalId: hospitalA });
  adminA = seededA.token;
  adminAUserId = seededA.userId;
  adminB = (await seedAdminToken(harness, 'xh56-admin-b', { hospitalId: hospitalB })).token;
  const seededPlatform = await seedAdminToken(harness, 'xh56-platform', { platform: true });
  platform = seededPlatform.token;
  platformUserId = seededPlatform.userId;
  // Its own catalogue department for the rooms below (hard-deleted in afterAll).
  catalogue = (
    await harness.prisma.db.department.create({
      data: { name: `${PREFIX}catalogue ${randomUUID().slice(0, 8)}` },
      select: { id: true },
    })
  ).id;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.db.queueEntry.deleteMany({ where: { id: { in: queueIds } } });
  await harness.prisma.db.waitingRoomEntry.deleteMany({ where: { id: { in: waitingIds } } });
  // This suite's rooms and resources only: its two hospitals' and its legacy rows.
  const mine = { OR: [{ hospitalId: { in: [hospitalA, hospitalB] } }, { name: { startsWith: PREFIX } }] };
  await harness.prisma.room.deleteMany({ where: mine });
  await harness.prisma.resource.deleteMany({ where: mine });
  await harness.prisma.hospitalStaffAffiliation.deleteMany({ where: { staffId: { in: staffIds } } });
  await harness.prisma.staffMember.deleteMany({ where: { id: { in: staffIds } } });
  await harness.prisma.department.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('#56 item 1 — queue and waiting room are confined to the caller’s hospital', () => {
  it('lists each hospital’s own queue entries and none of the other’s', async () => {
    const inA = await seedQueue(hospitalA, 'queue-a');
    const inB = await seedQueue(hospitalB, 'queue-b');

    const seenByA = idsOf(await request(harness.server).get(`${ADMIN}/queue`).set(as(adminA)).expect(200));
    const seenByB = idsOf(await request(harness.server).get(`${ADMIN}/queue`).set(as(adminB)).expect(200));

    expect(seenByA).toContain(inA);
    expect(seenByA).not.toContain(inB);
    expect(seenByB).toContain(inB);
    expect(seenByB).not.toContain(inA);
  });

  it('lists each hospital’s own waiting-room entries and none of the other’s', async () => {
    const inA = await seedWaiting(hospitalA, 'waiting-a');
    const inB = await seedWaiting(hospitalB, 'waiting-b');

    const seenByA = idsOf(await request(harness.server).get(`${ADMIN}/waiting-room`).set(as(adminA)).expect(200));
    const seenByB = idsOf(await request(harness.server).get(`${ADMIN}/waiting-room`).set(as(adminB)).expect(200));

    expect(seenByA).toContain(inA);
    expect(seenByA).not.toContain(inB);
    expect(seenByB).toContain(inB);
    expect(seenByB).not.toContain(inA);
  });

  it('ignores a hospitalId naming another hospital (query and header): the route takes no hospital input', async () => {
    const inA = await seedQueue(hospitalA, 'spoof-queue-a');
    const waitingInA = await seedWaiting(hospitalA, 'spoof-waiting-a');

    for (const path of ['/queue', '/waiting-room']) {
      const response = await request(harness.server)
        .get(`${ADMIN}${path}?hospitalId=${hospitalA}`)
        .set(as(adminB))
        .set('X-Hospital-Id', hospitalA)
        .set('X-Hospital', hospitalA);
      // Not honoured and not an error: B still gets B's own view, never A's.
      expect(response.status, path).toBe(200);
      const ids = idsOf(response);
      expect(ids, path).not.toContain(inA);
      expect(ids, path).not.toContain(waitingInA);
    }
  });

  it('answers 404 to every queue mutation on another hospital’s entry, and leaves the row untouched', async () => {
    const entry = await seedQueue(hospitalA, 'mutate-queue-a');
    const post = (path: string, body: object = {}) =>
      request(harness.server).post(`${ADMIN}/queue/${entry}${path}`).set(as(adminB)).send(body);

    for (const response of [
      await post('/advance'),
      await post('/assign-room', { roomId: randomUUID() }),
      await post('/remove'),
    ]) {
      expect(response.status, JSON.stringify(response.body)).toBe(404);
    }

    const row = await harness.prisma.db.queueEntry.findUniqueOrThrow({ where: { id: entry } });
    expect(row.deletedAt).toBeNull();
    expect(row.roomId).toBeNull();
    // Positive control: the owning hospital's admin reaches it.
    expect((await request(harness.server).post(`${ADMIN}/queue/${entry}/remove`).set(as(adminA))).status).toBe(204);
  });

  it('answers 404 to every waiting-room mutation on another hospital’s entry, and leaves the row untouched', async () => {
    const entry = await seedWaiting(hospitalA, 'mutate-waiting-a');
    for (const action of ['call', 'seat']) {
      const response = await request(harness.server)
        .post(`${ADMIN}/waiting-room/${entry}/${action}`)
        .set(as(adminB))
        .send({});
      expect(response.status, `${action}: ${JSON.stringify(response.body)}`).toBe(404);
    }
    const row = await harness.prisma.db.waitingRoomEntry.findUniqueOrThrow({ where: { id: entry } });
    expect(row.status).toBe('WAITING');

    // Positive control: the owning hospital's admin moves it.
    const called = await request(harness.server).post(`${ADMIN}/waiting-room/${entry}/call`).set(as(adminA)).send({});
    expect(called.status, JSON.stringify(called.body)).toBe(200);
    expect(dataOf<{ status: string }>(called).status).toBe('called');
  });

  it('answers a never-issued entry id with the same 404 as another hospital’s (no existence oracle)', async () => {
    const entry = await seedWaiting(hospitalA, 'oracle-a');
    const foreign = await request(harness.server).post(`${ADMIN}/waiting-room/${entry}/call`).set(as(adminB)).send({});
    const unknown = await request(harness.server).post(`${ADMIN}/waiting-room/${MISSING}/call`).set(as(adminB)).send({});
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(errorBody(foreign)).toEqual(errorBody(unknown));
  });
});

describe('#56 D-02 — assign-room takes only a room of the caller’s own hospital', () => {
  const makeRoom = async (hospitalId: string | null, label: string): Promise<string> => {
    const row = await harness.prisma.room.create({
      data: {
        name: `${PREFIX}assign ${label} ${randomUUID().slice(0, 8)}`,
        kind: 'CONSULTATION',
        capacity: 1,
        departmentId: catalogue,
        ...(hospitalId === null ? {} : { hospitalId }),
      },
      select: { id: true },
    });
    return row.id;
  };
  const assign = (entry: string, roomId: string) =>
    request(harness.server).post(`${ADMIN}/queue/${entry}/assign-room`).set(as(adminA)).send({ roomId });

  it('refuses another hospital’s room and a legacy room exactly as an unknown room, and writes nothing', async () => {
    const entry = await seedQueue(hospitalA, 'assign-a');
    const foreignRoom = await makeRoom(hospitalB, 'b');
    const legacyRoom = await makeRoom(null, 'legacy');

    const unknown = await assign(entry, MISSING);
    const foreign = await assign(entry, foreignRoom);
    const legacy = await assign(entry, legacyRoom);

    expect(unknown.status, JSON.stringify(unknown.body)).toBe(422);
    expect(errorBody(unknown).fieldErrors).toHaveProperty('roomId');
    expect(foreign.status).toBe(422);
    expect(errorBody(foreign)).toEqual(errorBody(unknown));
    expect(legacy.status).toBe(422);
    expect(errorBody(legacy)).toEqual(errorBody(unknown));

    const row = await harness.prisma.db.queueEntry.findUniqueOrThrow({ where: { id: entry } });
    expect(row.roomId).toBeNull();
  });

  it('assigns a room of the caller’s own hospital', async () => {
    const entry = await seedQueue(hospitalA, 'assign-own');
    const ownRoom = await makeRoom(hospitalA, 'a');

    const response = await assign(entry, ownRoom);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const row = await harness.prisma.db.queueEntry.findUniqueOrThrow({ where: { id: entry } });
    expect(row.roomId).toBe(ownRoom);
  });

  it('still answers another hospital’s queue entry 404, whatever the room', async () => {
    const entry = await seedQueue(hospitalB, 'assign-b-entry');
    const ownRoom = await makeRoom(hospitalA, 'a2');
    const response = await assign(entry, ownRoom);
    expect(response.status).toBe(404);
    const row = await harness.prisma.db.queueEntry.findUniqueOrThrow({ where: { id: entry } });
    expect(row.roomId).toBeNull();
  });
});

describe('queue and waiting-room changes are recorded in the audit ledger', () => {
  const QUEUE_ACTIONS = ['advance', 'remove', 'assign-room'] as const;
  let ownRoom = '';
  let otherRoom = '';
  let doctor = '';

  beforeAll(async () => {
    const room = async (label: string) =>
      (
        await harness.prisma.room.create({
          data: {
            name: `${PREFIX}audit ${label} ${randomUUID().slice(0, 8)}`,
            kind: 'CONSULTATION',
            capacity: 1,
            departmentId: catalogue,
            hospitalId: hospitalA,
          },
          select: { id: true },
        })
      ).id;
    ownRoom = await room('one');
    otherRoom = await room('two');
    doctor = await seedDoctorToken(harness, 'xh56-audit-doctor');
  }, 60_000);

  const move = (token: string, surface: 'queue' | 'waiting-room', entry: string, action: string, roomId = ownRoom) =>
    request(harness.server)
      .post(`${ADMIN}/${surface}/${entry}/${action}`)
      .set(as(token))
      .send(action === 'assign-room' ? { roomId } : {});

  /** Every ledger row about one entry, whatever its action: an entry id is unique to its test. */
  const recorded = (entry: string) =>
    harness.prisma.auditEvent.findMany({
      where: { target: { endsWith: `:${entry}` } },
      orderBy: { occurredAt: 'asc' },
      select: {
        eventType: true,
        target: true,
        actorId: true,
        actorRole: true,
        sessionId: true,
        hospitalId: true,
        category: true,
        payload: true,
      },
    });

  const byAdminA = (eventType: string, target: string, payload: object) => ({
    eventType,
    target,
    actorId: adminAUserId,
    actorRole: 'admin',
    sessionId: expect.any(String) as string,
    hospitalId: hospitalA,
    category: 'ADMIN_ACTIVITY',
    // Exact: no patient name, MRN, ticket or visit reason can be here.
    payload,
  });

  /** Fires both requests while the row is locked, so both have read it before either writes. */
  async function race(
    table: 'queue_entries' | 'waiting_room_entries',
    entry: string,
    send: () => request.Test,
  ): Promise<number[]> {
    let pending: Promise<request.Response[]> | undefined;
    await harness.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(`SELECT id FROM ${table} WHERE id = $1::uuid FOR UPDATE`, entry);
      pending = Promise.all([send(), send()]);
      await new Promise((resolve) => setTimeout(resolve, 700));
    });
    return (await pending!).map((response) => response.status).sort();
  }

  it.each([
    ['advance', 'hospital.queue_entry_advanced'],
    ['remove', 'hospital.queue_entry_removed'],
  ])('records one row for queue %s', async (action, eventType) => {
    const entry = await seedQueue(hospitalA, `audit-${action}`);
    expect((await move(adminA, 'queue', entry, action)).status).toBe(204);
    expect(await recorded(entry)).toEqual([byAdminA(eventType, `queue_entry:${entry}`, {})]);
  });

  it('records one row per room change, with the previous and the new room, and none for the same room again', async () => {
    const entry = await seedQueue(hospitalA, 'audit-assign');
    for (const roomId of [ownRoom, ownRoom, otherRoom]) {
      expect((await move(adminA, 'queue', entry, 'assign-room', roomId)).status).toBe(200);
    }
    const assigned = (previous: string | null, next: string) =>
      byAdminA('hospital.queue_entry_room_assigned', `queue_entry:${entry}`, { previous, next });
    expect(await recorded(entry)).toEqual([assigned(null, ownRoom), assigned(ownRoom, otherRoom)]);
  });

  it('records one row for call and one for seat, with the previous and the new status', async () => {
    const entry = await seedWaiting(hospitalA, 'audit-waiting');
    const target = `waiting_room_entry:${entry}`;
    const called = byAdminA('hospital.waiting_room_entry_called', target, { previous: 'waiting', next: 'called' });

    expect((await move(adminA, 'waiting-room', entry, 'call')).status).toBe(200);
    expect(await recorded(entry)).toEqual([called]);

    expect((await move(adminA, 'waiting-room', entry, 'seat')).status).toBe(200);
    expect(await recorded(entry)).toEqual([
      called,
      byAdminA('hospital.waiting_room_entry_seated', target, { previous: 'called', next: 'in-room' }),
    ]);
  });

  it('records nothing for a caller without the role or scope, or for another hospital’s entry', async () => {
    const queued = await seedQueue(hospitalA, 'audit-refused-queue');
    const waiting = await seedWaiting(hospitalA, 'audit-refused-waiting');

    for (const [token, status] of [[doctor, 403], [platform, 403], [adminB, 404]] as const) {
      for (const action of QUEUE_ACTIONS) {
        expect((await move(token, 'queue', queued, action)).status, action).toBe(status);
      }
      for (const action of ['call', 'seat']) {
        expect((await move(token, 'waiting-room', waiting, action)).status, action).toBe(status);
      }
    }

    expect(await recorded(queued)).toEqual([]);
    expect(await recorded(waiting)).toEqual([]);
  });

  it('records nothing for a stale status, a removed entry or a refused room', async () => {
    const waiting = await seedWaiting(hospitalA, 'audit-stale');
    expect((await move(adminA, 'waiting-room', waiting, 'seat')).status).toBe(409);
    expect(await recorded(waiting)).toEqual([]);
    expect((await move(adminA, 'waiting-room', waiting, 'call')).status).toBe(200);
    expect((await move(adminA, 'waiting-room', waiting, 'call')).status).toBe(409);
    expect(await recorded(waiting)).toHaveLength(1);

    const queued = await seedQueue(hospitalA, 'audit-removed');
    expect((await move(adminA, 'queue', queued, 'assign-room', MISSING)).status).toBe(422);
    expect(await recorded(queued)).toEqual([]);
    expect((await move(adminA, 'queue', queued, 'remove')).status).toBe(204);
    for (const action of QUEUE_ACTIONS) {
      expect((await move(adminA, 'queue', queued, action)).status, action).toBe(404);
    }
    expect(await recorded(queued)).toHaveLength(1);
  });

  it('takes the actor and the hospital from the session: ones sent in the body change nothing', async () => {
    const platformActor = { userId: platformUserId, role: 'patient' };
    const forged = { actorId: platformUserId, userId: platformUserId, actor: platformActor, hospitalId: hospitalB };
    const queued = await seedQueue(hospitalA, 'audit-forged-queue');
    const removed = await seedQueue(hospitalA, 'audit-forged-remove');
    const waiting = await seedWaiting(hospitalA, 'audit-forged-waiting');
    const send = async (path: string, body: object = {}) =>
      (await request(harness.server).post(`${ADMIN}${path}`).set(as(adminA)).send({ ...forged, ...body })).status;

    expect(await send(`/queue/${queued}/assign-room`, { roomId: ownRoom })).toBe(200);
    expect(await send(`/queue/${queued}/advance`)).toBe(204);
    expect(await send(`/queue/${removed}/remove`)).toBe(204);
    expect(await send(`/waiting-room/${waiting}/call`)).toBe(200);
    expect(await send(`/waiting-room/${waiting}/seat`)).toBe(200);

    const rows = [...(await recorded(queued)), ...(await recorded(removed)), ...(await recorded(waiting))];
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row).toMatchObject({ actorId: adminAUserId, actorRole: 'admin', hospitalId: hospitalA });
      expect(JSON.stringify(row)).not.toContain(platformUserId);
    }
  });

  // One commit for both: a refused insert undoes the change, and a failure
  // after the insert undoes the row.
  it.each(['the audit insert is refused', 'the transaction fails after the audit insert'])(
    'changes nothing and records nothing when %s',
    async (failure) => {
      const queued = await seedQueue(hospitalA, 'audit-atomic-queue');
      const waiting = await seedWaiting(hospitalA, 'audit-atomic-waiting');
      const seated = await seedWaiting(hospitalA, 'audit-atomic-seat');
      await harness.prisma.waitingRoomEntry.update({ where: { id: seated }, data: { status: 'CALLED' } });

      const writer = harness.app.get(TransactionalAuditWriter);
      const original = writer.recordWithin.bind(writer);
      const spy = vi.spyOn(writer, 'recordWithin').mockImplementation(async (tx, event) => {
        if (failure === 'the audit insert is refused') {
          // Not a UUID: PostgreSQL itself refuses the row.
          return original(tx, { ...event, actor: { ...event.actor, userId: 'not-a-uuid' } });
        }
        await original(tx, event);
        throw new Error('failed after the audit insert');
      });
      try {
        const expected = failure === 'the audit insert is refused' ? 503 : 500;
        for (const action of QUEUE_ACTIONS) {
          expect((await move(adminA, 'queue', queued, action)).status, action).toBe(expected);
        }
        expect((await move(adminA, 'waiting-room', waiting, 'call')).status).toBe(expected);
        expect((await move(adminA, 'waiting-room', seated, 'seat')).status).toBe(expected);
        expect(spy).toHaveBeenCalledTimes(5);
      } finally {
        spy.mockRestore();
      }

      const row = await harness.prisma.queueEntry.findUniqueOrThrow({ where: { id: queued } });
      expect(row).toMatchObject({ deletedAt: null, roomId: null });
      const statusOf = async (id: string) =>
        (await harness.prisma.waitingRoomEntry.findUniqueOrThrow({ where: { id } })).status;
      expect(await statusOf(waiting)).toBe('WAITING');
      expect(await statusOf(seated)).toBe('CALLED');
      for (const entry of [queued, waiting, seated]) expect(await recorded(entry)).toEqual([]);
    },
  );

  it.each(QUEUE_ACTIONS)('records one row for two concurrent identical queue %s requests', async (action) => {
    const entry = await seedQueue(hospitalA, `audit-race-${action}`);
    const statuses = await race('queue_entries', entry, () => move(adminA, 'queue', entry, action));
    // The second request to take the entry out finds it gone; the same room twice is no change.
    expect(statuses).toEqual(action === 'assign-room' ? [200, 200] : [204, 404]);
    expect(await recorded(entry)).toHaveLength(1);
  });

  it.each([
    ['call', 'WAITING'],
    ['seat', 'CALLED'],
  ] as const)('records one row for two concurrent identical %s requests', async (action, from) => {
    const entry = await seedWaiting(hospitalA, `audit-race-${action}`);
    await harness.prisma.waitingRoomEntry.update({ where: { id: entry }, data: { status: from } });
    const statuses = await race('waiting_room_entries', entry, () => move(adminA, 'waiting-room', entry, action));
    expect(statuses).toEqual([200, 409]);
    expect(await recorded(entry)).toHaveLength(1);
  });
});

describe('#56 item 2 — a Hospital Admin is refused the platform-tier /administration CRUD', () => {
  // Rooms and resources left this list with D-02 (ADR-061 §10 item 40): they
  // are hospital-owned now and covered below. Shifts and the working week
  // left it with #261 (administration-shifts-working-days-hospital.e2e-spec);
  // announcements and policies left it with #261, D-261-01/02
  // (administration-announcements-hospital and administration-policies-hospital
  // e2e specs); holidays left it with the owner decisions of 2026-12-20
  // (administration-holidays-hospital.e2e-spec). The groups still here have no
  // hospital_id column yet, so they stay platform-tier (fail-closed) until the
  // Database team gives them one.
  const creates: readonly [string, object][] = [
    ['/staff', {}],
    ['/departments', { name: `${PREFIX}denied` }],
    ['/document-templates', {}],
  ];

  it.each(creates)('refuses a Hospital Admin POST %s with 403 forbidden', async (path, body) => {
    const response = await request(harness.server).post(`${ADMIN}${path}`).set(as(adminA)).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(403);
    expect(errorBody(response).code).toBe('forbidden');
  });

  it.each(['/overview', '/staff', '/departments'])(
    'refuses a Hospital Admin GET %s with 403 (platform-tier list)',
    async (path) => {
      expect((await request(harness.server).get(`${ADMIN}${path}`).set(as(adminA))).status).toBe(403);
    },
  );

  it('refuses a Hospital Admin the platform-tier update and delete routes', async () => {
    expect((await request(harness.server).patch(`${ADMIN}/departments/${MISSING}`).set(as(adminA)).send({})).status).toBe(403);
    expect((await request(harness.server).delete(`${ADMIN}/departments/${MISSING}`).set(as(adminA))).status).toBe(403);
  });

  it('lets a Hospital Admin find a catalogue id for its own department, by name only (#287)', async () => {
    const listed = await request(harness.server).get('/api/v1/patient/departments').set(as(adminA)).expect(200);
    const entry = dataOf<{ id: string; name: string }[]>(listed).find((row) => row.id === catalogue);
    expect(Object.keys(entry ?? {}).sort()).toEqual(['id', 'name']);

    const created = await request(harness.server)
      .post(`/api/v1/hospitals/${hospitalA}/departments`)
      .set(as(adminA))
      .send({ name: `${PREFIX}linked`, catalogueDepartmentId: entry?.id });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const { id, catalogueDepartmentId } = dataOf<{ id: string; catalogueDepartmentId: string }>(created);
    await harness.prisma.hospitalDepartment.delete({ where: { id } });
    expect(catalogueDepartmentId).toBe(catalogue);
  });

  it('creates nothing for the refused Hospital Admin, while a Platform Admin succeeds (positive control)', async () => {
    const denied = await harness.prisma.department.count({ where: { name: `${PREFIX}denied` } });
    expect(denied).toBe(0);

    const name = `${PREFIX}platform ${randomUUID().slice(0, 8)}`;
    const created = await request(harness.server).post(`${ADMIN}/departments`).set(as(platform)).send({ name });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = dataOf<{ id: string }>(created).id;
    expect((await request(harness.server).get(`${ADMIN}/departments`).set(as(platform))).status).toBe(200);
    expect((await request(harness.server).delete(`${ADMIN}/departments/${id}`).set(as(platform))).status).toBe(204);
  });
});

/*
 * D-02 (ADR-061 §10 item 40) — rooms and resources belong to exactly one
 * hospital. A Hospital Admin manages its own hospital's only, the hospital
 * taken from its server-side assignment; a Platform Admin may read across
 * hospitals (audited) but never writes; a foreign or legacy (NULL hospital)
 * row is answered exactly as an unknown id.
 */
describe('#56 D-02 — rooms and resources are hospital-owned', () => {
  const unique = () => randomUUID().slice(0, 8);
  const roomBody = () => ({ name: `${PREFIX}room ${unique()}`, kind: 'consultation', capacity: 2, departmentId: catalogue });
  const resourceBody = () => ({
    name: `${PREFIX}resource ${unique()}`,
    category: 'Consumables',
    location: 'Store',
    quantity: 10,
    reorderLevel: 2,
  });
  const kinds = [
    { path: '/rooms', body: roomBody, patch: { capacity: 4 }, model: 'room' },
    { path: '/resources', body: resourceBody, patch: { quantity: 1 }, model: 'resource' },
  ] as const;

  const create = async (token: string, path: string, body: object): Promise<string> => {
    const response = await request(harness.server).post(`${ADMIN}${path}`).set(as(token)).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return dataOf<{ id: string }>(response).id;
  };
  const list = async (token: string, path: string, query = ''): Promise<string[]> =>
    idsOf(await request(harness.server).get(`${ADMIN}${path}${query}`).set(as(token)).expect(200));
  const stored = (model: 'room' | 'resource', id: string) =>
    model === 'room'
      ? harness.prisma.room.findUniqueOrThrow({ where: { id } })
      : harness.prisma.resource.findUniqueOrThrow({ where: { id } });

  it.each(kinds)('lets a Hospital Admin create, list, update and delete its own hospital’s $path', async (kind) => {
    const id = await create(adminA, kind.path, kind.body());
    expect((await stored(kind.model, id)).hospitalId).toBe(hospitalA);
    expect(await list(adminA, kind.path)).toContain(id);

    const patched = await request(harness.server).patch(`${ADMIN}${kind.path}/${id}`).set(as(adminA)).send(kind.patch);
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect(dataOf<Record<string, unknown>>(patched)).toMatchObject(kind.patch);

    expect((await request(harness.server).delete(`${ADMIN}${kind.path}/${id}`).set(as(adminA))).status).toBe(204);
    expect(await list(adminA, kind.path)).not.toContain(id);
  });

  it.each(kinds)('hides another hospital’s $path: excluded from the list, 404 identical to an unknown id, row untouched', async (kind) => {
    const id = await create(adminA, kind.path, kind.body());
    const before = await stored(kind.model, id);

    expect(await list(adminB, kind.path)).not.toContain(id);

    const foreignPatch = await request(harness.server).patch(`${ADMIN}${kind.path}/${id}`).set(as(adminB)).send(kind.patch);
    const unknownPatch = await request(harness.server).patch(`${ADMIN}${kind.path}/${MISSING}`).set(as(adminB)).send(kind.patch);
    expect(foreignPatch.status).toBe(404);
    expect(errorBody(foreignPatch)).toEqual(errorBody(unknownPatch));

    const foreignDelete = await request(harness.server).delete(`${ADMIN}${kind.path}/${id}`).set(as(adminB));
    const unknownDelete = await request(harness.server).delete(`${ADMIN}${kind.path}/${MISSING}`).set(as(adminB));
    expect(foreignDelete.status).toBe(404);
    expect(errorBody(foreignDelete)).toEqual(errorBody(unknownDelete));

    const after = await stored(kind.model, id);
    expect(after.deletedAt).toBeNull();
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.hospitalId).toBe(hospitalA);
  });

  it.each(kinds)('never lets a client-supplied hospital move a $path create, or widen a list', async (kind) => {
    const spoofed = { ...kind.body(), hospitalId: hospitalA, hospital_id: hospitalA, hospital: hospitalA };
    const response = await request(harness.server)
      .post(`${ADMIN}${kind.path}?hospitalId=${hospitalA}`)
      .set(as(adminB))
      .set('X-Hospital-Id', hospitalA)
      .send(spoofed);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const id = dataOf<{ id: string }>(response).id;
    expect((await stored(kind.model, id)).hospitalId).toBe(hospitalB);

    const inA = await create(adminA, kind.path, kind.body());
    // A filter naming another hospital only narrows: it selects nothing.
    expect(await list(adminB, kind.path, `?hospitalId=${hospitalA}`)).toEqual([]);
    const own = await list(adminB, kind.path, `?hospitalId=${hospitalB}`);
    expect(own).toContain(id);
    expect(own).not.toContain(inA);
  });

  it.each(kinds)('keeps a legacy $path with no hospital invisible to every Hospital Admin, readable by a Platform Admin', async (kind) => {
    const legacy =
      kind.model === 'room'
        ? await harness.prisma.room.create({
            data: { name: `${PREFIX}legacy ${unique()}`, kind: 'CONSULTATION', capacity: 1, departmentId: catalogue },
            select: { id: true },
          })
        : await harness.prisma.resource.create({
            data: { name: `${PREFIX}legacy ${unique()}`, category: 'Consumables', location: 'Store', quantity: 1, reorderLevel: 0 },
            select: { id: true },
          });

    for (const token of [adminA, adminB]) {
      expect(await list(token, kind.path)).not.toContain(legacy.id);
      const patched = await request(harness.server).patch(`${ADMIN}${kind.path}/${legacy.id}`).set(as(token)).send(kind.patch);
      const unknown = await request(harness.server).patch(`${ADMIN}${kind.path}/${MISSING}`).set(as(token)).send(kind.patch);
      expect(patched.status).toBe(404);
      expect(errorBody(patched)).toEqual(errorBody(unknown));
      expect((await request(harness.server).delete(`${ADMIN}${kind.path}/${legacy.id}`).set(as(token))).status).toBe(404);
    }
    expect((await stored(kind.model, legacy.id)).deletedAt).toBeNull();
    expect(await list(platform, kind.path)).toContain(legacy.id);
  });

  it.each(kinds)('lets a Platform Admin read every hospital’s $path, narrowed by ?hospitalId=, and audits the read', async (kind) => {
    const inA = await create(adminA, kind.path, kind.body());
    const inB = await create(adminB, kind.path, kind.body());
    const since = new Date();

    const all = await list(platform, kind.path);
    expect(all).toEqual(expect.arrayContaining([inA, inB]));
    const onlyA = await list(platform, kind.path, `?hospitalId=${hospitalA}`);
    expect(onlyA).toContain(inA);
    expect(onlyA).not.toContain(inB);
    expect((await request(harness.server).get(`${ADMIN}${kind.path}?hospitalId=nope`).set(as(platform))).status).toBe(422);

    const events = await harness.prisma.auditEvent.findMany({
      where: { actorId: platformUserId, eventType: 'hospital.operations_view', occurredAt: { gte: new Date(since.getTime() - 5_000) } },
      select: { hospitalId: true, target: true, payload: true },
    });
    const entity = kind.model;
    expect(events.filter((event) => event.hospitalId === null)).not.toHaveLength(0);
    expect(events.filter((event) => event.hospitalId === hospitalA)).not.toHaveLength(0);
    // Metadata only: never a row's name or any value the list returned.
    for (const event of events) {
      expect(JSON.stringify(event)).not.toContain(PREFIX.trim());
    }
    expect(JSON.stringify(events)).toContain(entity);
  });

  it.each(kinds)('refuses every Platform Admin write on $path with 403 forbidden, and changes nothing', async (kind) => {
    const inA = await create(adminA, kind.path, kind.body());
    const before = await stored(kind.model, inA);
    const body = kind.body();

    const created = await request(harness.server)
      .post(`${ADMIN}${kind.path}`)
      .set(as(platform))
      .send({ ...body, hospitalId: hospitalA });
    const patched = await request(harness.server).patch(`${ADMIN}${kind.path}/${inA}`).set(as(platform)).send(kind.patch);
    const deleted = await request(harness.server).delete(`${ADMIN}${kind.path}/${inA}`).set(as(platform));
    for (const response of [created, patched, deleted]) {
      expect(response.status, JSON.stringify(response.body)).toBe(403);
      expect(errorBody(response).code).toBe('forbidden');
    }

    const count =
      kind.model === 'room'
        ? await harness.prisma.room.count({ where: { name: body.name } })
        : await harness.prisma.resource.count({ where: { name: body.name } });
    expect(count).toBe(0);
    const after = await stored(kind.model, inA);
    expect(after.deletedAt).toBeNull();
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  it('answers a duplicate room name within one hospital 409 (create and rename), and frees it at another', async () => {
    const body = roomBody();
    await create(adminA, '/rooms', body);
    // The same name at the other hospital is free.
    await create(adminB, '/rooms', body);

    const duplicate = await request(harness.server).post(`${ADMIN}/rooms`).set(as(adminA)).send(body);
    expect(duplicate.status, JSON.stringify(duplicate.body)).toBe(409);
    expect(errorBody(duplicate).code).toBe('conflict');

    const other = await create(adminA, '/rooms', roomBody());
    const renamed = await request(harness.server).patch(`${ADMIN}/rooms/${other}`).set(as(adminA)).send({ name: body.name });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(409);
    expect(errorBody(renamed).code).toBe('conflict');
    expect((await stored('room', other)).name).not.toBe(body.name);

    expect(await harness.prisma.room.count({ where: { name: body.name, hospitalId: hospitalA } })).toBe(1);
    expect(await harness.prisma.room.count({ where: { name: body.name, hospitalId: hospitalB } })).toBe(1);
  });

  it('does not let a staff affiliation at another hospital carry an admin assignment there', async () => {
    // Admin A also has a staff-member identity affiliated with hospital B
    // (OD-07 refinement: employment is per hospital, permissions do not
    // transfer). Its administrative scope is still the admin assignment at A.
    const staff = await harness.prisma.staffMember.create({
      data: {
        userId: adminAUserId,
        name: `${PREFIX}dual`,
        role: 'NURSE',
        title: 'Nurse',
        departmentId: catalogue,
        phone: '+20 100 000 0000',
        email: `xh56.dual.${unique()}@medora.test`,
        workingHours: '08:00-16:00',
      },
      select: { id: true },
    });
    staffIds.push(staff.id);
    await harness.prisma.hospitalStaffAffiliation.create({ data: { staffId: staff.id, hospitalId: hospitalB } });

    const inB = await create(adminB, '/rooms', roomBody());
    expect(await list(adminA, '/rooms')).not.toContain(inB);
    expect(await list(adminA, '/rooms', `?hospitalId=${hospitalB}`)).toEqual([]);
    expect((await request(harness.server).patch(`${ADMIN}/rooms/${inB}`).set(as(adminA)).send({ capacity: 9 })).status).toBe(404);
    expect((await request(harness.server).get(`/api/v1/hospitals/${hospitalB}/clinics`).set(as(adminA))).status).toBe(403);

    // ...and its own hospital still works.
    const own = await create(adminA, '/rooms', roomBody());
    expect((await stored('room', own)).hospitalId).toBe(hospitalA);
  });
});

describe('#56 D-02 — every Platform Admin cross-hospital read is audited', () => {
  const API = '/api/v1';

  async function operationsViews(actorId: string, since: Date) {
    return harness.prisma.auditEvent.findMany({
      where: { actorId, eventType: 'hospital.operations_view', occurredAt: { gte: new Date(since.getTime() - 5_000) } },
      select: { hospitalId: true, target: true, payload: true },
    });
  }

  it('audits a Platform Admin reading a hospital’s staffing rosters, and not its own Hospital Admin', async () => {
    const since = new Date();
    for (const path of ['doctor-employments', 'staff-affiliations', 'admins']) {
      const read = await request(harness.server).get(`${API}/hospitals/${hospitalA}/${path}`).set(as(platform));
      expect(read.status, path).toBe(200);
    }
    // Only the staffing events: the look-back window also holds this platform
    // user's earlier reads in this file (e.g. unfiltered room lists).
    const entities = ['doctor_employment', 'hospital_staff_affiliation', 'hospital_admin_assignment'];
    const staffing = (await operationsViews(platformUserId, since)).filter((event) =>
      entities.some((entity) => JSON.stringify(event).includes(entity)),
    );
    for (const entity of entities) {
      expect(JSON.stringify(staffing), entity).toContain(entity);
    }
    expect(staffing.every((event) => event.hospitalId === hospitalA)).toBe(true);

    const ownSince = new Date();
    for (const path of ['doctor-employments', 'staff-affiliations']) {
      expect((await request(harness.server).get(`${API}/hospitals/${hospitalA}/${path}`).set(as(adminA))).status).toBe(200);
    }
    expect(await operationsViews(adminAUserId, ownSince)).toHaveLength(0);
  });

  it('audits a Platform Admin’s administration search across hospitals without recording the term', async () => {
    const since = new Date();
    const term = 'xh56-search-term';
    const response = await request(harness.server).get(`${API}/search?q=${term}&scope=admin`).set(as(platform));
    expect(response.status).toBe(200);
    const events = await operationsViews(platformUserId, since);
    const search = events.filter((event) => JSON.stringify(event).includes('admin_search'));
    expect(search).toHaveLength(1);
    expect(search[0]?.hospitalId).toBeNull();
    expect(JSON.stringify(search)).not.toContain(term);

    const ownSince = new Date();
    expect((await request(harness.server).get(`${API}/search?q=${term}&scope=admin`).set(as(adminA))).status).toBe(200);
    expect(await operationsViews(adminAUserId, ownSince)).toHaveLength(0);
  });
});

/**
 * Characterization of the D-02 access pattern for rooms and resources (#283),
 * recorded before the pattern is consolidated into one helper: every
 * permission combination, with the audit row asserted in full.
 */
describe('#283 D-02 characterization — rooms and resources access matrix', () => {
  const unique = () => randomUUID().slice(0, 8);
  const kinds = [
    { path: '/rooms', entity: 'room', body: () => ({ name: `${PREFIX}room ${unique()}`, kind: 'consultation', capacity: 2, departmentId: catalogue }) },
    {
      path: '/resources',
      entity: 'resource',
      body: () => ({ name: `${PREFIX}resource ${unique()}`, category: 'Consumables', location: 'Store', quantity: 10, reorderLevel: 2 }),
    },
  ] as const;

  const viewIds = async (actorId: string, target: string): Promise<Set<string>> =>
    new Set(
      (
        await harness.prisma.auditEvent.findMany({
          where: { actorId, eventType: 'hospital.operations_view', target },
          select: { id: true },
        })
      ).map((row) => row.id),
    );
  /** The `operations_view` rows for `target` that `act` wrote, nothing else. */
  const newViews = async (actorId: string, target: string, act: () => Promise<void>) => {
    const before = await viewIds(actorId, target);
    await act();
    const rows = await harness.prisma.auditEvent.findMany({
      where: { actorId, eventType: 'hospital.operations_view', target },
      select: { id: true, actorRole: true, hospitalId: true, target: true, payload: true },
    });
    return rows.filter((row) => !before.has(row.id)).map(({ id: _id, ...row }) => row);
  };
  const get = (token: string, path: string, query = '') => request(harness.server).get(`${ADMIN}${path}${query}`).set(as(token));

  it.each(kinds)('audits a Platform Admin $path read of one known hospital: hospitalId, target, resource and one_hospital', async (kind) => {
    const rows = await newViews(platformUserId, `${kind.entity}:${hospitalB}`, async () => {
      expect((await get(platform, kind.path, `?hospitalId=${hospitalB}`)).status).toBe(200);
    });
    expect(rows).toEqual([
      { actorRole: 'admin', hospitalId: hospitalB, target: `${kind.entity}:${hospitalB}`, payload: { resource: kind.entity, scope: 'one_hospital' } },
    ]);
  });

  it.each(kinds)('audits a Platform Admin $path read without hospitalId as all_hospitals, with no hospital on the row', async (kind) => {
    const rows = await newViews(platformUserId, `${kind.entity}:all`, async () => {
      expect((await get(platform, kind.path)).status).toBe(200);
    });
    expect(rows).toEqual([
      { actorRole: 'admin', hospitalId: null, target: `${kind.entity}:all`, payload: { resource: kind.entity, scope: 'all_hospitals' } },
    ]);
  });

  it.each(kinds)('answers a Platform Admin $path read of a nonexistent hospital 200 empty, audited FK-safe as unknown_hospital', async (kind) => {
    const rows = await newViews(platformUserId, `${kind.entity}:${MISSING}`, async () => {
      const response = await get(platform, kind.path, `?hospitalId=${MISSING}`);
      expect(response.status).toBe(200);
      expect(dataOf<unknown[]>(response)).toEqual([]);
    });
    expect(rows).toEqual([
      { actorRole: 'admin', hospitalId: null, target: `${kind.entity}:${MISSING}`, payload: { resource: kind.entity, scope: 'unknown_hospital' } },
    ]);
  });

  it.each(kinds)('does not audit a Hospital Admin $path read: own hospital, or a filter naming another hospital (empty, not 403)', async (kind) => {
    const since = new Date();
    const own = await get(adminA, kind.path);
    const narrowed = await get(adminA, kind.path, `?hospitalId=${hospitalA}`);
    const other = await get(adminA, kind.path, `?hospitalId=${hospitalB}`);
    expect([own.status, narrowed.status, other.status]).toEqual([200, 200, 200]);
    expect(dataOf<unknown[]>(other)).toEqual([]);
    const events = await harness.prisma.auditEvent.count({
      where: { actorId: adminAUserId, eventType: 'hospital.operations_view', occurredAt: { gte: new Date(since.getTime() - 5_000) } },
    });
    expect(events).toBe(0);
  });

  it.each(kinds)('refuses an administrator with no scope and a doctor on $path, read and write, with 403 forbidden and no audit row', async (kind) => {
    const none = await seedAdminToken(harness, `xh283-none-${kind.entity}`, 'none');
    const doctor = await seedDoctorToken(harness, `xh283-doctor-${kind.entity}`);
    const since = new Date();
    for (const token of [none.token, doctor]) {
      const read = await get(token, kind.path);
      const write = await request(harness.server).post(`${ADMIN}${kind.path}`).set(as(token)).send(kind.body());
      for (const response of [read, write]) {
        expect(response.status, JSON.stringify(response.body)).toBe(403);
        // An unscoped administrator is refused by the route's scope check; a
        // doctor without clinical standing by the standing gate before it.
        expect(errorBody(response).code).toBe(token === doctor ? 'clinical_standing_required' : 'forbidden');
      }
    }
    const events = await harness.prisma.auditEvent.count({
      where: { actorId: none.userId, eventType: 'hospital.operations_view', occurredAt: { gte: new Date(since.getTime() - 5_000) } },
    });
    expect(events).toBe(0);
  });
});
