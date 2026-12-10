/**
 * #20 acceptance, criterion 2: an authenticated request whose hospital
 * context cannot be resolved runs with `app.scope = 'self'`, an EMPTY
 * `app.hospital_id` and `app.user_id` = the caller; a request whose context
 * resolves (positive control) carries its hospital.
 *
 * How the context is observed. The application is booted with
 * `DATABASE_TENANT_CONTEXT=true` (unless the runtime-role mode already did),
 * so the adapter opens every transaction with the signed `set_config(…)` the
 * resolver chose. The resolver's `apply` is spied: after the real `apply`
 * ran inside the request's own async scope (called by the authorization
 * guard, `authorization.guard.ts`), the spy reads
 * `current_setting('app.*', true)` through the application's own Prisma
 * client, i.e. over the same tenant-aware adapter every handler statement
 * uses, and records what the database sees for that request. The real route
 * is driven over HTTP with a real token; the values are not injected.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, type MockInstance, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { TenantContextResolver } from '../src/shared/authz';
import { PrismaService } from '../src/shared/database';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';

const PASSWORD = 'Medora123!';
const PROFILE = '/api/v1/me/profile';

interface Observed {
  readonly userId: string;
  readonly scope: string | null;
  readonly hospitalId: string | null;
  readonly settingUserId: string | null;
}

let harness: AuthHarness;
let spy: MockInstance;
const observed: Observed[] = [];
const hospitals: string[] = [];

async function seedAndLogin(local: string): Promise<{ userId: string; email: string }> {
  const email = testEmail(local);
  expect((await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }))).status).toBe(
    201,
  );
  await markVerified(harness.prisma, email);
  const user = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { userId: user.id, email };
}

async function login(email: string): Promise<string> {
  const response = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return dataOf<{ accessToken: string }>(response).accessToken;
}

beforeAll(async () => {
  const runtimeMode = (process.env['E2E_RUNTIME_DATABASE_URL'] ?? '') !== '';
  harness = await createAuthHarness('tenant-unresolved', {
    // The runtime-role mode already boots with the tenant context on.
    overrides: runtimeMode
      ? []
      : [{ token: ConfigService, value: new ConfigService({ ...loadEnv(), DATABASE_TENANT_CONTEXT: true }) }],
  });
  expect(harness.app.get(ConfigService).databaseTenantContext).toBe(true);

  const resolver = harness.app.get(TenantContextResolver);
  const prisma = harness.app.get(PrismaService);
  const original = resolver.apply.bind(resolver);
  spy = vi.spyOn(resolver, 'apply').mockImplementation(async (user) => {
    await original(user);
    const [row] = await prisma.$queryRawUnsafe<
      { scope: string | null; hospital: string | null; user_id: string | null }[]
    >(
      `SELECT current_setting('app.scope', true) AS scope,
              current_setting('app.hospital_id', true) AS hospital,
              current_setting('app.user_id', true) AS user_id`,
    );
    observed.push({
      userId: user.id,
      scope: row?.scope ?? null,
      hospitalId: row?.hospital ?? null,
      settingUserId: row?.user_id ?? null,
    });
  });
}, 90_000);

afterEach(() => {
  observed.length = 0;
});

afterAll(async () => {
  if (harness === undefined) return;
  spy.mockRestore();
  await harness.prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.reset();
  await harness.prisma.hospital.deleteMany({ where: { id: { in: hospitals } } });
  await harness.close();
});

describe('tenant context of an authenticated request (#20, criterion 2)', () => {
  it('an unresolved hospital context runs as scope self, empty hospital, the caller as user', async () => {
    // Registered, verified, but never employed: the resolver finds no
    // hospital for this doctor, so it falls back to `{ scope: 'self' }`.
    const doctor = await seedAndLogin('tc-unresolved');
    const token = await login(doctor.email);
    await expect(
      harness.prisma.doctorEmployment.count({ where: { doctor: { userId: doctor.userId } } }),
    ).resolves.toBe(0);
    observed.length = 0;

    const response = await request(harness.server).get(PROFILE).set({ Authorization: `Bearer ${token}` });
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    const mine = observed.filter((row) => row.userId === doctor.userId);
    expect(mine.length).toBeGreaterThan(0);
    for (const row of mine) {
      expect(row.scope).toBe('self');
      expect(row.hospitalId ?? '').toBe('');
      expect(row.settingUserId).toBe(doctor.userId);
    }
  });

  it('a resolved context (doctor employed at a hospital) observes that hospital: positive control', async () => {
    const hospitalId = await harness.prisma.hospital
      .create({
        data: { publicId: 'hsp_' + randomUUID(), name: `Tenant Unresolved ${randomUUID().slice(0, 8)}` },
        select: { id: true },
      })
      .then((row) => row.id);
    hospitals.push(hospitalId);
    const doctor = await seedAndLogin('tc-resolved');
    await makeClinicalDoctor(harness.prisma, doctor.email, hospitalId);
    const token = await login(doctor.email);
    observed.length = 0;

    const response = await request(harness.server).get(PROFILE).set({ Authorization: `Bearer ${token}` });
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    const mine = observed.filter((row) => row.userId === doctor.userId);
    expect(mine.length).toBeGreaterThan(0);
    for (const row of mine) {
      expect(row.scope).toBe('hospital');
      expect(row.hospitalId).toBe(hospitalId);
      expect(row.settingUserId).toBe(doctor.userId);
    }
  });
});
