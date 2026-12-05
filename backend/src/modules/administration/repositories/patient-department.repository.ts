/**
 * The department filter chips behind `GET /patient/departments`
 * (`PATIENT_MOBILE_API_CONTRACT.md` §3.4 P3.4).
 *
 * `departments` is this module's table (ADR-004, M23), so its patient read
 * lives here rather than in the doctors module. The ids are the catalogue
 * department ids `GET /patient/doctors?departmentId=` filters on — not the
 * per-hospital `hospital_departments` rows `GET /patient/hospitals/:id`
 * lists.
 *
 * Mirrors `/patient/specialties`: active entries only, by name, and an
 * explicit `select` of `id` and `name` — nothing else on the row (head of
 * department, audit columns, description) reaches a patient. The catalogue
 * is not tenant data and carries no RLS policy, so no `system` scope is
 * needed.
 */

import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../shared/database';

export interface PatientDepartment {
  readonly id: string;
  readonly name: string;
}

@Injectable()
export class PatientDepartmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  listActive(): Promise<readonly PatientDepartment[]> {
    return this.prisma.db.department.findMany({
      where: { status: 'ACTIVE', deletedAt: null },
      select: { id: true, name: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
}
