import { Controller, Get } from '@nestjs/common';

import { Authenticated, NotPhi } from '../../../shared/authz';
import {
  PatientDepartmentRepository,
  type PatientDepartment,
} from '../repositories/patient-department.repository';

/**
 * `GET /patient/departments` — contract §3.4 P3.4, the department filter
 * chips for `GET /patient/doctors?departmentId=`.
 *
 * Authorized exactly as `GET /patient/specialties`
 * (`patient-doctor.controller.ts`): `@Authenticated()` because a patient
 * holds no capability (ADR-030 §6) and every patient sees the same
 * catalogue, and authenticated rather than public because a public
 * directory waits on rate limiting (DR-09).
 */
@Authenticated()
@Controller('patient')
export class PatientDepartmentController {
  constructor(private readonly departments: PatientDepartmentRepository) {}

  @NotPhi('department catalogue')
  @Get('departments')
  list(): Promise<readonly PatientDepartment[]> {
    return this.departments.listActive();
  }
}
