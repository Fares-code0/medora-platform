import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../../../shared/database';
import { HospitalAdminRepository } from './hospital-admin.repository';

describe('HospitalAdminRepository.createHospital', () => {
  it('creates the hospital when the department catalogue is empty (#265)', async () => {
    const row = { id: 'h-1' };
    const tx = {
      hospital: { create: vi.fn().mockResolvedValue(row) },
      department: { findMany: vi.fn().mockResolvedValue([]) },
      hospitalDepartment: { createMany: vi.fn() },
    };
    const prisma = {
      $transaction: (work: (client: typeof tx) => Promise<unknown>) => work(tx),
    } as unknown as PrismaService;
    const within = vi.fn().mockResolvedValue(undefined);

    const created = await new HospitalAdminRepository(prisma).createHospital(
      { publicId: 'hsp_1', name: 'Empty catalogue' },
      within,
    );

    expect(created).toBe(row);
    expect(tx.hospitalDepartment.createMany).not.toHaveBeenCalled();
    expect(within).toHaveBeenCalledWith(tx, row, 0);
  });
});
