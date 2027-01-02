/**
 * #261, D-261-02 (ADR-062) — policies are hospital-owned.
 *
 * The D-02 pattern (`HospitalOperationalAccess`), as for announcements:
 *  - a Hospital Admin publishes, lists, revises and retires its own
 *    hospital's policies only; the hospital is taken from its server-side
 *    assignment, never from the request;
 *  - another hospital's policy, and a legacy one with no hospital, are
 *    answered exactly as an unknown id is (404, same body), and left untouched;
 *  - a Platform Admin lists every hospital's (audited, narrowed by
 *    `?hospitalId=`) and every write answers 403;
 *  - (title, version) is unique per hospital (owner-approved, ADR-062 Q-1):
 *    two hospitals may publish the same title;
 *  - the administration search confines policies to the caller's hospital;
 *  - the lifecycle (version 1 on publish, a server-side bump and Last Updated
 *    on each revision, retire as a soft delete) is unchanged.
 *
 * Synthetic data only.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { OperationsRepository } from '../src/modules/administration/repositories/operations.repository';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
} from './support/auth-app';
import { createGate, waitUntil } from './support/barrier';
import {
  as,
  cleanupAdmins,
  seedAdminToken,
  seedDoctorToken,
} from './support/hospital-admin-fixture';

const ADMIN = '/api/v1/administration';
const TAG = `POL261 ${randomUUID().slice(0, 8)} `;
const MISSING = '00000000-0000-4000-8000-000000000000';

interface PolicyView {
  id: string;
  title: string;
  version: string;
  summary: string;
  updatedAt: string;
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
  request(harness.server).get(`${ADMIN}/policies${query}`).set(as(token));
const publish = (token: string, title: string, query = '') =>
  request(harness.server)
    .post(`${ADMIN}/policies${query}`)
    .set(as(token))
    .send({ title: `${TAG}${title}`, category: 'Clinical', summary: 'Synthetic policy' });
const revise = (token: string, id: string, body: object) =>
  request(harness.server).patch(`${ADMIN}/policies/${id}`).set(as(token)).send(body);
const retire = (token: string, id: string) =>
  request(harness.server).delete(`${ADMIN}/policies/${id}`).set(as(token));
const ids = (response: request.Response): string[] =>
  dataOf<PolicyView[]>(response).map((row) => row.id);

async function legacyPolicy(title: string): Promise<string> {
  return (
    await harness.prisma.db.policy.create({
      data: {
        title: `${TAG}${title}`,
        category: 'Clinical',
        summary: 'Legacy, no hospital',
        version: '1',
      },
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
  harness = await createAuthHarness('admin-261-policies');
  hospitalA = await fixtureHospital(harness.prisma, 'pol261a');
  hospitalB = await fixtureHospital(harness.prisma, 'pol261b');
  const seededA = await seedAdminToken(harness, 'pol261-admin-a', { hospitalId: hospitalA });
  adminA = seededA.token;
  adminAUserId = seededA.userId;
  adminB = (await seedAdminToken(harness, 'pol261-admin-b', { hospitalId: hospitalB })).token;
  const seededPlatform = await seedAdminToken(harness, 'pol261-platform', { platform: true });
  platform = seededPlatform.token;
  platformUserId = seededPlatform.userId;
  unscoped = (await seedAdminToken(harness, 'pol261-none', 'none')).token;
  doctor = await seedDoctorToken(harness, 'pol261-doctor');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.policy.deleteMany({ where: { title: { startsWith: TAG } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('#261 D-261-02 — policies are each hospital’s own', () => {
  it('lets a Hospital Admin publish, revise and retire its own, with the lifecycle unchanged', async () => {
    const published = await publish(adminA, 'own');
    expect(published.status, JSON.stringify(published.body)).toBe(201);
    const created = dataOf<PolicyView>(published);
    expect(created.version).toBe('1');
    expect(
      (await harness.prisma.policy.findUniqueOrThrow({ where: { id: created.id } })).hospitalId,
    ).toBe(hospitalA);

    const revised = dataOf<PolicyView>(
      await revise(adminA, created.id, { summary: 'Revised' }).expect(200),
    );
    expect(revised.version).toBe('2');
    expect(Date.parse(revised.updatedAt)).toBeGreaterThanOrEqual(Date.parse(created.updatedAt));
    // A client cannot set the version.
    expect(
      dataOf<PolicyView>(
        await revise(adminA, created.id, { summary: 'Revised twice', version: '99' }).expect(200),
      ).version,
    ).toBe('3');

    expect(ids(await list(adminA).expect(200))).toContain(created.id);
    expect((await retire(adminA, created.id)).status).toBe(204);
    expect(
      (await harness.prisma.policy.findUniqueOrThrow({ where: { id: created.id } })).deletedAt,
    ).not.toBeNull();
    expect((await retire(adminA, created.id)).status).toBe(404);
  });

  it('lets two hospitals publish the same title (unique per hospital)', async () => {
    const inA = dataOf<PolicyView>(await publish(adminA, 'Hand hygiene').expect(201));
    const inB = dataOf<PolicyView>(await publish(adminB, 'Hand hygiene').expect(201));
    expect([inA.version, inB.version]).toEqual(['1', '1']);
    expect(inA.id).not.toBe(inB.id);
  });

  // Owner decision 2026-12-20 (ADR-062 §8a item 6): a duplicate within one
  // hospital is a 409 Conflict, not a 500.
  it('answers a duplicate (title, version) within one hospital 409, on publish and on revision', async () => {
    const first = dataOf<PolicyView>(await publish(adminA, 'Duplicate').expect(201));
    const again = await publish(adminA, 'Duplicate');
    expect(again.status, JSON.stringify(again.body)).toBe(409);
    expect(errorBody(again).code).toBe('conflict');
    expect(
      await harness.prisma.policy.count({ where: { title: `${TAG}Duplicate`, hospitalId: hospitalA } }),
    ).toBe(1);

    // `first` moves to v2; a second policy with the same title can then be
    // published at v1, and revising it would bump it onto (title, v2).
    expect(dataOf<PolicyView>(await revise(adminA, first.id, { summary: 'v2' }).expect(200)).version).toBe('2');
    const second = dataOf<PolicyView>(await publish(adminA, 'Duplicate').expect(201));
    const collided = await revise(adminA, second.id, { summary: 'would be v2' });
    expect(collided.status, JSON.stringify(collided.body)).toBe(409);
    const unchanged = await harness.prisma.policy.findUniqueOrThrow({ where: { id: second.id } });
    expect(unchanged.version).toBe('1');
    expect(unchanged.summary).not.toBe('would be v2');
  });

  it('confines each hospital’s list to its own policies and hides legacy ones from every Hospital Admin', async () => {
    const inA = dataOf<PolicyView>(await publish(adminA, 'list-a').expect(201)).id;
    const inB = dataOf<PolicyView>(await publish(adminB, 'list-b').expect(201)).id;
    const legacy = await legacyPolicy('list-legacy');

    const seenByA = ids(await list(adminA).expect(200));
    const seenByB = ids(await list(adminB).expect(200));
    expect(seenByA).toContain(inA);
    expect(seenByA).not.toContain(inB);
    expect(seenByA).not.toContain(legacy);
    expect(seenByB).toContain(inB);
    expect(seenByB).not.toContain(inA);
    expect(seenByB).not.toContain(legacy);
  });

  it('answers another hospital’s and a legacy policy 404 on revise and retire, exactly as an unknown id, and leaves them untouched', async () => {
    const inA = dataOf<PolicyView>(await publish(adminA, 'foreign').expect(201)).id;
    const legacy = await legacyPolicy('foreign-legacy');
    const unknownRevise = await revise(adminB, MISSING, { summary: 'x' });
    const unknownRetire = await retire(adminB, MISSING);

    for (const id of [inA, legacy]) {
      const revised = await revise(adminB, id, { summary: 'hijacked' });
      expect(revised.status).toBe(404);
      expect(revised.body).toEqual(unknownRevise.body);
      const retired = await retire(adminB, id);
      expect(retired.status).toBe(404);
      expect(retired.body).toEqual(unknownRetire.body);
    }
    expect((await revise(adminA, legacy, { summary: 'hijacked' })).status).toBe(404);
    for (const id of [inA, legacy]) {
      const row = await harness.prisma.policy.findUniqueOrThrow({ where: { id } });
      expect(row.summary).not.toBe('hijacked');
      expect(row.version).toBe('1');
      expect(row.deletedAt).toBeNull();
    }
  });

  it('never lets a client-supplied hospital move a publish or a revision, or widen a list', async () => {
    const spoofHeaders = { 'X-Hospital-Id': hospitalA, 'X-Hospital': hospitalA };
    const id = dataOf<PolicyView>(
      await publish(adminB, 'spoof', `?hospitalId=${hospitalA}`).set(spoofHeaders).expect(201),
    ).id;
    expect((await harness.prisma.policy.findUniqueOrThrow({ where: { id } })).hospitalId).toBe(
      hospitalB,
    );

    const moved = await revise(adminB, id, { hospitalId: hospitalA, summary: 'spoof-edit' });
    expect([200, 422]).toContain(moved.status);
    expect((await harness.prisma.policy.findUniqueOrThrow({ where: { id } })).hospitalId).toBe(
      hospitalB,
    );

    const inA = dataOf<PolicyView>(await publish(adminA, 'spoof-target').expect(201)).id;
    const widened = await list(adminB, `?hospitalId=${hospitalA}`).set(spoofHeaders);
    expect(widened.status).toBe(200);
    expect(ids(widened)).not.toContain(inA);
  });

  it('lets a Platform Admin read every hospital’s policies (audited) and narrow by ?hospitalId=', async () => {
    const inA = dataOf<PolicyView>(await publish(adminA, 'platform-a').expect(201)).id;
    const inB = dataOf<PolicyView>(await publish(adminB, 'platform-b').expect(201)).id;
    const legacy = await legacyPolicy('platform-legacy');

    const all = await viewRows(platformUserId, 'policy:all', async () => {
      expect(ids(await list(platform).expect(200))).toEqual(
        expect.arrayContaining([inA, inB, legacy]),
      );
    });
    expect(all).toEqual([
      {
        hospitalId: null,
        target: 'policy:all',
        payload: { resource: 'policy', scope: 'all_hospitals' },
      },
    ]);

    const narrowed = await viewRows(platformUserId, `policy:${hospitalA}`, async () => {
      const seen = ids(await list(platform, `?hospitalId=${hospitalA}`).expect(200));
      expect(seen).toContain(inA);
      expect(seen).not.toContain(inB);
      expect(seen).not.toContain(legacy);
    });
    expect(narrowed).toEqual([
      {
        hospitalId: hospitalA,
        target: `policy:${hospitalA}`,
        payload: { resource: 'policy', scope: 'one_hospital' },
      },
    ]);
  });

  it('refuses every Platform Admin write with 403 forbidden, and changes nothing', async () => {
    const inA = dataOf<PolicyView>(await publish(adminA, 'platform-write').expect(201)).id;
    const before = await harness.prisma.policy.findUniqueOrThrow({ where: { id: inA } });

    const published = await publish(platform, 'platform-publish');
    expect(published.status).toBe(403);
    expect(errorBody(published).code).toBe('forbidden');
    expect((await revise(platform, inA, { summary: 'platform-edit' })).status).toBe(403);
    expect((await retire(platform, inA)).status).toBe(403);

    expect(await harness.prisma.policy.count({ where: { title: `${TAG}platform-publish` } })).toBe(
      0,
    );
    expect(await harness.prisma.policy.findUniqueOrThrow({ where: { id: inA } })).toEqual(before);
  });

  it('does not audit a Hospital Admin reading its own policies', async () => {
    expect(
      await viewRows(
        adminAUserId,
        `policy:${hospitalA}`,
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
      expect((await publish(token, 'refused')).status).toBe(403);
      expect((await revise(token, MISSING, { summary: 'x' })).status).toBe(403);
      expect((await retire(token, MISSING)).status).toBe(403);
    }
    expect(await harness.prisma.policy.count({ where: { title: `${TAG}refused` } })).toBe(0);
  });

  it('confines the administration search to the caller’s hospital’s policies', async () => {
    const term = `${TAG}searchable`;
    const inA = dataOf<PolicyView>(await publish(adminA, 'searchable a').expect(201)).id;
    const inB = dataOf<PolicyView>(await publish(adminB, 'searchable b').expect(201)).id;
    const hits = async (token: string): Promise<string[]> => {
      const response = await request(harness.server)
        .get(`/api/v1/search?scope=admin&q=${encodeURIComponent(term)}`)
        .set(as(token));
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      const { groups } = dataOf<{ groups: { key: string; results: { id: string }[] }[] }>(response);
      // Administration hits are keyed `<group>-<row id>`.
      return (groups.find((group) => group.key === 'policies')?.results ?? []).map((hit) =>
        hit.id.replace(/^policies-/, ''),
      );
    };

    const byA = await hits(adminA);
    expect(byA).toContain(inA);
    expect(byA).not.toContain(inB);
    expect(await hits(platform)).toEqual(expect.arrayContaining([inA, inB]));
  });
});

/*
 * Two revisions of one version never both apply. `policyById` is held after it
 * has read, so every request below has read the same version before any writes.
 */
describe('concurrent revisions of one policy', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function holdAfterRead() {
    const gate = createGate();
    const repository = harness.app.get(OperationsRepository);
    const read = repository.policyById.bind(repository);
    vi.spyOn(repository, 'policyById').mockImplementation((async (id: string, hospitalId: string) => {
      const row = await read(id, hospitalId);
      await gate.arrive();
      return row;
    }) as unknown as typeof repository.policyById);
    return gate;
  }
  const arrived = (gate: ReturnType<typeof createGate>, count: number) =>
    waitUntil(() => (gate.arrivals() >= count ? true : undefined), `${String(count)} reads`);

  it('applies one and answers the other 409 stale_write, writing nothing for it', async () => {
    const { id } = dataOf<PolicyView>(await publish(adminA, 'race').expect(201));
    const gate = holdAfterRead();
    const racing = ['first editor', 'second editor'].map((summary) =>
      revise(adminA, id, { summary }).then((response) => ({ summary, response })),
    );
    await arrived(gate, 2);
    gate.open();
    const results = await Promise.all(racing);

    expect(results.map(({ response }) => response.status).sort()).toEqual([200, 409]);
    const winner = results.find(({ response }) => response.status === 200);
    const loser = results.find(({ response }) => response.status === 409);
    expect(errorBody(loser?.response ?? { body: {} }).code).toBe('stale_write');

    const row = await harness.prisma.policy.findUniqueOrThrow({ where: { id } });
    expect(row.version).toBe('2');
    expect(row.summary).toBe(winner?.summary);
    expect(dataOf<PolicyView>(winner?.response ?? { body: {} })).toMatchObject({
      version: '2',
      summary: winner?.summary,
    });

    // The refused editor reloads and tries again.
    const again = dataOf<PolicyView>(await revise(adminA, id, { summary: 'after reload' }).expect(200));
    expect(again).toMatchObject({ version: '3', summary: 'after reload' });
  });

  it('answers a revision of a policy retired meanwhile 404, as an unknown id', async () => {
    const { id } = dataOf<PolicyView>(await publish(adminA, 'race-retired').expect(201));
    const unknown = await revise(adminA, MISSING, { summary: 'x' });
    const gate = holdAfterRead();
    const revising = revise(adminA, id, { summary: 'too late' }).then((response) => response);
    await arrived(gate, 1);
    expect((await retire(adminA, id)).status).toBe(204);
    gate.open();

    const refused = await revising;
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual(unknown.body);
    const row = await harness.prisma.policy.findUniqueOrThrow({ where: { id } });
    expect(row.version).toBe('1');
    expect(row.summary).not.toBe('too late');
  });

  it('retires a policy once when two retirements race', async () => {
    const { id } = dataOf<PolicyView>(await publish(adminA, 'race-double-retire').expect(201));
    const statuses = (await Promise.all([retire(adminA, id), retire(adminA, id)])).map((r) => r.status);
    expect(statuses.sort()).toEqual([204, 404]);
  });
});
