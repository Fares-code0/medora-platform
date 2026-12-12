/**
 * The overview is a cross-hospital aggregate: a Platform Admin's read of it
 * is audited through `HospitalOperationalAccess` (OD-07, #283), once, before
 * any count runs, and an unscoped caller is refused before any count runs.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import type { HospitalOperationalAccess } from '../../../shared/authz';
import type { OperationsRepository } from '../repositories/operations.repository';
import { OverviewService } from './overview.service';

const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

function setup(readFilter: ReturnType<typeof vi.fn>) {
  const repo = {
    overviewCounts: vi.fn().mockResolvedValue([3, 1, 0, 2, 4, 5, 6, 2]),
    todaysPatients: vi.fn().mockResolvedValue(3),
    todaysStarts: vi.fn().mockResolvedValue([]),
    busyDoctors: vi.fn().mockResolvedValue(1),
    waitingSince: vi.fn().mockResolvedValue([]),
  };
  const service = new OverviewService(
    repo as unknown as OperationsRepository,
    { readFilter } as unknown as HospitalOperationalAccess,
  );
  return { service, repo };
}

describe('OverviewService.build audit', () => {
  it('records one all-hospitals read of the overview, then returns the unchanged aggregate', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: null });
    const { service, repo } = setup(readFilter);

    const result = await service.build(actor, new Date('2026-01-05T10:00:00Z'));

    expect(readFilter).toHaveBeenCalledTimes(1);
    expect(readFilter).toHaveBeenCalledWith(actor, undefined, 'operations_overview');
    expect(repo.overviewCounts).toHaveBeenCalledTimes(1);
    expect(readFilter.mock.invocationCallOrder[0]).toBeLessThan(repo.overviewCounts.mock.invocationCallOrder[0]!);
    expect(result).toMatchObject({ todaysAppointments: 3, clinicOccupancy: 33.3, queueLength: 4 });
  });

  it('runs no count when the caller is refused', async () => {
    const { service, repo } = setup(vi.fn().mockRejectedValue(AppException.forbidden()));
    await expect(service.build(actor)).rejects.toBeInstanceOf(AppException);
    expect(repo.overviewCounts).not.toHaveBeenCalled();
  });
});
