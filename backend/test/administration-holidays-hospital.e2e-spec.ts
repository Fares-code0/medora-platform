/**
 * #261 (D-02; owner decisions 2026-12-20, ADR-062 §8a) — holidays are
 * hospital-owned.
 *
 * The D-02 pattern (`HospitalOperationalAccess`), as for announcements and
 * policies:
 *  - a Hospital Admin creates, lists and removes its own hospital's holidays
 *    only; the hospital is taken from its server-side assignment, never from
 *    the request;
 *  - another hospital's holiday, and a legacy one with no hospital, answer a
 *    removal exactly as an unknown id does (404, same body), and are left
 *    untouched;
 *  - legacy holidays are visible only to a Platform Admin (its unfiltered
 *    list), never to a Hospital Admin, and nothing assigns them a hospital;
 *  - a Platform Admin lists every hospital's (audited, narrowed by
 *    `?hospitalId=`) and every write answers 403;
 *  - (name, date) is unique per hospital: two hospitals may record the same
 *    holiday, and a duplicate within one hospital answers 409.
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
const TAG = `HOL261 ${randomUUID().slice(0, 8)} `;
const MISSING = '00000000-0000-4000-8000-000000000000';

interface HolidayView {
  id: string;
  name: string;
  date: string;
  kind: string;
  recurring: boolean;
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
  request(harness.server).get(`${ADMIN}/holidays${query}`).set(as(token));
const add = (token: string, name: string, date = '2031-05-01', query = '') =>
  request(harness.server)
    .post(`${ADMIN}/holidays${query}`)
    .set(as(token))
    .send({ name: `${TAG}${name}`, date, kind: 'public', recurring: false });
const remove = (token: string, id: string) =>
  request(harness.server).delete(`${ADMIN}/holidays/${id}`).set(as(token));
const ids = (response: request.Response): string[] =>
  dataOf<HolidayView[]>(response).map((row) => row.id);

async function legacyHoliday(name: string): Promise<string> {
  return (
    await harness.prisma.db.holiday.create({
      data: { name: `${TAG}${name}`, date: new Date('2031-06-01T00:00:00Z'), kind: 'PUBLIC' },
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
  harness = await createAuthHarness('admin-261-holidays');
  hospitalA = await fixtureHospital(harness.prisma, 'hol261a');
  hospitalB = await fixtureHospital(harness.prisma, 'hol261b');
  const seededA = await seedAdminToken(harness, 'hol261-admin-a', { hospitalId: hospitalA });
  adminA = seededA.token;
  adminAUserId = seededA.userId;
  adminB = (await seedAdminToken(harness, 'hol261-admin-b', { hospitalId: hospitalB })).token;
  const seededPlatform = await seedAdminToken(harness, 'hol261-platform', { platform: true });
  platform = seededPlatform.token;
  platformUserId = seededPlatform.userId;
  unscoped = (await seedAdminToken(harness, 'hol261-none', 'none')).token;
  doctor = await seedDoctorToken(harness, 'hol261-doctor');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.holiday.deleteMany({ where: { name: { startsWith: TAG } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('#261 — holidays are each hospital’s own', () => {
  it('lets a Hospital Admin create, list and remove its own, at its own hospital', async () => {
    const added = await add(adminA, 'own');
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const created = dataOf<HolidayView>(added);
    expect(created).toMatchObject({ date: '2031-05-01', kind: 'public', recurring: false });
    expect(
      (await harness.prisma.holiday.findUniqueOrThrow({ where: { id: created.id } })).hospitalId,
    ).toBe(hospitalA);

    expect(ids(await list(adminA).expect(200))).toContain(created.id);
    expect((await remove(adminA, created.id)).status).toBe(204);
    expect(
      (await harness.prisma.holiday.findUniqueOrThrow({ where: { id: created.id } })).deletedAt,
    ).not.toBeNull();
    expect((await remove(adminA, created.id)).status).toBe(404);
  });

  it('is unique per hospital: the same holiday at two hospitals, a duplicate within one answers 409', async () => {
    const inA = dataOf<HolidayView>(await add(adminA, 'National Day', '2031-10-06').expect(201));
    const inB = dataOf<HolidayView>(await add(adminB, 'National Day', '2031-10-06').expect(201));
    expect(inA.id).not.toBe(inB.id);

    const duplicate = await add(adminA, 'National Day', '2031-10-06');
    expect(duplicate.status, JSON.stringify(duplicate.body)).toBe(409);
    expect(
      await harness.prisma.holiday.count({
        where: { name: `${TAG}National Day`, hospitalId: hospitalA },
      }),
    ).toBe(1);
  });

  it('confines each hospital’s list to its own holidays and hides legacy ones from every Hospital Admin', async () => {
    const inA = dataOf<HolidayView>(await add(adminA, 'list-a').expect(201)).id;
    const inB = dataOf<HolidayView>(await add(adminB, 'list-b').expect(201)).id;
    const legacy = await legacyHoliday('list-legacy');

    const seenByA = ids(await list(adminA).expect(200));
    const seenByB = ids(await list(adminB).expect(200));
    expect(seenByA).toContain(inA);
    expect(seenByA).not.toContain(inB);
    expect(seenByA).not.toContain(legacy);
    expect(seenByB).toContain(inB);
    expect(seenByB).not.toContain(inA);
    expect(seenByB).not.toContain(legacy);
  });

  it('answers another hospital’s and a legacy holiday 404 on removal, exactly as an unknown id, and leaves them untouched', async () => {
    const inA = dataOf<HolidayView>(await add(adminA, 'foreign').expect(201)).id;
    const legacy = await legacyHoliday('foreign-legacy');
    const unknown = await remove(adminB, MISSING);

    for (const id of [inA, legacy]) {
      const removed = await remove(adminB, id);
      expect(removed.status).toBe(404);
      expect(removed.body).toEqual(unknown.body);
    }
    expect((await remove(adminA, legacy)).status).toBe(404);
    for (const id of [inA, legacy]) {
      expect(
        (await harness.prisma.holiday.findUniqueOrThrow({ where: { id } })).deletedAt,
      ).toBeNull();
    }
    // The legacy holiday is still not any hospital's (#17: never inferred).
    expect(
      (await harness.prisma.holiday.findUniqueOrThrow({ where: { id: legacy } })).hospitalId,
    ).toBeNull();
  });

  it('never lets a client-supplied hospital move a create, or widen a list', async () => {
    const spoofHeaders = { 'X-Hospital-Id': hospitalA, 'X-Hospital': hospitalA };
    const id = dataOf<HolidayView>(
      await add(adminB, 'spoof', '2031-05-01', `?hospitalId=${hospitalA}`)
        .set(spoofHeaders)
        .expect(201),
    ).id;
    expect((await harness.prisma.holiday.findUniqueOrThrow({ where: { id } })).hospitalId).toBe(
      hospitalB,
    );

    const inA = dataOf<HolidayView>(await add(adminA, 'spoof-target').expect(201)).id;
    const widened = await list(adminB, `?hospitalId=${hospitalA}`).set(spoofHeaders);
    expect(widened.status).toBe(200);
    expect(ids(widened)).not.toContain(inA);
  });

  it('lets a Platform Admin read every hospital’s holidays and the legacy ones (audited), and narrow by ?hospitalId=', async () => {
    const inA = dataOf<HolidayView>(await add(adminA, 'platform-a').expect(201)).id;
    const inB = dataOf<HolidayView>(await add(adminB, 'platform-b').expect(201)).id;
    const legacy = await legacyHoliday('platform-legacy');

    const all = await viewRows(platformUserId, 'holiday:all', async () => {
      expect(ids(await list(platform).expect(200))).toEqual(
        expect.arrayContaining([inA, inB, legacy]),
      );
    });
    expect(all).toEqual([
      {
        hospitalId: null,
        target: 'holiday:all',
        payload: { resource: 'holiday', scope: 'all_hospitals' },
      },
    ]);

    const narrowed = await viewRows(platformUserId, `holiday:${hospitalA}`, async () => {
      const seen = ids(await list(platform, `?hospitalId=${hospitalA}`).expect(200));
      expect(seen).toContain(inA);
      expect(seen).not.toContain(inB);
      expect(seen).not.toContain(legacy);
    });
    expect(narrowed).toEqual([
      {
        hospitalId: hospitalA,
        target: `holiday:${hospitalA}`,
        payload: { resource: 'holiday', scope: 'one_hospital' },
      },
    ]);
  });

  it('refuses every Platform Admin write with 403 forbidden, and changes nothing, legacy holidays included', async () => {
    const inA = dataOf<HolidayView>(await add(adminA, 'platform-write').expect(201)).id;
    const legacy = await legacyHoliday('platform-write-legacy');
    const before = await harness.prisma.holiday.findMany({ where: { id: { in: [inA, legacy] } } });

    const created = await add(platform, 'platform-create');
    expect(created.status).toBe(403);
    expect(errorBody(created).code).toBe('forbidden');
    expect((await remove(platform, inA)).status).toBe(403);
    expect((await remove(platform, legacy)).status).toBe(403);

    expect(await harness.prisma.holiday.count({ where: { name: `${TAG}platform-create` } })).toBe(
      0,
    );
    expect(await harness.prisma.holiday.findMany({ where: { id: { in: [inA, legacy] } } })).toEqual(
      before,
    );
  });

  it('does not audit a Hospital Admin reading its own holidays', async () => {
    expect(
      await viewRows(
        adminAUserId,
        `holiday:${hospitalA}`,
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
      expect((await add(token, 'refused')).status).toBe(403);
      expect((await remove(token, MISSING)).status).toBe(403);
    }
    expect(await harness.prisma.holiday.count({ where: { name: `${TAG}refused` } })).toBe(0);
  });
});
