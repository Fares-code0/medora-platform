import { Injectable } from '@nestjs/common';

import { DoctorPracticeStatus } from '../../generated/prisma/enums';
import { PrismaService } from '../database';
import { type DoctorStaffing, knownDoctorStaffing } from './doctor-staffing';
import type {
  HospitalContextHospital,
  HospitalContextRepository,
} from './hospital-context.service';

/**
 * The only hospital state that yields a context: an allow-list, not a
 * deny-list. `SUSPENDED`, `INACTIVE`, a soft-deleted row, or any status a
 * later migration adds all fail closed and read as missing context.
 */
export const ACTIVE_HOSPITAL_STATUS = 'ACTIVE';
export const ACTIVE_HOSPITAL_FILTER = {
  status: ACTIVE_HOSPITAL_STATUS,
  deletedAt: null,
} as const;

/**
 * The doctor practice states that may hold a clinical hospital context
 * (audit F4, issue #22). An allow-list for the same reason as the hospital
 * filter: `SUSPENDED`, and any state a later migration adds, fail closed.
 *
 * The owner decision on the doctor lifecycle (#18,
 * `docs/multi-hospital/OWNER_DECISIONS.md`) settles the list: a doctor on
 * vacation keeps login and clinical access, so `VACATION` is on it; a
 * suspended doctor keeps only their own profile, so `SUSPENDED` is not.
 *
 * Verification, the other half of #18 ("unverified: login, no clinical
 * access"), is deliberately not a term here: this context is also the
 * session's displayed `activeHospital`, which an unverified doctor still has.
 * Clinical access requires `VERIFIED` where it is decided — clinical reach
 * (`clinicalEmployment`), clinical standing, and the request's RLS tenant
 * scope (`TenantContextResolver`).
 */
export const CLINICAL_PRACTICE_STATUSES: readonly DoctorPracticeStatus[] = [
  DoctorPracticeStatus.ACTIVE,
  DoctorPracticeStatus.VACATION,
];

/**
 * Doctor profile filter: practice status on the allow-list and not
 * soft-deleted. `deletedAt` is explicit because the soft-delete extension
 * filters top-level reads only, not a relation filter such as
 * `doctor: { is: … }` — the employment row is the top-level model here.
 */
function clinicalDoctorFilter(): {
  deletedAt: null;
  practiceStatus: { in: DoctorPracticeStatus[] };
} {
  // A fresh array per query: Prisma's filter type is mutable.
  return { deletedAt: null, practiceStatus: { in: [...CLINICAL_PRACTICE_STATUSES] } };
}

/** `activeDoctorEmploymentHospitals`, decided from rows already read. */
export function contextHospitalsOf(doctor: DoctorStaffing | null): readonly HospitalContextHospital[] {
  if (doctor === null || doctor.deletedAt !== null) return [];
  if (!CLINICAL_PRACTICE_STATUSES.includes(doctor.practiceStatus)) return [];
  return doctor.employments
    .filter(
      ({ endedAt, hospital }) =>
        endedAt === null && hospital.status === ACTIVE_HOSPITAL_FILTER.status && hospital.deletedAt === null,
    )
    .slice(0, 2)
    .map(({ hospitalId, hospital }) => ({ id: hospitalId, name: hospital.name }));
}

@Injectable()
export class PrismaHospitalContextRepository implements HospitalContextRepository {
  constructor(private readonly prisma: PrismaService) {}

  async activeDoctorEmploymentHospitals(
    userId: string,
  ): Promise<readonly HospitalContextHospital[]> {
    // Inside the guard, the standing check has just read these rows
    // (doctor-staffing.ts): the same conditions as the query below.
    const known = knownDoctorStaffing(userId);
    if (known !== undefined) return contextHospitalsOf(await known);

    const rows = await this.prisma.db.doctorEmployment.findMany({
      where: {
        endedAt: null,
        doctor: { is: { userId, ...clinicalDoctorFilter() } },
        hospital: { is: ACTIVE_HOSPITAL_FILTER },
      },
      select: { hospitalId: true, hospital: { select: { name: true } } },
      take: 2,
    });
    return rows.map(({ hospitalId, hospital }) => ({ id: hospitalId, name: hospital.name }));
  }

  async activeHospitalAdminHospitals(userId: string): Promise<readonly HospitalContextHospital[]> {
    const rows = await this.prisma.db.hospitalRoleAssignment.findMany({
      where: {
        userId,
        revokedAt: null,
        role: { is: { code: 'admin' } },
        hospital: { is: ACTIVE_HOSPITAL_FILTER },
      },
      select: { hospitalId: true, hospital: { select: { name: true } } },
      distinct: ['hospitalId'],
    });
    return rows.map(({ hospitalId, hospital }) => ({ id: hospitalId, name: hospital.name }));
  }

  async hasActivePlatformAdminGrant(userId: string): Promise<boolean> {
    const grant = await this.prisma.db.platformAdminGrant.findFirst({
      where: { userId, revokedAt: null, user: { is: { role: { is: { code: 'admin' } } } } },
      select: { id: true },
    });
    return grant !== null;
  }
}
