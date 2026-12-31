/**
 * The overview is a cross-hospital request: a Platform Admin's is audited
 * through `HospitalOperationalAccess` (OD-07, #283), once, before it is
 * answered, and any other caller is refused. Every figure is not available,
 * never zero (#536).
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import type { AdminScopeService, HospitalOperationalAccess } from '../../../shared/authz';
import { OVERVIEW_FIGURES } from '../dto/overview.dto';
import { OverviewService } from './overview.service';

const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

function setup(
  readFilter: ReturnType<typeof vi.fn>,
  requirePlatform: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined),
) {
  return new OverviewService(
    { readFilter } as unknown as HospitalOperationalAccess,
    { requirePlatform } as unknown as AdminScopeService,
  );
}

describe('OverviewService.build', () => {
  it('records one all-hospitals read of the overview, then answers every figure as not available', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: null });

    const { range, unavailable, unavailableReason, ...figures } = await setup(readFilter).build(
      actor,
      new Date('2026-01-05T10:00:00Z'),
    );

    expect(readFilter).toHaveBeenCalledTimes(1);
    expect(readFilter).toHaveBeenCalledWith(actor, undefined, 'operations_overview');
    expect(figures).toEqual(Object.fromEntries(OVERVIEW_FIGURES.map((figure) => [figure, null])));
    expect(unavailable).toEqual(OVERVIEW_FIGURES);
    expect(unavailableReason).toBe('cross_hospital_figures_not_approved');
    expect(range).toEqual({ from: '2026-01-05T00:00:00.000Z', to: '2026-01-06T00:00:00.000Z' });
  });

  it('refuses an administrator who is not a Platform Admin before it audits', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: 'h-1' });
    const service = setup(readFilter, vi.fn().mockRejectedValue(AppException.forbidden()));
    await expect(service.build(actor)).rejects.toBeInstanceOf(AppException);
    expect(readFilter).not.toHaveBeenCalled();
  });

  it('answers nothing when the audited read is refused', async () => {
    const service = setup(vi.fn().mockRejectedValue(AppException.forbidden()));
    await expect(service.build(actor)).rejects.toBeInstanceOf(AppException);
  });
});
