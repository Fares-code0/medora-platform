/**
 * `HospitalOperationalAccess` (D-02, ADR-061 §10 item 40, #283): every
 * caller-scope x operation combination — the audit event it writes (action,
 * entity type, hospital, metadata), the hospital-existence check that keeps
 * it FK-safe, and the refusals. Real `AdminScopeService` over a fake hospital
 * context, so the scope rules under test are the production ones.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import type { AuditDispatcher, AuditEvent } from '../audit';
import type { PrismaService } from '../database';
import { AdminScopeService } from './admin-scope.service';
import type { HospitalContextService } from './hospital-context.service';
import { HospitalOperationalAccess } from './hospital-operational-access.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const HOSPITAL_B = '22222222-2222-4222-8222-222222222222';
const UNKNOWN = '99999999-9999-4999-8999-999999999999';

type Context = Awaited<ReturnType<HospitalContextService['forRequest']>>;

const CONTEXTS: Record<string, Context> = {
  platform: { kind: 'platform', clinicalDataAccess: false },
  hospitalA: { kind: 'hospital', hospitalId: HOSPITAL_A, hospitalName: 'A', source: 'hospital_admin_assignment' },
  unscoped: { kind: 'unresolved', reason: 'admin_scope_not_mapped' },
};

const admin = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;
const doctor = { id: 'u-2', role: 'doctor', sessionId: 's-2' } as unknown as AuthenticatedUser;

function setup(context: keyof typeof CONTEXTS, existing: readonly string[] = [HOSPITAL_A, HOSPITAL_B]) {
  const contexts = { forRequest: () => Promise.resolve(CONTEXTS[context]) } as unknown as HospitalContextService;
  const count = vi.fn(({ where }: { where: { id: string } }) => Promise.resolve(existing.includes(where.id) ? 1 : 0));
  const prisma = { db: { hospital: { count } } } as unknown as PrismaService;
  const events: AuditEvent[] = [];
  const audit: AuditDispatcher = {
    record: (event) => {
      events.push(event);
      return Promise.resolve();
    },
  };
  const access = new HospitalOperationalAccess(new AdminScopeService(contexts), prisma, audit);
  return { access, events, count };
}

async function statusOf(promise: Promise<unknown>): Promise<number | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppException) return error.getStatus();
    throw error;
  }
}

const VIEW = { action: 'hospital.operations_view', actor: { userId: 'u-1', role: 'admin', sessionId: 's-1' } };

describe('HospitalOperationalAccess.readInHospital', () => {
  it.each(['not_found', 'audit'] as const)(
    'audits a Platform Admin read of a known hospital as one_hospital, metadata only (%s)',
    async (mode) => {
      const { access, events } = setup('platform');
      expect((await access.readInHospital(admin, HOSPITAL_B, 'clinic', mode)).kind).toBe('platform');
      expect(events).toEqual([
        { ...VIEW, entityType: 'clinic', entityId: HOSPITAL_B, hospitalId: HOSPITAL_B, metadata: { resource: 'clinic', scope: 'one_hospital' } },
      ]);
    },
  );

  it('does not audit a Hospital Admin reading its own hospital', async () => {
    for (const mode of ['not_found', 'audit'] as const) {
      const { access, events } = setup('hospitalA');
      expect((await access.readInHospital(admin, HOSPITAL_A, 'clinic', mode)).kind).toBe('hospital');
      expect(events).toEqual([]);
    }
  });

  it.each(['not_found', 'audit'] as const)(
    'refuses another hospital, an unknown one, and an unscoped admin or doctor with 403 before any lookup or audit (%s)',
    async (mode) => {
      for (const [context, who, hospitalId] of [
        ['hospitalA', admin, HOSPITAL_B],
        ['hospitalA', admin, UNKNOWN],
        ['unscoped', admin, HOSPITAL_A],
        ['platform', doctor, HOSPITAL_A],
      ] as const) {
        const { access, events, count } = setup(context);
        expect(await statusOf(access.readInHospital(who, hospitalId, 'clinic', mode))).toBe(403);
        expect(events).toEqual([]);
        expect(count).not.toHaveBeenCalled();
      }
    },
  );

  it("'not_found' answers an unknown hospital 404 Hospital not found, for a Platform Admin and a Hospital Admin alike, with no audit row", async () => {
    const platform = setup('platform');
    const error = await platform.access.readInHospital(admin, UNKNOWN, 'clinic', 'not_found').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).getStatus()).toBe(404);
    expect((error as AppException).message).toBe('Hospital not found');
    expect(platform.events).toEqual([]);

    // A Hospital Admin's own hospital that no longer exists: also 404, also unaudited.
    const own = setup('hospitalA', []);
    expect(await statusOf(own.access.readInHospital(admin, HOSPITAL_A, 'clinic', 'not_found'))).toBe(404);
    expect(own.events).toEqual([]);
  });

  it("'audit' lets a Platform Admin read an unknown hospital, audited as unknown_hospital without the foreign key", async () => {
    const { access, events } = setup('platform');
    expect((await access.readInHospital(admin, UNKNOWN, 'doctor_employment', 'audit')).kind).toBe('platform');
    expect(events).toEqual([
      { ...VIEW, entityType: 'doctor_employment', entityId: UNKNOWN, hospitalId: null, metadata: { resource: 'doctor_employment', scope: 'unknown_hospital' } },
    ]);
  });

  it("'audit' makes no existence query for a Hospital Admin, whose scope already names its hospital", async () => {
    const { access, count } = setup('hospitalA');
    await access.readInHospital(admin, HOSPITAL_A, 'doctor_employment', 'audit');
    expect(count).not.toHaveBeenCalled();
  });
});

describe('HospitalOperationalAccess.readFilter', () => {
  it('confines a Hospital Admin to its own hospital, unaudited; another hospital selects nothing and is not a 403', async () => {
    const { access, events, count } = setup('hospitalA');
    expect(await access.readFilter(admin, undefined, 'room')).toEqual({ kind: 'hospital', hospitalId: HOSPITAL_A });
    expect(await access.readFilter(admin, HOSPITAL_A, 'room')).toEqual({ kind: 'hospital', hospitalId: HOSPITAL_A });
    expect(await access.readFilter(admin, HOSPITAL_B, 'room')).toEqual({ kind: 'empty' });
    expect(await access.readFilter(admin, UNKNOWN, 'room')).toEqual({ kind: 'empty' });
    expect(events).toEqual([]);
    expect(count).not.toHaveBeenCalled();
  });

  it('audits a Platform Admin read of every hospital as all_hospitals, entity id "all", no hospital on the row', async () => {
    const { access, events, count } = setup('platform');
    expect(await access.readFilter(admin, undefined, 'resource')).toEqual({ kind: 'hospital', hospitalId: null });
    expect(events).toEqual([
      { ...VIEW, entityType: 'resource', entityId: 'all', hospitalId: null, metadata: { resource: 'resource', scope: 'all_hospitals' } },
    ]);
    expect(count).not.toHaveBeenCalled();
  });

  it('audits a Platform Admin read of one known hospital as one_hospital', async () => {
    const { access, events } = setup('platform');
    expect(await access.readFilter(admin, HOSPITAL_B, 'room')).toEqual({ kind: 'hospital', hospitalId: HOSPITAL_B });
    expect(events).toEqual([
      { ...VIEW, entityType: 'room', entityId: HOSPITAL_B, hospitalId: HOSPITAL_B, metadata: { resource: 'room', scope: 'one_hospital' } },
    ]);
  });

  it('selects nothing for a Platform Admin naming an unknown hospital, and still audits it FK-safe', async () => {
    const { access, events } = setup('platform');
    expect(await access.readFilter(admin, UNKNOWN, 'room')).toEqual({ kind: 'empty' });
    expect(events).toEqual([
      { ...VIEW, entityType: 'room', entityId: UNKNOWN, hospitalId: null, metadata: { resource: 'room', scope: 'unknown_hospital' } },
    ]);
  });

  it('refuses an unscoped administrator and a non-admin with 403, auditing nothing', async () => {
    for (const [context, who] of [['unscoped', admin], ['platform', doctor]] as const) {
      const { access, events } = setup(context);
      expect(await statusOf(access.readFilter(who, undefined, 'room'))).toBe(403);
      expect(events).toEqual([]);
    }
  });
});

describe('HospitalOperationalAccess.auditPlatformRead', () => {
  it('records the search shape: all hospitals, entity id "all", no hospital, no term', async () => {
    const { access, events } = setup('platform');
    expect(await access.auditPlatformRead(admin, null, 'admin_search')).toBe(true);
    expect(events).toEqual([
      { ...VIEW, entityType: 'admin_search', entityId: 'all', hospitalId: null, metadata: { resource: 'admin_search', scope: 'all_hospitals' } },
    ]);
  });

  it('never lets a non-UUID id reach the hospital column, and reports it unknown', async () => {
    const { access, events, count } = setup('platform');
    expect(await access.auditPlatformRead(admin, 'not-a-uuid', 'room')).toBe(false);
    expect(count).not.toHaveBeenCalled();
    expect(events[0]).toMatchObject({ entityId: 'not-a-uuid', hospitalId: null, metadata: { scope: 'unknown_hospital' } });
  });
});

describe('HospitalOperationalAccess.writeHospital', () => {
  it("returns a Hospital Admin's own hospital, taking no client-supplied id when none is given", async () => {
    const { access, events } = setup('hospitalA');
    expect(await access.writeHospital(admin)).toBe(HOSPITAL_A);
    expect(await access.writeHospital(admin, HOSPITAL_A)).toBe(HOSPITAL_A);
    expect(events).toEqual([]);
  });

  it('refuses another hospital’s admin with 403', async () => {
    const { access } = setup('hospitalA');
    expect(await statusOf(access.writeHospital(admin, HOSPITAL_B))).toBe(403);
    expect(await statusOf(access.writeHospital(admin, UNKNOWN))).toBe(403);
  });

  it('refuses a Platform Admin, an unscoped administrator and a non-admin with 403 — read does not imply write', async () => {
    for (const [context, who] of [['platform', admin], ['unscoped', admin], ['hospitalA', doctor]] as const) {
      const { access, events, count } = setup(context);
      expect(await statusOf(access.writeHospital(who))).toBe(403);
      expect(await statusOf(access.writeHospital(who, HOSPITAL_A))).toBe(403);
      expect(events).toEqual([]);
      expect(count).not.toHaveBeenCalled();
    }
  });
});
