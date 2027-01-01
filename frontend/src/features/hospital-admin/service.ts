import { hospitalAdminService as http } from './http/hospital-admin-service';

/**
 * The hospital administration seam — the only module the feature's screens
 * and queries import (`docs/handoff/auth-seam.md` §1, rule 3).
 *
 * One adapter, the live one, on purpose: there is no hospital-tier data in
 * the demo backend to stand in for, and a fixture would be invented hospital
 * configuration shown as real. A demo build never routes an administrator
 * here (`useAdminScope` answers the platform tier there), so nothing needs a
 * mock to render.
 */
export const hospitalAdminService = http;
export type { HospitalAdminService } from './http/hospital-admin-service';

/** The hospital-tier staffing routes (#120 Part B), live only for the same reason. */
export { hospitalStaffingService } from './http/staffing-service';
export type { HospitalStaffingService } from './http/staffing-service';

/** The hospital's insurance coverage (#120, OD-14), live only for the same reason. */
export { hospitalInsuranceService } from './http/insurance-service';
export type { HospitalInsuranceService } from './http/insurance-service';

/** The record issues reported in this hospital, live only for the same reason. */
export { hospitalRecordIssuesService } from './http/record-issues-service';
export type { HospitalRecordIssuesService } from './http/record-issues-service';

/** The doctors who treat a patient at this hospital, live only for the same reason. */
export { hospitalTreatingDoctorsService } from './http/treating-doctors-service';
export type { HospitalTreatingDoctorsService } from './http/treating-doctors-service';
