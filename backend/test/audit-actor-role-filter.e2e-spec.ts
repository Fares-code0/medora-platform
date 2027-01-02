import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, fixtureHospital, testEmail } from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken, seedPatientToken } from './support/hospital-admin-fixture';

/**
 * `GET /audit-events?actorRole=` and its export take any role code the ledger
 * records, not a list of three: the column is a snapshot of `roles.code`,
 * custom roles included (#414). `system` finds the events with no actor, which
 * are stored with a NULL role. The filter only narrows: a Hospital Admin still
 * reads its own hospital's events, whatever role it asks for.
 */

const EVENTS = '/api/v1/audit-events';
const TAG = `ROLE-${randomUUID().slice(0, 8)}`;
/** A custom role code of the full width `POST /roles` accepts. */
const CUSTOM = `triage-lead_${randomUUID().replace(/-/g, '').slice(0, 18)}`;
const RECORDED = ['doctor', 'admin', 'nurse', 'reception', 'laboratory', 'pharmacy', 'patient', CUSTOM];

interface Page {
  items: { id: string; actorId: string | null; actorRole: string | null; hospitalId: string | null }[];
  hasMore: boolean;
  nextCursor?: string;
  pivot?: { byCategory: Record<string, number> };
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let adminA = '';
let platform = '';
let actorId = '';

const list = (token: string, params: Record<string, string>) =>
  request(harness.server).get(EVENTS).query({ incidentRef: TAG, ...params }).set(as(token));
const exportJson = (token: string, params: Record<string, string>) =>
  request(harness.server)
    .post(`${EVENTS}/export`)
    .query({ incidentRef: TAG, format: 'json', ...params })
    .set(as(token));

async function seed(role: string | null, hospitalId: string | null, actor: string | null = actorId) {
  await harness.prisma.auditEvent.create({
    data: {
      category: 'USER_ACTION',
      eventType: 'test.seed',
      summary: `Synthetic event by ${role ?? 'nobody'}`,
      incidentRef: TAG,
      actorRole: role,
      actorId: actor,
      hospitalId,
    },
  });
}

beforeAll(async () => {
  harness = await createAuthHarness('audit-actor-role');
  hospitalA = await fixtureHospital(harness.prisma, 'auditrolea');
  hospitalB = await fixtureHospital(harness.prisma, 'auditroleb');
  adminA = (await seedAdminToken(harness, 'audit-role-a', { hospitalId: hospitalA })).token;
  const seeded = await seedAdminToken(harness, 'audit-role-platform', { platform: true });
  platform = seeded.token;
  actorId = seeded.userId;

  for (const hospitalId of [hospitalA, hospitalB]) {
    for (const role of RECORDED) await seed(role, hospitalId);
    await seed(null, hospitalId, null);
  }
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.auditEvent.deleteMany({ where: { incidentRef: TAG } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('the audit ledger’s actorRole filter', () => {
  it.each(RECORDED)('finds the events recorded for %s, in the list and the export', async (role) => {
    const response = await list(platform, { actorRole: role });
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const page = dataOf<Page>(response);
    expect(page.items.map((event) => event.actorRole)).toEqual([role, role]);
    expect(page.pivot?.byCategory).toEqual({ user_action: 2 });

    const file = await exportJson(platform, { actorRole: role });
    expect(file.status, file.text).toBe(200);
    const { items } = JSON.parse(file.text) as Page;
    expect(items.map((event) => event.actorRole)).toEqual([role, role]);
  });

  it('finds what the ledger really recorded for a patient’s sign-in', async () => {
    await seedPatientToken(harness, 'audit-role-patient');
    const patient = await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('audit-role-patient') },
      select: { id: true },
    });

    const page = dataOf<Page>(
      await request(harness.server)
        .get(EVENTS)
        .query({ actorRole: 'patient', actorId: patient.id })
        .set(as(platform))
        .expect(200),
    );
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((event) => event.actorRole === 'patient')).toBe(true);
  });

  it('answers system with the events that have no actor, and keeps its place across pages', async () => {
    const first = dataOf<Page>(await list(platform, { actorRole: 'system', pageSize: '1' }).expect(200));
    expect(first.hasMore).toBe(true);
    const second = dataOf<Page>(
      await list(platform, { actorRole: 'system', pageSize: '1', cursor: first.nextCursor ?? '' }).expect(200),
    );
    expect(second.hasMore).toBe(false);

    const items = [...first.items, ...second.items];
    expect(new Set(items.map((event) => event.id)).size).toBe(2);
    for (const event of items) expect(event).toMatchObject({ actorId: null, actorRole: null });

    const file = JSON.parse((await exportJson(platform, { actorRole: 'system' }).expect(200)).text) as Page;
    expect(file.items).toHaveLength(2);
  });

  it('normalises case as role creation does, and finds nothing for a role nobody has', async () => {
    expect(dataOf<Page>(await list(platform, { actorRole: ' Nurse ' }).expect(200)).items).toHaveLength(2);
    expect(dataOf<Page>(await list(platform, { actorRole: 'no-such-role' }).expect(200)).items).toEqual([]);
  });

  it.each(['', 'a', '1nurse', 'nurse role', 'nurse,admin', "nurse'--", 'n%', 'x'.repeat(31)])(
    'refuses the malformed value %j with 422',
    async (actorRole) => {
      expect((await list(platform, { actorRole })).status).toBe(422);
      expect((await exportJson(platform, { actorRole })).status).toBe(422);
    },
  );

  it.each([...RECORDED, 'system'])(
    'shows a Hospital Admin only its own hospital’s events for %s',
    async (actorRole) => {
      const page = dataOf<Page>(await list(adminA, { actorRole }).expect(200));
      expect(page.items.map((event) => event.hospitalId)).toEqual([hospitalA]);
      expect(page.pivot?.byCategory).toEqual({ user_action: 1 });
    },
  );

  it('still refuses a Hospital Admin the export, whatever role it filters by', async () => {
    expect((await exportJson(adminA, { actorRole: 'nurse' })).status).toBe(403);
  });
});
