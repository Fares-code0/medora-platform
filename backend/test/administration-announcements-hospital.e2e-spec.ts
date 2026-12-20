/**
 * #261, D-261-01 (ADR-062) — announcements are hospital-owned.
 *
 * The D-02 pattern of rooms and resources (`HospitalOperationalAccess`):
 *  - a Hospital Admin lists, creates, edits and deletes its own hospital's
 *    announcements only; the hospital is taken from its server-side
 *    assignment, never from the request;
 *  - another hospital's announcement, and a legacy one with no hospital, are
 *    answered exactly as an unknown id is (404, same body), and left untouched;
 *  - a Platform Admin lists every hospital's (audited, narrowed by
 *    `?hospitalId=`) and every write answers 403;
 *  - the administration search confines announcements to the caller's hospital;
 *  - the lifecycle (expiry, archive, pin, soft delete) is unchanged.
 *
 * Synthetic data only.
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
const TAG = `ANN261 ${randomUUID().slice(0, 8)} `;
const MISSING = '00000000-0000-4000-8000-000000000000';

interface AnnouncementView {
  id: string;
  title: string;
  archived: boolean;
  pinned: boolean;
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

const list = (token: string, query = '') =>
  request(harness.server).get(`${ADMIN}/announcements${query}`).set(as(token));
const create = (token: string, title: string, query = '') =>
  request(harness.server)
    .post(`${ADMIN}/announcements${query}`)
    .set(as(token))
    .send({ title: `${TAG}${title}`, body: 'Synthetic announcement' });
const patch = (token: string, id: string, body: object) =>
  request(harness.server).patch(`${ADMIN}/announcements/${id}`).set(as(token)).send(body);
const remove = (token: string, id: string) =>
  request(harness.server).delete(`${ADMIN}/announcements/${id}`).set(as(token));
const ids = (response: request.Response): string[] =>
  dataOf<AnnouncementView[]>(response).map((row) => row.id);

async function legacyAnnouncement(title: string): Promise<string> {
  return (
    await harness.prisma.db.announcement.create({
      data: { title: `${TAG}${title}`, body: 'Legacy, no hospital' },
      select: { id: true },
    })
  ).id;
}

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

beforeAll(async () => {
  harness = await createAuthHarness('admin-261-announcements');
  hospitalA = await fixtureHospital(harness.prisma, 'ann261a');
  hospitalB = await fixtureHospital(harness.prisma, 'ann261b');
  const seededA = await seedAdminToken(harness, 'ann261-admin-a', { hospitalId: hospitalA });
  adminA = seededA.token;
  adminAUserId = seededA.userId;
  adminB = (await seedAdminToken(harness, 'ann261-admin-b', { hospitalId: hospitalB })).token;
  const seededPlatform = await seedAdminToken(harness, 'ann261-platform', { platform: true });
  platform = seededPlatform.token;
  platformUserId = seededPlatform.userId;
  unscoped = (await seedAdminToken(harness, 'ann261-none', 'none')).token;
  doctor = await seedDoctorToken(harness, 'ann261-doctor');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.announcement.deleteMany({ where: { title: { startsWith: TAG } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('#261 D-261-01 — announcements are each hospital’s own', () => {
  it('lets a Hospital Admin create, list, edit and delete its own, recording its hospital and authorship', async () => {
    const created = await create(adminA, 'own');
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = dataOf<AnnouncementView>(created).id;
    const row = await harness.prisma.announcement.findUniqueOrThrow({ where: { id } });
    expect(row.hospitalId).toBe(hospitalA);
    expect(row.authorId).toBe(adminAUserId);

    expect(ids(await list(adminA).expect(200))).toContain(id);
    const edited = await patch(adminA, id, { pinned: true, archived: true });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(dataOf<AnnouncementView>(edited)).toMatchObject({ pinned: true, archived: true });
    // Archived leaves the active list but stays retrievable (lifecycle unchanged).
    expect(ids(await list(adminA).expect(200))).not.toContain(id);
    expect(ids(await list(adminA, '?includeExpired=true').expect(200))).toContain(id);

    expect((await remove(adminA, id)).status).toBe(204);
    expect(
      (await harness.prisma.announcement.findUniqueOrThrow({ where: { id } })).deletedAt,
    ).not.toBeNull();
    expect((await remove(adminA, id)).status).toBe(404);
  });

  it('confines each hospital’s list to its own announcements and hides legacy ones from every Hospital Admin', async () => {
    const inA = dataOf<AnnouncementView>(await create(adminA, 'list-a').expect(201)).id;
    const inB = dataOf<AnnouncementView>(await create(adminB, 'list-b').expect(201)).id;
    const legacy = await legacyAnnouncement('list-legacy');

    const seenByA = ids(await list(adminA, '?includeExpired=true').expect(200));
    const seenByB = ids(await list(adminB, '?includeExpired=true').expect(200));
    expect(seenByA).toContain(inA);
    expect(seenByA).not.toContain(inB);
    expect(seenByA).not.toContain(legacy);
    expect(seenByB).toContain(inB);
    expect(seenByB).not.toContain(inA);
    expect(seenByB).not.toContain(legacy);
  });

  it('answers another hospital’s and a legacy announcement 404 on edit and delete, exactly as an unknown id, and leaves them untouched', async () => {
    const inA = dataOf<AnnouncementView>(await create(adminA, 'foreign').expect(201)).id;
    const legacy = await legacyAnnouncement('foreign-legacy');
    const unknownPatch = await patch(adminB, MISSING, { title: `${TAG}x` });
    const unknownDelete = await remove(adminB, MISSING);

    for (const id of [inA, legacy]) {
      const edited = await patch(adminB, id, { title: `${TAG}hijacked` });
      expect(edited.status).toBe(404);
      expect(edited.body).toEqual(unknownPatch.body);
      const removed = await remove(adminB, id);
      expect(removed.status).toBe(404);
      expect(removed.body).toEqual(unknownDelete.body);
    }
    expect((await patch(adminA, legacy, { title: `${TAG}hijacked` })).status).toBe(404);
    for (const id of [inA, legacy]) {
      const row = await harness.prisma.announcement.findUniqueOrThrow({ where: { id } });
      expect(row.title).not.toBe(`${TAG}hijacked`);
      expect(row.deletedAt).toBeNull();
    }
  });

  it('never lets a client-supplied hospital move a create, an edit, or widen a list', async () => {
    const spoofHeaders = { 'X-Hospital-Id': hospitalA, 'X-Hospital': hospitalA };
    const created = await create(adminB, 'spoof', `?hospitalId=${hospitalA}`)
      .set(spoofHeaders)
      .expect(201);
    const id = dataOf<AnnouncementView>(created).id;
    expect(
      (await harness.prisma.announcement.findUniqueOrThrow({ where: { id } })).hospitalId,
    ).toBe(hospitalB);

    // Mass assignment: a hospitalId in the body is not part of the schema.
    const moved = await patch(adminB, id, { hospitalId: hospitalA, title: `${TAG}spoof-edit` });
    expect([200, 422]).toContain(moved.status);
    expect(
      (await harness.prisma.announcement.findUniqueOrThrow({ where: { id } })).hospitalId,
    ).toBe(hospitalB);

    const inA = dataOf<AnnouncementView>(await create(adminA, 'spoof-target').expect(201)).id;
    const widened = await list(adminB, `?hospitalId=${hospitalA}`).set(spoofHeaders);
    expect(widened.status).toBe(200);
    expect(ids(widened)).not.toContain(inA);
  });

  it('lets a Platform Admin read every hospital’s announcements (audited) and narrow by ?hospitalId=', async () => {
    const inA = dataOf<AnnouncementView>(await create(adminA, 'platform-a').expect(201)).id;
    const inB = dataOf<AnnouncementView>(await create(adminB, 'platform-b').expect(201)).id;
    const legacy = await legacyAnnouncement('platform-legacy');

    const all = await viewRows(platformUserId, 'announcement:all', async () => {
      expect(ids(await list(platform).expect(200))).toEqual(
        expect.arrayContaining([inA, inB, legacy]),
      );
    });
    expect(all).toEqual([
      {
        hospitalId: null,
        target: 'announcement:all',
        payload: { resource: 'announcement', scope: 'all_hospitals' },
      },
    ]);

    const narrowed = await viewRows(platformUserId, `announcement:${hospitalA}`, async () => {
      const seen = ids(await list(platform, `?hospitalId=${hospitalA}`).expect(200));
      expect(seen).toContain(inA);
      expect(seen).not.toContain(inB);
      expect(seen).not.toContain(legacy);
    });
    expect(narrowed).toEqual([
      {
        hospitalId: hospitalA,
        target: `announcement:${hospitalA}`,
        payload: { resource: 'announcement', scope: 'one_hospital' },
      },
    ]);
  });

  it('refuses every Platform Admin write with 403 forbidden, and changes nothing', async () => {
    const inA = dataOf<AnnouncementView>(await create(adminA, 'platform-write').expect(201)).id;
    const before = await harness.prisma.announcement.findUniqueOrThrow({ where: { id: inA } });

    const created = await create(platform, 'platform-create');
    expect(created.status).toBe(403);
    expect(errorBody(created).code).toBe('forbidden');
    expect((await patch(platform, inA, { title: `${TAG}platform-edit` })).status).toBe(403);
    expect((await remove(platform, inA)).status).toBe(403);

    expect(
      await harness.prisma.announcement.count({ where: { title: `${TAG}platform-create` } }),
    ).toBe(0);
    expect(await harness.prisma.announcement.findUniqueOrThrow({ where: { id: inA } })).toEqual(
      before,
    );
  });

  it('does not audit a Hospital Admin reading its own announcements', async () => {
    expect(
      await viewRows(
        adminAUserId,
        `announcement:${hospitalA}`,
        async () => void (await list(adminA).expect(200)),
      ),
    ).toEqual([]);
  });

  it('refuses an unscoped administrator and a doctor, read and write', async () => {
    const read = await list(unscoped);
    expect(read.status).toBe(403);
    expect(errorBody(read).code).toBe('forbidden');
    for (const token of [unscoped, doctor]) {
      expect((await list(token)).status).toBe(403);
      expect((await create(token, 'refused')).status).toBe(403);
      expect((await patch(token, MISSING, { title: 'x' })).status).toBe(403);
      expect((await remove(token, MISSING)).status).toBe(403);
    }
    expect(await harness.prisma.announcement.count({ where: { title: `${TAG}refused` } })).toBe(0);
  });

  it('confines the administration search to the caller’s hospital’s announcements', async () => {
    const term = `${TAG}searchable`;
    const inA = dataOf<AnnouncementView>(await create(adminA, 'searchable a').expect(201)).id;
    const inB = dataOf<AnnouncementView>(await create(adminB, 'searchable b').expect(201)).id;
    const hits = async (token: string): Promise<string[]> => {
      const response = await request(harness.server)
        .get(`/api/v1/search?scope=admin&q=${encodeURIComponent(term)}`)
        .set(as(token));
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const { groups } = dataOf<{ groups: { key: string; results: { id: string }[] }[] }>(response);
      // Administration hits are keyed `<group>-<row id>`.
      return (groups.find((group) => group.key === 'announcements')?.results ?? []).map((hit) =>
        hit.id.replace(/^announcements-/, ''),
      );
    };

    const byA = await hits(adminA);
    expect(byA).toContain(inA);
    expect(byA).not.toContain(inB);
    const byPlatform = await hits(platform);
    expect(byPlatform).toEqual(expect.arrayContaining([inA, inB]));
  });
});
