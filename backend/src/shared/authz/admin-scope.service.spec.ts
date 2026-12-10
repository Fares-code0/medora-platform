/**
 * `AdminScopeService`'s write-side helpers (D-02, ADR-061 §10 item 40): a
 * write to hospital-owned operational data is the owning Hospital Admin's
 * alone. A Platform Admin — who may read — is refused, as is an
 * administrator without a resolved scope.
 */

import { describe, expect, it } from 'vitest';

import { AppException } from '../../common/errors/app.exception';
import { AdminScopeService } from './admin-scope.service';
import type { HospitalContextService } from './hospital-context.service';

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const HOSPITAL_B = '22222222-2222-4222-8222-222222222222';

type Context = Awaited<ReturnType<HospitalContextService['forRequest']>>;

function serviceFor(context: Context): AdminScopeService {
  const contexts = { forRequest: () => Promise.resolve(context) } as unknown as HospitalContextService;
  return new AdminScopeService(contexts);
}

const hospitalAdmin = serviceFor({
  kind: 'hospital',
  hospitalId: HOSPITAL_A,
  hospitalName: 'A',
  source: 'hospital_admin_assignment',
});
const platformAdmin = serviceFor({ kind: 'platform', clinicalDataAccess: false });
const unmapped = serviceFor({ kind: 'unresolved', reason: 'admin_scope_not_mapped' });

const admin = { id: 'u-1', role: 'admin' } as const;

async function statusOf(promise: Promise<unknown>): Promise<number | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof AppException) return error.getStatus();
    throw error;
  }
}

describe('AdminScopeService.requireHospitalAdmin', () => {
  it("answers a Hospital Admin's own hospital from its assignment", async () => {
    expect(await hospitalAdmin.requireHospitalAdmin(admin)).toBe(HOSPITAL_A);
  });

  it('refuses a Platform Admin with 403 — read does not imply write', async () => {
    expect(await statusOf(platformAdmin.requireHospitalAdmin(admin))).toBe(403);
  });

  it('refuses an administrator without a resolved scope, and a non-administrator', async () => {
    expect(await statusOf(unmapped.requireHospitalAdmin(admin))).toBe(403);
    expect(await statusOf(hospitalAdmin.requireHospitalAdmin({ id: 'u-2', role: 'doctor' }))).toBe(403);
  });
});

describe('AdminScopeService.requireHospitalAdminOf', () => {
  it('admits the Hospital Admin of that hospital', async () => {
    expect(await statusOf(hospitalAdmin.requireHospitalAdminOf(admin, HOSPITAL_A))).toBe('ok');
  });

  it('refuses another hospital, a Platform Admin and an unmapped administrator with 403', async () => {
    expect(await statusOf(hospitalAdmin.requireHospitalAdminOf(admin, HOSPITAL_B))).toBe(403);
    expect(await statusOf(platformAdmin.requireHospitalAdminOf(admin, HOSPITAL_A))).toBe(403);
    expect(await statusOf(unmapped.requireHospitalAdminOf(admin, HOSPITAL_A))).toBe(403);
  });

  it('leaves requireHospital (the read side) admitting a Platform Admin, unchanged', async () => {
    expect(await statusOf(platformAdmin.requireHospital(admin, HOSPITAL_B))).toBe('ok');
  });
});
