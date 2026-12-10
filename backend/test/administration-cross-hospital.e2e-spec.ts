/**
 * #56 items 1 and 2 — cross-hospital isolation of the administration surface.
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
 *    Hospital Admin gets 403 `forbidden` before any body is read.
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
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';

const ADMIN = '/api/v1/administration';
const PREFIX = 'XH56 ';
const MISSING = '00000000-0000-4000-8000-000000000000';

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let adminB = '';
let platform = '';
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
  adminA = (await seedAdminToken(harness, 'xh56-admin-a', { hospitalId: hospitalA })).token;
  adminB = (await seedAdminToken(harness, 'xh56-admin-b', { hospitalId: hospitalB })).token;
  platform = (await seedAdminToken(harness, 'xh56-platform', { platform: true })).token;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.db.queueEntry.deleteMany({ where: { id: { in: queueIds } } });
  await harness.prisma.db.waitingRoomEntry.deleteMany({ where: { id: { in: waitingIds } } });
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

describe('#56 item 2 — a Hospital Admin is refused the platform-tier /administration CRUD', () => {
  const creates: readonly [string, object][] = [
    ['/staff', {}],
    ['/departments', { name: `${PREFIX}denied` }],
    ['/rooms', {}],
    ['/resources', {}],
    ['/holidays', {}],
    ['/shifts', {}],
    ['/announcements', {}],
    ['/policies', {}],
    ['/document-templates', {}],
  ];

  it.each(creates)('refuses a Hospital Admin POST %s with 403 forbidden', async (path, body) => {
    const response = await request(harness.server).post(`${ADMIN}${path}`).set(as(adminA)).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(403);
    expect(errorBody(response).code).toBe('forbidden');
  });

  it.each(['/overview', '/staff', '/departments', '/rooms', '/resources', '/shifts', '/announcements', '/policies'])(
    'refuses a Hospital Admin GET %s with 403 (platform-tier list)',
    async (path) => {
      expect((await request(harness.server).get(`${ADMIN}${path}`).set(as(adminA))).status).toBe(403);
    },
  );

  it('refuses a Hospital Admin the platform-tier update and delete routes', async () => {
    expect((await request(harness.server).patch(`${ADMIN}/departments/${MISSING}`).set(as(adminA)).send({})).status).toBe(403);
    expect((await request(harness.server).delete(`${ADMIN}/departments/${MISSING}`).set(as(adminA))).status).toBe(403);
    expect((await request(harness.server).put(`${ADMIN}/working-days`).set(as(adminA)).send([])).status).toBe(403);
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
