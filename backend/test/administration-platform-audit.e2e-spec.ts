/**
 * OD-07 / #283 — a Platform Admin's reads of the two cross-hospital
 * aggregates of the Administration Center, `GET /administration/overview`
 * and `GET /administration/shifts`, are audited like the rooms and resources
 * lists: exactly one `hospital.operations_view` row per request, metadata
 * only (`resource`, `scope`), no hospital on the row, and the response body
 * carries its documented keys and nothing about the audit. The overview has no
 * figure to give today (#536); its request is authorized and audited the same.
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, errorBody, fixtureHospital } from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken, seedDoctorToken } from './support/hospital-admin-fixture';

const ADMIN = '/api/v1/administration';

let harness: AuthHarness;
let platform = '';
let platformUserId = '';
let hospitalAdmin = '';
let hospitalAdminUserId = '';

async function viewsBy(actorId: string, since: Date, resource?: string) {
  return harness.prisma.auditEvent.findMany({
    where: {
      actorId,
      eventType: 'hospital.operations_view',
      ...(resource === undefined ? {} : { target: { startsWith: `${resource}:` } }),
      occurredAt: { gte: new Date(since.getTime() - 5_000) },
    },
    select: { actorRole: true, hospitalId: true, target: true, payload: true },
  });
}

beforeAll(async () => {
  harness = await createAuthHarness('admin-platform-audit');
  const hospital = await fixtureHospital(harness.prisma, 'xh283p');
  const own = await seedAdminToken(harness, 'xh283p-admin', { hospitalId: hospital });
  hospitalAdmin = own.token;
  hospitalAdminUserId = own.userId;
  const seeded = await seedAdminToken(harness, 'xh283p-platform', { platform: true });
  platform = seeded.token;
  platformUserId = seeded.userId;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

const routes = [
  { path: '/overview', resource: 'operations_overview' },
  { path: '/shifts', resource: 'staff_shift_assignment' },
] as const;

describe('OD-07 — platform-tier aggregate reads are audited', () => {
  it.each(routes)('writes exactly one all-hospitals audit row for a Platform Admin GET $path', async ({ path, resource }) => {
    const since = new Date();
    const response = await request(harness.server).get(`${ADMIN}${path}`).set(as(platform));
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    expect(await viewsBy(platformUserId, since, resource)).toEqual([
      { actorRole: 'admin', hospitalId: null, target: `${resource}:all`, payload: { resource, scope: 'all_hospitals' } },
    ]);
  });

  it('answers the documented keys and no audit field', async () => {
    const overview = dataOf<Record<string, unknown>>(await request(harness.server).get(`${ADMIN}/overview`).set(as(platform)).expect(200));
    expect(Object.keys(overview).sort()).toEqual(
      [
        'averageWaitingMinutes',
        'cancelled',
        'clinicOccupancy',
        'completed',
        'doctorUtilization',
        'hourlyActivity',
        'queueLength',
        'range',
        'todaysAppointments',
        'todaysPatients',
        'unavailable',
        'unavailableReason',
        'waiting',
      ].sort(),
    );
    const shifts = dataOf<Record<string, unknown>[]>(await request(harness.server).get(`${ADMIN}/shifts`).set(as(platform)).expect(200));
    expect(Array.isArray(shifts)).toBe(true);
    for (const row of shifts) expect(Object.keys(row).sort()).toEqual(['days', 'id', 'kind', 'staffId']);
  });

  it.each(routes)('refuses an unscoped administrator and a doctor on GET $path, with no audit row', async ({ path }) => {
    const none = await seedAdminToken(harness, `xh283p-none${path.slice(1)}`, 'none');
    const doctor = await seedDoctorToken(harness, `xh283p-doc${path.slice(1)}`);
    const since = new Date();
    // /overview also refuses a Hospital Admin; /shifts is its own hospital's since #261 (D-02).
    for (const token of [...(path === '/overview' ? [hospitalAdmin] : []), none.token, doctor]) {
      const response = await request(harness.server).get(`${ADMIN}${path}`).set(as(token));
      expect(response.status, JSON.stringify(response.body)).toBe(403);
      expect(errorBody(response).code).toBeDefined();
    }
    for (const actorId of [hospitalAdminUserId, none.userId]) {
      expect(await viewsBy(actorId, since)).toEqual([]);
    }
  });
});
