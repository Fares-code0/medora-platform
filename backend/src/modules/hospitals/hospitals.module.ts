import { Module } from '@nestjs/common';

import { OutboxKernelModule } from '../../shared/outbox';

import { HospitalAdminController } from './controllers/hospital-admin.controller';
import { HospitalStaffingController } from './controllers/hospital-staffing.controller';
import { InsuranceAdminController } from './controllers/insurance-admin.controller';
import { PatientHospitalController } from './controllers/patient-hospital.controller';
import { HospitalAdminRepository } from './repositories/hospital-admin.repository';
import { HospitalStaffingRepository } from './repositories/hospital-staffing.repository';
import { InsuranceAdminRepository } from './repositories/insurance-admin.repository';
import { PatientHospitalRepository } from './repositories/patient-hospital.repository';
import { HospitalAdminService } from './services/hospital-admin.service';
import { HospitalStaffingService } from './services/hospital-staffing.service';
import { InsuranceAdminService } from './services/insurance-admin.service';
import { PatientHospitalService } from './services/patient-hospital.service';

/**
 * Hospital staffing and administrative scope (multi-hospital §2.2–§2.6):
 * employments, staff affiliations, transfers, Hospital Admin assignments and
 * Platform Admin grants; hospital, clinic, location and department
 * administration (ADM-01) and insurance configuration (ADM-03); and the
 * patient-facing hospital directory (ADR-050).
 */
@Module({
  imports: [OutboxKernelModule],
  controllers: [
    HospitalStaffingController,
    HospitalAdminController,
    InsuranceAdminController,
    PatientHospitalController,
  ],
  providers: [
    HospitalStaffingRepository,
    HospitalStaffingService,
    HospitalAdminRepository,
    HospitalAdminService,
    InsuranceAdminRepository,
    InsuranceAdminService,
    PatientHospitalRepository,
    PatientHospitalService,
  ],
})
export class HospitalsModule {}
