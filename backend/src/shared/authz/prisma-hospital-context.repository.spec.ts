import { describe, expect, it, vi } from 'vitest';

import type { PrismaService } from '../database';
import type { DoctorEmploymentFacts, DoctorStaffing } from './doctor-staffing';
import { contextHospitalsOf, PrismaHospitalContextRepository } from './prisma-hospital-context.repository';

describe('PrismaHospitalContextRepository', () => {
  it('loads one active doctor employment and its hospital display name', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([{ hospitalId: 'hospital-a', hospital: { name: 'North Hospital' } }]);
    const prisma = {
      db: { doctorEmployment: { findMany } },
    } as unknown as PrismaService;
    const repository = new PrismaHospitalContextRepository(prisma);

    await expect(repository.activeDoctorEmploymentHospitals('user-1')).resolves.toEqual([
      { id: 'hospital-a', name: 'North Hospital' },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        endedAt: null,
        // F4 (#22): suspended or soft-deleted doctor profiles never resolve.
        doctor: {
          is: { userId: 'user-1', deletedAt: null, practiceStatus: { in: ['ACTIVE', 'VACATION'] } },
        },
        hospital: { is: { status: 'ACTIVE', deletedAt: null } },
      },
      select: { hospitalId: true, hospital: { select: { name: true } } },
      take: 2,
    });
  });

  it('selects active hospital-admin assignments with distinct hospital ids', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValue([{ hospitalId: 'hospital-a', hospital: { name: 'North Hospital' } }]);
    const prisma = {
      db: { hospitalRoleAssignment: { findMany } },
    } as unknown as PrismaService;
    const repository = new PrismaHospitalContextRepository(prisma);

    await expect(repository.activeHospitalAdminHospitals('user-1')).resolves.toEqual([
      { id: 'hospital-a', name: 'North Hospital' },
    ]);
    expect(findMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        revokedAt: null,
        role: { is: { code: 'admin' } },
        hospital: { is: { status: 'ACTIVE', deletedAt: null } },
      },
      select: { hospitalId: true, hospital: { select: { name: true } } },
      distinct: ['hospitalId'],
    });
  });

  it('decides the same from the guard’s staffing read, whatever the employment’s age (#175)', () => {
    const employment = (over: Partial<DoctorEmploymentFacts>): DoctorEmploymentFacts => ({
      endedAt: null,
      recent: true,
      hospitalId: 'hospital-a',
      hospital: { name: 'North Hospital', status: 'ACTIVE', deletedAt: null },
      ...over,
    });
    const doctor = (over: Partial<DoctorStaffing>): DoctorStaffing => ({
      deletedAt: null,
      verificationStatus: 'VERIFIED',
      practiceStatus: 'ACTIVE',
      employments: [employment({})],
      ...over,
    });
    const north = [{ id: 'hospital-a', name: 'North Hospital' }];
    const past = new Date(0);

    // An open employment older than two ended ones still counts.
    const ended = employment({ endedAt: past, hospitalId: 'hospital-b' });
    expect(contextHospitalsOf(doctor({ employments: [ended, ended, employment({ recent: false })] }))).toEqual(north);
    // An unverified doctor keeps the displayed hospital; reach is decided elsewhere.
    expect(contextHospitalsOf(doctor({ verificationStatus: 'PENDING' }))).toEqual(north);
    // Two are returned, so the caller can see the ambiguity.
    expect(contextHospitalsOf(doctor({ employments: [employment({}), employment({}), employment({})] }))).toHaveLength(2);

    expect(contextHospitalsOf(null)).toEqual([]);
    expect(contextHospitalsOf(doctor({ deletedAt: past }))).toEqual([]);
    expect(contextHospitalsOf(doctor({ practiceStatus: 'SUSPENDED' }))).toEqual([]);
    expect(contextHospitalsOf(doctor({ employments: [ended] }))).toEqual([]);
    for (const hospital of [
      { name: 'x', status: 'SUSPENDED', deletedAt: null },
      { name: 'x', status: 'ACTIVE', deletedAt: past },
    ]) {
      expect(contextHospitalsOf(doctor({ employments: [employment({ hospital })] }))).toEqual([]);
    }
  });
});
