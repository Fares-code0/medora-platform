import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { PolicyService } from '../src/config';
import { MAINTENANCE_UNKNOWN_MESSAGE } from '../src/modules/auth/guards/maintenance-mode.guard';
import { AccessTokenService } from '../src/modules/auth/services/access-token.service';
import { shareDoctorStaffing } from '../src/shared/authz/doctor-staffing';
import { PermissionResolver } from '../src/shared/authz/permission-resolver.service';
import { runInRequestScope } from '../src/shared/authz/request-scope';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  makeClinicalStaff,
  testEmail,
} from './support/auth-app';
import { cleanupAdmins, seedAdminToken, seedDoctorToken, seedPatientToken } from './support/hospital-admin-fixture';
import { PASSWORD, seedDoctor } from './support/lab-fixture';
import {
  acquirePlatformSettingsLock,
  PLATFORM_SETTINGS_LOCK_TIMEOUT_MS,
  type PlatformSettingsLock,
} from './support/platform-settings-lock';

/**
 * #175 — a doctor's standing and the maintenance switch are read by one
 * statement, and nothing else changes.
 *
 * The real `platform_settings` source is bound here (every other suite steers
 * an in-memory one), so the maintenance decision comes from the row the
 * combined statement read. This file holds `platform-settings-lock.ts` while
 * it switches maintenance on, and puts the slice back as it was.
 *
 * `failing` makes the statements that name one table fail in PostgreSQL
 * itself, for this process only: the table's name is replaced by one that
 * does not exist. No other suite is touched, as revoking a grant would.
 */
let harness: AuthHarness;
let settings: PlatformSettingsLock | undefined;

const PREFIX = '/api/v1';
const BADGE = `${PREFIX}/notifications/badge-counts`;
/** `@Authenticated @OutsideClinicalStanding`: the guard reads no standing, so nothing is handed over. */
const SESSION = `${PREFIX}/auth/session`;
const FORMULARY = `${PREFIX}/medications?q=Am&pageSize=20`;
const PLATFORM_SETTINGS = `${PREFIX}/platform-settings`;

const originalQuery = pg.Client.prototype.query;
let sent: string[] = [];
let failing: string | null = null;
/** Statements naming this table are refused as a server out of connections refuses a login. */
let refusing: string | null = null;

let doctor = '';
let patient = '';
let reception = '';
let admin = '';
let userId = '';
let doctorId = '';
let employmentId = '';
let hospitalId = '';

const textOf = (arg: unknown): string => {
  if (typeof arg === 'string') return arg;
  return arg !== null && typeof arg === 'object' && 'text' in arg ? String(arg.text) : '';
};

const get = (path: string, token: string) =>
  request(harness.server).get(path).set({ Authorization: `Bearer ${token}` });

async function signIn(local: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email: testEmail(local), password: PASSWORD, rememberMe: false });
  expect(response.status).toBe(200);
  return dataOf<{ accessToken: string }>(response).accessToken;
}

/** The reads of one request, without the tenant context's own statements. */
async function readsOf(path: string, token: string): Promise<string[]> {
  await get(path, token).expect(200);
  sent = [];
  await get(path, token).expect(200);
  return sent.filter((text) => !/^\s*(BEGIN|COMMIT|ROLLBACK|SELECT set_config\()/i.test(text));
}

async function maintenance(on: boolean, message = ''): Promise<void> {
  const { value } = await harness.prisma.platformSetting.findUniqueOrThrow({ where: { key: 'general' } });
  await harness.prisma.platformSetting.update({
    where: { key: 'general' },
    data: { value: { ...(value as Record<string, unknown>), maintenanceMode: on, maintenanceMessage: message } },
  });
}

beforeAll(async () => {
  settings = await acquirePlatformSettingsLock();
}, PLATFORM_SETTINGS_LOCK_TIMEOUT_MS + 10_000);

let generalBefore: object;

beforeAll(async () => {
  pg.Client.prototype.query = function watched(this: pg.Client, ...args: unknown[]) {
    const [first, ...rest] = args;
    const text = textOf(first);
    sent.push(text);
    if (refusing !== null && text.includes(refusing)) {
      const refusal = Object.assign(new pg.DatabaseError('too many connections for role "x"', 0, 'error'), {
        code: '53300',
        severity: 'FATAL',
      });
      // pg's two calling conventions: `pg-pool` passes a callback.
      const callback = args.at(-1);
      if (typeof callback !== 'function') return Promise.reject(refusal);
      process.nextTick(() => (callback as (error: Error) => void)(refusal));
      return undefined;
    }
    if (failing === null || !text.includes(failing)) {
      return (originalQuery as (...params: unknown[]) => unknown).apply(this, args);
    }
    const broken = text.replaceAll(failing, 'no_such_table');
    const query = typeof first === 'string' ? broken : { ...(first as object), text: broken };
    return (originalQuery as (...params: unknown[]) => unknown).call(this, query, ...rest);
  } as typeof originalQuery;

  harness = await createAuthHarness('guard-policy-read', { realPolicySource: true });
  generalBefore = (await harness.prisma.platformSetting.findUniqueOrThrow({ where: { key: 'general' } }))
    .value as object;

  doctor = await seedDoctor(harness, 'gp-doctor', 'guardpolicy');
  patient = await seedPatientToken(harness, 'gp-patient');
  admin = (await seedAdminToken(harness, 'gp-admin', { platform: true })).token;

  // A receptionist: a doctor's registration moved to the reception role.
  await seedDoctorToken(harness, 'gp-reception');
  const receptionRole = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  await harness.prisma.user.update({
    where: { email: testEmail('gp-reception') },
    data: { roleId: receptionRole.id },
  });
  await makeClinicalStaff(harness.prisma, testEmail('gp-reception'));
  reception = await signIn('gp-reception');

  userId = (await harness.app.get(AccessTokenService).verify(doctor))?.id ?? '';
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { endedAt: null, doctor: { is: { userId } } },
    select: { id: true, doctorId: true, hospitalId: true },
  });
  ({ id: employmentId, doctorId, hospitalId } = employment);
}, 120_000);

afterEach(async () => {
  failing = null;
  refusing = null;
  await harness.prisma.platformSetting.update({ where: { key: 'general' }, data: { value: generalBefore } });
});

afterAll(async () => {
  pg.Client.prototype.query = originalQuery;
  if (harness !== undefined) {
    await cleanupAdmins(harness);
    await harness.reset();
    await harness.close();
  }
  await settings?.release();
});

describe('one statement answers the standing and the maintenance switch', () => {
  it('a warm badge poll by a doctor sends the session read and that one', async () => {
    const reads = await readsOf(BADGE, doctor);
    expect(reads).toHaveLength(2);
    expect(reads.filter((text) => text.includes('platform_settings'))).toHaveLength(1);
    expect(reads.find((text) => text.includes('platform_settings'))).toContain('FROM doctors');
  });

  it('other roles keep their own read of the switch', async () => {
    for (const token of [patient, reception]) {
      const settingsReads = (await readsOf(BADGE, token)).filter((text) => text.includes('platform_settings'));
      expect(settingsReads).toHaveLength(1);
      expect(settingsReads[0]).not.toContain('doctors');
    }
  });

  it('is used once: a later policy read in the same request asks the database again', async () => {
    const policy = harness.app.get(PolicyService);
    await runInRequestScope(async () => {
      shareDoctorStaffing(userId);
      expect(await harness.app.get(PermissionResolver).standingFor(userId, 'doctor')).toBe('clinical');
      await maintenance(true);
      sent = [];
      expect((await policy.currentStrict()).maintenanceMode).toBe(false);
      expect(sent.filter((text) => text.includes('platform_settings'))).toHaveLength(0);
      expect((await policy.currentStrict()).maintenanceMode).toBe(true);
    });
  });

  it('sign-in’s standing check, outside the guard, does not read the settings', async () => {
    sent = [];
    await harness.app.get(PermissionResolver).standingFor(userId, 'doctor');
    expect(sent.some((text) => text.includes('FROM doctors'))).toBe(true);
    expect(sent.some((text) => text.includes('platform_settings'))).toBe(false);
  });
});

describe('a guard that gets no connection (53300, ADR-057)', () => {
  it.each([
    ['the session read', 'sessions'],
    ["a doctor's standing", 'FROM doctors'],
  ])('%s: a retryable 503, not a 500', async (_name, table) => {
    refusing = table;
    const refused = await get(BADGE, doctor);
    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('2');
    expect(errorBody(refused)).toMatchObject({ code: 'service_unavailable' });
    refusing = null;
    await get(BADGE, doctor).expect(200);
  });
});

describe('the maintenance switch, from the stored row', () => {
  it('closes and reopens at the very next request, for everyone but the administrator', async () => {
    await maintenance(true, 'Back at 02:00 UTC');
    for (const token of [doctor, patient, reception]) {
      const refused = await get(BADGE, token);
      expect(refused.status).toBe(503);
      expect(errorBody(refused)).toMatchObject({ code: 'service_unavailable', message: 'Back at 02:00 UTC' });
    }
    await get(PLATFORM_SETTINGS, admin).expect(200);

    await maintenance(false);
    for (const token of [doctor, patient, reception]) await get(BADGE, token).expect(200);
  });

  it('closes a doctor’s route that needs no clinical standing', async () => {
    await get(SESSION, doctor).expect(200);
    await maintenance(true);
    expect((await get(SESSION, doctor)).status).toBe(503);
    failing = 'platform_settings';
    expect((await get(SESSION, doctor)).status).toBe(503);
  });

  it('closes for a doctor with an earlier employment too: two rows, one switch', async () => {
    const second = await harness.prisma.hospital.findFirstOrThrow({
      where: { id: { not: hospitalId }, status: 'ACTIVE', deletedAt: null },
      select: { id: true },
    });
    const extra = await harness.prisma.doctorEmployment.create({
      data: {
        doctorId,
        hospitalId: second.id,
        startedAt: new Date('2020-01-01T00:00:00Z'),
        endedAt: new Date('2021-01-01T00:00:00Z'),
      },
      select: { id: true },
    });
    try {
      await get(BADGE, doctor).expect(200);
      await maintenance(true);
      expect((await get(BADGE, doctor)).status).toBe(503);
    } finally {
      await harness.prisma.doctorEmployment.delete({ where: { id: extra.id } });
    }
  });

  it('closes for a custom role derived from doctor', async () => {
    const { roleId } = await harness.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const custom = await harness.prisma.role.create({
      data: { code: 'gp_custom_doctor', label: 'Guard policy spec', isSystem: false, baseRoleId: roleId, hospitalId },
    });
    try {
      await harness.prisma.user.update({ where: { id: userId }, data: { roleId: custom.id } });
      const token = await signIn('gp-doctor');
      const reads = await readsOf(BADGE, token);
      expect(reads.filter((text) => text.includes('platform_settings'))).toHaveLength(1);
      await maintenance(true);
      expect((await get(BADGE, token)).status).toBe(503);
    } finally {
      await harness.prisma.user.update({ where: { id: userId }, data: { roleId } });
      await harness.prisma.role.delete({ where: { id: custom.id } });
    }
    doctor = await signIn('gp-doctor');
  });

  // Not a failed read: as before #175, the environment default (off) applies.
  it('no stored switch, or one that is not a boolean, means the environment default', async () => {
    const rest = { ...(generalBefore as Record<string, unknown>) };
    delete rest['maintenanceMode'];
    for (const value of [rest, { ...rest, maintenanceMode: 'true' }] as object[]) {
      await harness.prisma.platformSetting.update({ where: { key: 'general' }, data: { value } });
      for (const token of [doctor, patient]) await get(BADGE, token).expect(200);
    }
  });
});

describe('every refusal a doctor gets is unchanged, and immediate', () => {
  const user = (data: Record<string, unknown>) => harness.prisma.user.update({ where: { id: userId }, data });
  const doctorRow = (data: Record<string, unknown>) =>
    harness.prisma.doctor.update({ where: { id: doctorId }, data });
  const employment = (data: Record<string, unknown>) =>
    harness.prisma.doctorEmployment.update({ where: { id: employmentId }, data });
  const hospital = (data: Record<string, unknown>) =>
    harness.prisma.hospital.update({ where: { id: hospitalId }, data });
  const sessions = (data: Record<string, unknown>) =>
    harness.prisma.session.updateMany({ where: { userId }, data });

  const cases: [string, () => Promise<unknown>, () => Promise<unknown>, number, string][] = [
    ['unverified', () => doctorRow({ verificationStatus: 'PENDING' }), () => doctorRow({ verificationStatus: 'VERIFIED' }), 403, 'clinical_standing_required'],
    ['practice suspended', () => doctorRow({ practiceStatus: 'SUSPENDED' }), () => doctorRow({ practiceStatus: 'ACTIVE' }), 403, 'clinical_standing_required'],
    ['doctor record removed', () => doctorRow({ deletedAt: new Date() }), () => doctorRow({ deletedAt: null }), 403, 'clinical_standing_required'],
    ['employment ended', () => employment({ endedAt: new Date() }), () => employment({ endedAt: null }), 403, 'clinical_standing_required'],
    ['hospital suspended', () => hospital({ status: 'SUSPENDED' }), () => hospital({ status: 'ACTIVE' }), 403, 'clinical_standing_required'],
    ['hospital removed', () => hospital({ deletedAt: new Date() }), () => hospital({ deletedAt: null }), 403, 'clinical_standing_required'],
    ['account suspended', () => user({ status: 'SUSPENDED' }), () => user({ status: 'ACTIVE' }), 401, 'unauthorized'],
    ['session revoked', () => sessions({ revokedAt: new Date() }), () => sessions({ revokedAt: null }), 401, 'unauthorized'],
    ['session idle', () => sessions({ lastActiveAt: new Date(Date.now() - 3 * 86_400_000) }), () => sessions({ lastActiveAt: new Date() }), 401, 'session_locked'],
  ];

  for (const [name, withdraw, restore, status, code] of cases) {
    it(`${name}: ${String(status)} ${code}, and it wins over maintenance`, async () => {
      await get(FORMULARY, doctor).expect(200);
      await withdraw();
      try {
        for (const path of [BADGE, FORMULARY]) {
          const refused = await get(path, doctor);
          expect([refused.status, errorBody(refused).code]).toEqual([status, code]);
        }
        await maintenance(true);
        expect((await get(BADGE, doctor)).status).toBe(status);
      } finally {
        await restore();
        await maintenance(false);
      }
      await get(FORMULARY, doctor).expect(200);
    });
  }

  it('a role the account no longer holds is refused', async () => {
    const { roleId } = await harness.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const other = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'patient' } });
    await user({ roleId: other.id });
    try {
      expect((await get(BADGE, doctor)).status).toBe(401);
    } finally {
      await user({ roleId });
    }
    // Changing the role ended the session for good; the next case needs one.
    doctor = await signIn('gp-doctor');
    await get(BADGE, doctor).expect(200);
  });

  it('a forged token and no token are refused before any read', async () => {
    sent = [];
    expect((await get(BADGE, `${doctor.slice(0, -4)}AAAA`)).status).toBe(401);
    expect((await request(harness.server).get(BADGE)).status).toBe(401);
    expect(sent.filter((text) => /doctors|sessions|platform_settings/.test(text))).toEqual([]);
  });
});

describe('when a security read fails, the request is refused', () => {
  it('settings unreadable: 5xx for doctor, patient and staff; no detail leaks', async () => {
    failing = 'platform_settings';
    const answers = new Map<string, [number, string, string]>();
    for (const [role, token] of [['doctor', doctor], ['patient', patient], ['reception', reception]] as const) {
      const response = await get(BADGE, token);
      const { code, message } = errorBody(response);
      answers.set(role, [response.status, code, message]);
      expect(errorBody(response).ref).toEqual(expect.any(String));
    }
    // The doctor's failure is the authorization guard's own read failing; the
    // others' is the maintenance guard's.
    expect(answers.get('doctor')).toEqual([500, 'internal_error', 'Internal server error']);
    expect(answers.get('patient')).toEqual([503, 'service_unavailable', MAINTENANCE_UNKNOWN_MESSAGE]);
    expect(answers.get('reception')).toEqual([503, 'service_unavailable', MAINTENANCE_UNKNOWN_MESSAGE]);

    failing = null;
    for (const token of [doctor, patient, reception]) await get(BADGE, token).expect(200);
  });

  it('settings unreadable: an administrator with a second factor still gets the code step', async () => {
    failing = 'platform_settings';
    const response = await request(harness.server)
      .post(`${PREFIX}/auth/login`)
      .send({ email: testEmail('gp-admin'), password: PASSWORD, rememberMe: false });
    expect(response.status).toBe(200);
    expect(dataOf<{ requiresOtp: boolean }>(response).requiresOtp).toBe(true);
  });

  describe('signing out', () => {
    const LOGOUT = `${PREFIX}/auth/logout`;
    const liveSessions = (id: string) => harness.prisma.session.count({ where: { id, revokedAt: null } });
    const sessionOf = async (token: string) =>
      (await harness.app.get(AccessTokenService).verify(token))?.sessionId ?? '';
    const signOut = (token: string) =>
      request(harness.server).post(LOGOUT).set({ Authorization: `Bearer ${token}` });

    it.each(['gp-doctor', 'gp-patient', 'gp-reception'])(
      'settings unreadable: %s can end their session, and only that one',
      async (local) => {
        const token = await signIn(local);
        const other = await signIn(local);
        const id = await sessionOf(token);
        expect(await liveSessions(id)).toBe(1);

        failing = 'platform_settings';
        const answer = await signOut(token);
        expect(answer.status).toBe(204);
        expect(String(answer.headers['set-cookie'])).toMatch(/medora[^;]*=;.*(Expires=Thu, 01 Jan 1970|Max-Age=0)/i);
        // Nothing else opens: the same account's other session is still refused.
        expect((await get(SESSION, other)).status).toBe(503);
        expect((await request(harness.server).post(`${PREFIX}/me/sessions/revoke-others`).set({ Authorization: `Bearer ${other}` })).status).toBe(503);

        failing = null;
        expect(await liveSessions(id)).toBe(0);
        expect((await get(SESSION, token)).status).toBe(401);
        await get(SESSION, other).expect(200);
      },
    );

    it('settings unreadable: a forged token and no token are still refused', async () => {
      failing = 'platform_settings';
      expect((await signOut(`${doctor.slice(0, -4)}AAAA`)).status).toBe(401);
      expect((await request(harness.server).post(LOGOUT)).status).toBe(401);
    });

    it('a maintenance window that was read still refuses it, and the session stays', async () => {
      const token = await signIn('gp-doctor');
      await maintenance(true, 'Back at 02:00 UTC');
      const refused = await signOut(token);
      expect(refused.status).toBe(503);
      expect(errorBody(refused).message).toBe('Back at 02:00 UTC');
      expect(await liveSessions(await sessionOf(token))).toBe(1);
    });
  });

  it.each(['doctor_employments', 'sessions'])('%s unreadable: the doctor is refused', async (table) => {
    failing = table;
    expect((await get(BADGE, doctor)).status).toBe(500);
    failing = null;
    await get(BADGE, doctor).expect(200);
  });
});
