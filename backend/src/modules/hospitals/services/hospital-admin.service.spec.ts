/**
 * Clinics, locations and hospital departments are hospital-owned (D-02,
 * ADR-061 §10 item 40, #56): a Platform Admin reads them (audited, metadata
 * only) but every create and update is the owning Hospital Admin's alone,
 * refused before the hospital is even looked up.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import type { AuditDispatcher, AuditEvent, MandatoryAuditWriter } from '../../../shared/audit';
import { HospitalOperationalAccess, type AdminScope, type AdminScopeService } from '../../../shared/authz';
import type { PrismaService } from '../../../shared/database';
import type { HospitalAdminRepository } from '../repositories/hospital-admin.repository';
import { HospitalAdminService } from './hospital-admin.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const CHILD = '33333333-3333-4333-8333-333333333333';
const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

function setup(scope: AdminScope) {
  const repo = {
    hospital: vi.fn().mockResolvedValue({ id: HOSPITAL_A }),
    listClinics: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
    clinic: vi.fn().mockResolvedValue(null),
    createClinic: vi.fn(),
    updateClinic: vi.fn(),
    createLocation: vi.fn(),
    updateLocation: vi.fn(),
    location: vi.fn().mockResolvedValue(null),
    createDepartment: vi.fn(),
    updateDepartment: vi.fn(),
    department: vi.fn().mockResolvedValue(null),
    catalogueDepartmentExists: vi.fn().mockResolvedValue(true),
  };
  const scopes = {
    requireHospital: vi.fn((_user: unknown, hospitalId: string) =>
      scope.kind === 'platform' || (scope.kind === 'hospital' && scope.hospitalId === hospitalId)
        ? Promise.resolve(scope)
        : Promise.reject(AppException.forbidden()),
    ),
    requireHospitalAdminOf: vi.fn((_user: unknown, hospitalId: string) =>
      scope.kind === 'hospital' && scope.hospitalId === hospitalId
        ? Promise.resolve()
        : Promise.reject(AppException.forbidden()),
    ),
  };
  const events: AuditEvent[] = [];
  const audit: AuditDispatcher = {
    record: (event) => {
      events.push(event);
      return Promise.resolve();
    },
  };
  // The real helper over the same scope, audit sink and hospital-existence answer.
  const prisma = {
    db: { hospital: { count: async () => ((await repo.hospital()) === null ? 0 : 1) } },
  } as unknown as PrismaService;
  const service = new HospitalAdminService(
    repo as unknown as HospitalAdminRepository,
    scopes as unknown as AdminScopeService,
    new HospitalOperationalAccess(scopes as unknown as AdminScopeService, prisma, audit),
    audit,
    {} as unknown as MandatoryAuditWriter,
  );
  return { service, repo, events };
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

describe('HospitalAdminService — Platform Admin writes (D-02)', () => {
  it('refuses every clinic, location and department create or update with 403 before any lookup', async () => {
    const { service, repo, events } = setup({ kind: 'platform' });
    for (const write of [
      service.createClinic(actor, HOSPITAL_A, { name: 'Clinic' }),
      service.updateClinic(actor, HOSPITAL_A, CHILD, { name: 'Clinic' }),
      service.createLocation(actor, HOSPITAL_A, { name: 'Site', addressLine1: '1 Road', city: 'Cairo', countryCode: 'EG' }),
      service.updateLocation(actor, HOSPITAL_A, CHILD, { city: 'Giza' }),
      service.createDepartment(actor, HOSPITAL_A, { name: 'Dept' }),
      service.updateDepartment(actor, HOSPITAL_A, CHILD, { name: 'Dept' }),
    ]) {
      expect(await statusOf(write)).toBe(403);
    }
    for (const call of Object.values(repo)) expect(call).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});

describe('HospitalAdminService — reads', () => {
  it("records a Platform Admin's read of a hospital's clinics, metadata only", async () => {
    const { service, events } = setup({ kind: 'platform' });
    await service.listClinics(actor, HOSPITAL_A, { page: 1, pageSize: 20 });
    expect(events).toEqual([
      expect.objectContaining({
        action: 'hospital.operations_view',
        entityType: 'clinic',
        entityId: HOSPITAL_A,
        hospitalId: HOSPITAL_A,
        metadata: { resource: 'clinic', scope: 'one_hospital' },
      }),
    ]);
  });

  it("does not audit a Hospital Admin's read of its own hospital", async () => {
    const { service, events } = setup({ kind: 'hospital', hospitalId: HOSPITAL_A });
    await service.listClinics(actor, HOSPITAL_A, { page: 1, pageSize: 20 });
    expect(events).toEqual([]);
  });
});
