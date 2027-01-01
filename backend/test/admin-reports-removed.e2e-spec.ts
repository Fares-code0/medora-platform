/**
 * #289, #526 — `GET /admin/reports/hospital` and `GET /admin/reports/platform`
 * were withdrawn (owner decision, 2026-12-31) until their authorization and
 * privacy guarantees are settled. The paths do not exist for anyone: 404, not
 * 403, whatever the role and tier. The doctor's own reports are untouched;
 * `reports-analytics.e2e-spec.ts` covers what they answer.
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  as,
  cleanupAdmins,
  PASSWORD,
  seedAdminToken,
  seedDoctorToken,
  seedPatientToken,
} from './support/hospital-admin-fixture';

const API = '/api/v1';
const REMOVED = ['/admin/reports/hospital', '/admin/reports/platform'] as const;
const KEPT = [
  '/reports/analytics?category=appointments&range=month',
  '/reports/analytics?category=revenue&range=month',
  '/reports/insights?range=month',
  '/reports/saved',
  '/reports/scheduled',
] as const;
const CALLERS = [
  'platform admin',
  'hospital admin',
  'admin without a scope',
  'doctor',
  'reception',
  'laboratory',
  'pharmacy',
  'nurse',
  'patient',
] as const;

const STAFF = ['reception', 'laboratory', 'pharmacy', 'nurse'] as const;

let harness: AuthHarness;
const tokens = new Map<string, string>();

/** Signed in after the role is set: changing a role ends the sessions before it. */
async function seedStaffToken(code: (typeof STAFF)[number]): Promise<string> {
  const email = testEmail(`rr-${code}`);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code }, select: { id: true } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: role.id } });
  const login = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(login).accessToken;
}

beforeAll(async () => {
  harness = await createAuthHarness('admin-reports-removed');
  const hospitalId = await fixtureHospital(harness.prisma, 'rr289');
  tokens.set('platform admin', (await seedAdminToken(harness, 'rr-platform', { platform: true })).token);
  tokens.set('hospital admin', (await seedAdminToken(harness, 'rr-hospital', { hospitalId })).token);
  tokens.set('admin without a scope', (await seedAdminToken(harness, 'rr-none', 'none')).token);
  tokens.set('patient', await seedPatientToken(harness, 'rr-patient'));
  tokens.set('doctor', await seedDoctorToken(harness, 'rr-doctor'));
  await makeClinicalDoctor(harness.prisma, testEmail('rr-doctor'), hospitalId);
  for (const code of STAFF) tokens.set(code, await seedStaffToken(code));
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

it.each(CALLERS)('is signed in: %s', async (caller) => {
  await request(harness.server).get(`${API}/me/account`).set(as(tokens.get(caller)!)).expect(200);
});

describe.each(REMOVED)('GET %s', (path) => {
  it.each(CALLERS)('answers 404 to: %s', async (caller) => {
    const response = await request(harness.server)
      .get(`${API}${path}?from=2026-12-01&to=2026-12-07`)
      .set(as(tokens.get(caller)!));
    expect(response.status, JSON.stringify(response.body)).toBe(404);
    expect(errorBody(response).code).toBe('not_found');
  });

  it('answers 404 without a token', async () => {
    expect((await request(harness.server).get(`${API}${path}`)).status).toBe(404);
  });
});

describe('the reports that stay', () => {
  it.each(KEPT)('GET %s still answers the doctor', async (path) => {
    await request(harness.server).get(`${API}${path}`).set(as(tokens.get('doctor')!)).expect(200);
  });

  it.each(KEPT)('GET %s still refuses administrators', async (path) => {
    for (const caller of ['platform admin', 'hospital admin']) {
      expect((await request(harness.server).get(`${API}${path}`).set(as(tokens.get(caller)!))).status).toBe(403);
    }
  });
});
