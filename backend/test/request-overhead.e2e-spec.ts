import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, testEmail } from './support/auth-app';
import { seedDoctor } from './support/lab-fixture';
import { AccessTokenService } from '../src/modules/auth/services/access-token.service';
import { SessionService } from '../src/modules/auth/services/session.service';
import type { AuthenticatedUser } from '../src/common/auth/authenticated-user';
import { forgetDoctorStaffing, knownDoctorStaffing, shareDoctorStaffing } from '../src/shared/authz/doctor-staffing';
import { PermissionResolver } from '../src/shared/authz/permission-resolver.service';
import { runInRequestScope } from '../src/shared/authz/request-scope';
import { TenantContextResolver } from '../src/shared/authz/tenant-context.resolver';
import { runAsSystem } from '../src/shared/database';

/**
 * Issue #175 — the fixed cost every authenticated request pays.
 *
 * Every authenticated route runs the session check (`AccessTokenGuard`,
 * `SessionService.liveAuthzVersion`) and, unless it opts out, the F-09
 * clinical-standing check (`AuthorizationGuard`,
 * `PermissionResolver.standingFor`). Both were written as Prisma reads with
 * a selected relation, which Prisma loads with one more statement per
 * relation: two statements for the session, three for a doctor's standing.
 * Under tenant context (production, §2.15) each of those is its own
 * `BEGIN` / `set_config` / statement / `COMMIT`, so a warm badge poll cost
 * 26 statements, not the handful the code reads as.
 *
 * This pins the reads at one statement each, and pins a warm
 * `GET /notifications/badge-counts` (served from the badge cache) at the
 * guards' two reads (the tenant resolution is answered from the second),
 * and nothing more. It also
 * re-proves the standing outcomes the single-statement read decides, so
 * the saving can never have been bought with a weaker check.
 *
 * Statements are counted the way `query-count.e2e-spec.ts` counts them
 * (`pg.Client.prototype.query`); the tenant-context transaction's own
 * `BEGIN`, `set_config` and `COMMIT` are counted apart, so the assertions
 * hold with tenant context off and on (`test:e2e:runtime-role`).
 */
let harness: AuthHarness;

const PREFIX = '/api/v1';
const BADGE = `${PREFIX}/notifications/badge-counts`;
const FORMULARY = `${PREFIX}/medications?q=Am&pageSize=20`;

let sql: string[] = [];
let counting = false;
const originalQuery = pg.Client.prototype.query;

let token = '';
let userId = '';
let sessionId = '';
let doctorId = '';
let employmentId = '';

function textOf(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg !== null && typeof arg === 'object' && 'text' in arg) {
    return String(arg.text);
  }
  return '';
}

/** The tenant-context wrapper's own statements, not reads of the request's. */
function isWrapper(text: string): boolean {
  return /^\s*(BEGIN|COMMIT|ROLLBACK)\b/i.test(text) || /^\s*SELECT set_config\(/i.test(text);
}

async function reads<T>(work: () => Promise<T>): Promise<{ count: number; result: T }> {
  sql = [];
  counting = true;
  try {
    const result = await work();
    return { count: sql.filter((text) => !isWrapper(text)).length, result };
  } finally {
    counting = false;
  }
}

function get(path: string) {
  return request(harness.server)
    .get(path)
    .set({ Authorization: `Bearer ${token}` });
}

beforeAll(async () => {
  pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
    if (counting) sql.push(textOf(args[0]));
    return (originalQuery as (...params: unknown[]) => unknown).apply(this, args);
  } as typeof originalQuery;

  harness = await createAuthHarness('request-overhead');
  // A fixture hospital of this file's own: the standing case below suspends
  // and soft-deletes the doctor's hospital, which at the shared hospital `a`
  // took clinical standing from every other suite's doctor there (#257).
  token = await seedDoctor(harness, 'ro-doctor', 'reqoverhead');

  const user = await harness.app.get(AccessTokenService).verify(token);
  if (user === null) throw new Error('The fixture token did not verify');
  userId = user.id;
  sessionId = user.sessionId;

  const doctor = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { is: { email: testEmail('ro-doctor') } } },
    select: { id: true },
  });
  doctorId = doctor.id;
  employmentId = (
    await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId, endedAt: null },
      select: { id: true },
    })
  ).id;
}, 120_000);

afterAll(async () => {
  pg.Client.prototype.query = originalQuery;
  if (harness === undefined) return;
  await harness.reset();
  await harness.close();
});

describe('#175 — the session check is one statement', () => {
  it('answers the live authz version in one read', async () => {
    const sessions = harness.app.get(SessionService);
    const { count, result } = await reads(() =>
      sessions.liveAuthzVersion(sessionId, userId, 'doctor'),
    );

    expect(result).toEqual(expect.any(Number));
    expect(count).toBe(1);
  });

  it('still refuses a role the account no longer holds', async () => {
    const sessions = harness.app.get(SessionService);
    expect(await sessions.liveAuthzVersion(sessionId, userId, 'admin')).toBeNull();
  });

  it('still refuses another account’s session, an expired one and a revoked one', async () => {
    const sessions = harness.app.get(SessionService);
    expect(await sessions.liveAuthzVersion(sessionId, crypto.randomUUID(), 'doctor')).toBeNull();

    const { startedAt, expiresAt } = await harness.prisma.session.findUniqueOrThrow({
      where: { id: sessionId },
      select: { startedAt: true, expiresAt: true },
    });
    try {
      // `sessions_expires_after_start`: an expired session started earlier still.
      await harness.prisma.session.update({
        where: { id: sessionId },
        data: { startedAt: new Date(Date.now() - 60_000), expiresAt: new Date(Date.now() - 1_000) },
      });
      expect(await sessions.liveAuthzVersion(sessionId, userId, 'doctor')).toBeNull();

      await harness.prisma.session.update({
        where: { id: sessionId },
        data: { startedAt, expiresAt, revokedAt: new Date() },
      });
      expect(await sessions.liveAuthzVersion(sessionId, userId, 'doctor')).toBeNull();
    } finally {
      await harness.prisma.session.update({
        where: { id: sessionId },
        data: { startedAt, expiresAt, revokedAt: null },
      });
    }
    expect(await sessions.liveAuthzVersion(sessionId, userId, 'doctor')).not.toBeNull();
  });

  it('still refuses a suspended account', async () => {
    const sessions = harness.app.get(SessionService);
    try {
      await harness.prisma.user.update({ where: { id: userId }, data: { status: 'SUSPENDED' } });
      expect(await sessions.liveAuthzVersion(sessionId, userId, 'doctor')).toBeNull();
    } finally {
      await harness.prisma.user.update({ where: { id: userId }, data: { status: 'ACTIVE' } });
    }
  });
});

describe('#175 — a doctor’s clinical standing (F-09) is one statement', () => {
  const standing = () => harness.app.get(PermissionResolver).standingFor(userId, 'doctor');

  it('decides clinical standing in one read', async () => {
    const { count, result } = await reads(standing);

    expect(result).toBe('clinical');
    expect(count).toBe(1);
  });

  it('keeps every outcome the three-statement read decided', async () => {
    const doctor = (data: Record<string, unknown>) =>
      harness.prisma.doctor.update({ where: { id: doctorId }, data });
    const employment = (data: Record<string, unknown>) =>
      harness.prisma.doctorEmployment.update({ where: { id: employmentId }, data });
    const { hospitalId } = await harness.prisma.doctorEmployment.findUniqueOrThrow({
      where: { id: employmentId },
      select: { hospitalId: true },
    });
    const hospital = (data: Record<string, unknown>) =>
      harness.prisma.hospital.update({ where: { id: hospitalId }, data });

    try {
      await doctor({ practiceStatus: 'VACATION' });
      expect(await standing()).toBe('clinical');

      await doctor({ practiceStatus: 'SUSPENDED' });
      expect(await standing()).toBe('restricted');
      await doctor({ practiceStatus: 'ACTIVE' });

      await doctor({ verificationStatus: 'PENDING' });
      expect(await standing()).toBe('restricted');
      await doctor({ verificationStatus: 'VERIFIED' });

      await doctor({ deletedAt: new Date() });
      expect(await standing()).toBe('restricted');
      await doctor({ deletedAt: null });

      await hospital({ status: 'SUSPENDED' });
      expect(await standing()).toBe('restricted');
      await hospital({ status: 'ACTIVE' });

      await hospital({ deletedAt: new Date() });
      expect(await standing()).toBe('restricted');
      await hospital({ deletedAt: null });

      await employment({ endedAt: new Date() });
      expect(await standing()).toBe('terminated');
    } finally {
      await doctor({ practiceStatus: 'ACTIVE', verificationStatus: 'VERIFIED', deletedAt: null });
      await hospital({ status: 'ACTIVE', deletedAt: null });
      await employment({ endedAt: null });
    }
    expect(await standing()).toBe('clinical');
  });

  it('is restricted for an account with no doctor row', async () => {
    expect(
      await harness.app.get(PermissionResolver).standingFor(crypto.randomUUID(), 'doctor'),
    ).toBe('restricted');
  });
});

describe('#175 — the guard decides the doctor’s hospital and verification from its one read', () => {
  const inGuard = <T>(work: () => Promise<T>) => runInRequestScope(work);
  const user = () => ({ id: userId, role: 'doctor' }) as AuthenticatedUser;
  const resolver = () => harness.app.get(TenantContextResolver);
  /** From the staffing read the standing check just made. */
  const shared = () =>
    inGuard(async () => {
      shareDoctorStaffing(userId);
      await harness.app.get(PermissionResolver).standingFor(userId, 'doctor');
      expect(knownDoctorStaffing(userId)).toBeDefined();
      return runAsSystem(() => resolver().resolve(user()));
    });
  /** From the resolver's own queries. */
  const separate = () => inGuard(() => runAsSystem(() => resolver().resolve(user())));

  it('answers exactly what the separate queries answer, in every state', async () => {
    const { hospitalId } = await harness.prisma.doctorEmployment.findUniqueOrThrow({
      where: { id: employmentId },
      select: { hospitalId: true },
    });
    const doctor = (data: Record<string, unknown>) => harness.prisma.doctor.update({ where: { id: doctorId }, data });
    const hospital = (data: Record<string, unknown>) =>
      harness.prisma.hospital.update({ where: { id: hospitalId }, data });
    const employment = (data: Record<string, unknown>) =>
      harness.prisma.doctorEmployment.update({ where: { id: employmentId }, data });
    const none = { scope: 'self', userId };
    const own = { scope: 'hospital', hospitalId, userId };
    const same = async (expected: object) => {
      expect(await separate()).toEqual(expected);
      expect(await shared()).toEqual(expected);
    };

    await same(own);
    try {
      await doctor({ practiceStatus: 'VACATION' });
      await same(own);
      await doctor({ practiceStatus: 'SUSPENDED' });
      await same(none);
      await doctor({ practiceStatus: 'ACTIVE', verificationStatus: 'PENDING' });
      await same(none);
      await doctor({ verificationStatus: 'VERIFIED', deletedAt: new Date() });
      await same(none);
      await doctor({ deletedAt: null });
      await hospital({ status: 'SUSPENDED' });
      await same(none);
      await hospital({ status: 'ACTIVE', deletedAt: new Date() });
      await same(none);
      await hospital({ deletedAt: null });
      await employment({ endedAt: new Date() });
      await same(none);
    } finally {
      await doctor({ practiceStatus: 'ACTIVE', verificationStatus: 'VERIFIED', deletedAt: null });
      await hospital({ status: 'ACTIVE', deletedAt: null });
      await employment({ endedAt: null });
    }
    await same(own);
  });

  it('always reads the standing again, and keeps nothing once the guard has decided', async () => {
    await inGuard(async () => {
      const resolver = harness.app.get(PermissionResolver);
      expect(await resolver.standingFor(userId, 'doctor')).toBe('clinical');
      // Outside the guard (sign-in, for one) the read is not kept at all.
      expect(knownDoctorStaffing(userId)).toBeUndefined();

      shareDoctorStaffing(userId);
      expect(await resolver.standingFor(userId, 'doctor')).toBe('clinical');
      await harness.prisma.doctor.update({ where: { id: doctorId }, data: { practiceStatus: 'SUSPENDED' } });
      try {
        expect(await resolver.standingFor(userId, 'doctor')).toBe('restricted');
      } finally {
        await harness.prisma.doctor.update({ where: { id: doctorId }, data: { practiceStatus: 'ACTIVE' } });
      }
      forgetDoctorStaffing(userId);
      expect(knownDoctorStaffing(userId)).toBeUndefined();
    });
  });

  it('a request after a suspension is refused at once', async () => {
    await get(FORMULARY).expect(200);
    await harness.prisma.doctor.update({ where: { id: doctorId }, data: { practiceStatus: 'SUSPENDED' } });
    try {
      await get(FORMULARY).expect(403);
    } finally {
      await harness.prisma.doctor.update({ where: { id: doctorId }, data: { practiceStatus: 'ACTIVE' } });
    }
    await get(FORMULARY).expect(200);
  });
});

describe('#175 — a warm authenticated read pays the guards’ reads and nothing more', () => {
  // Session (1) + the doctor's staffing (1). With tenant context on, the RLS
  // tenant resolution is answered from that same staffing read.
  const expected = () => 2;

  for (const [name, path] of [
    ['badge counts (served from the badge cache)', BADGE],
    ['the formulary', FORMULARY],
  ] as const) {
    it(name, async () => {
      // The first read warms the permission and badge caches.
      await get(path).expect(200);
      const { count } = await reads(() => get(path).expect(200));
      expect(count).toBe(expected());
    });
  }

  it('the counter sees statements at all', async () => {
    // Without this, a counter that saw nothing would fail only on equality.
    const { count } = await reads(() => get(BADGE).expect(200));
    expect(count).toBeGreaterThan(0);
  });
});
