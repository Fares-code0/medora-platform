/**
 * The overview is a cross-hospital aggregate: a Platform Admin's read of it
 * is audited through `HospitalOperationalAccess` (OD-07, #283), once, before
 * any count runs, and an unscoped caller is refused before any count runs.
 */

import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import type { AdminScopeService, HospitalOperationalAccess } from '../../../shared/authz';
import type { OverviewRepository } from '../repositories/overview.repository';
import { OverviewService } from './overview.service';

const actor = { id: 'u-1', role: 'admin', sessionId: 's-1' } as unknown as AuthenticatedUser;

function setup(
  readFilter: ReturnType<typeof vi.fn>,
  requirePlatform: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined),
) {
  const repo = {
    counts: vi.fn().mockResolvedValue({
      appointments: { total: 3, completed: 1, cancelled: 0, patients: 3, doctors: 1 },
      byHour: [{ hour: 9, n: 3 }],
      waiting: { n: 2, averageMinutes: 12.4 },
      queueLength: 4,
      doctors: 5,
      rooms: { total: 6, occupied: 2 },
    }),
  };
  const service = new OverviewService(
    repo as unknown as OverviewRepository,
    { readFilter } as unknown as HospitalOperationalAccess,
    { requirePlatform } as unknown as AdminScopeService,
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
    expect(repo.counts).toHaveBeenCalledTimes(1);
    expect(readFilter.mock.invocationCallOrder[0]).toBeLessThan(repo.counts.mock.invocationCallOrder[0]!);
    expect(result).toMatchObject({
      todaysAppointments: 3,
      clinicOccupancy: 33.3,
      doctorUtilization: 20,
      averageWaitingMinutes: 12,
      queueLength: 4,
      hourlyActivity: Array.from({ length: 24 }, (_, hour) => (hour === 9 ? 3 : 0)),
    });
  });

  it('refuses an administrator who is not a Platform Admin before it audits or counts', async () => {
    const readFilter = vi.fn().mockResolvedValue({ kind: 'hospital', hospitalId: 'h-1' });
    const { service, repo } = setup(readFilter, vi.fn().mockRejectedValue(AppException.forbidden()));
    await expect(service.build(actor)).rejects.toBeInstanceOf(AppException);
    expect(readFilter).not.toHaveBeenCalled();
    expect(repo.counts).not.toHaveBeenCalled();
  });

  it('runs no count when the caller is refused', async () => {
    const { service, repo } = setup(vi.fn().mockRejectedValue(AppException.forbidden()));
    await expect(service.build(actor)).rejects.toBeInstanceOf(AppException);
    expect(repo.counts).not.toHaveBeenCalled();
  });
});
