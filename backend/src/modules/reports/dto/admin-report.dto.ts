/**
 * The administrator reports on the wire (#289; ADR-061 §9 D8, D9): counts and
 * rates only. No patient row, name or identifier, and no clinical figure.
 */

export interface AdminReportRangeView {
  /** The first and last day, both included, as requested. */
  readonly from: string;
  readonly to: string;
  /** The zone the days are read in: the hospital's, or `UTC` for the platform. */
  readonly timezone: string;
  /** `day` up to 62 days, `month` beyond. */
  readonly bucket: 'day' | 'month';
}

export interface AdminReportAppointmentsView {
  /** Every appointment starting in the range, whatever its status. */
  readonly total: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly noShow: number;
  /** Those whose start time has passed: the denominator of `noShowRate`. */
  readonly started: number;
  /** The no-shows among `started`, a fraction of 1; `null` when nothing has started. */
  readonly noShowRate: number | null;
}

export interface AdminReportPatientsView {
  /** Patients on record now; does not depend on the range. */
  readonly total: number;
  /** Patients registered in the range. */
  readonly newRegistrations: number;
}

export interface AdminReportTrendPointView {
  /** `YYYY-MM-DD` or `YYYY-MM`. Every bucket of the range is present. */
  readonly bucket: string;
  readonly appointments: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly noShow: number;
  readonly newPatients: number;
}

export interface AdminReportDepartmentView extends AdminReportAppointmentsView {
  /** The catalogue department; `null` for appointments that name none. */
  readonly department: string | null;
}

export interface AdminReportDepartmentsView {
  /** The busiest first, at most 100. */
  readonly items: readonly AdminReportDepartmentView[];
  /** How many there are, listed or not. */
  readonly totalItems: number;
}

export interface AdminReportDoctorView {
  readonly doctorId: string;
  readonly doctorName: string;
  readonly appointments: number;
  readonly completed: number;
}

export interface AdminReportDoctorWorkloadView {
  /** Doctors with an appointment in the range, the busiest first, at most 100. */
  readonly items: readonly AdminReportDoctorView[];
  readonly totalItems: number;
}

export interface AdminReportPlatformWorkloadView {
  /** Doctors with an appointment in the range. */
  readonly doctorsWithAppointments: number;
  /** `null` when no doctor had one. */
  readonly averageAppointmentsPerDoctor: number | null;
}

interface AdminReportCommonView {
  readonly range: AdminReportRangeView;
  readonly generatedAt: string;
  readonly patients: AdminReportPatientsView;
  readonly appointments: AdminReportAppointmentsView;
  readonly trend: readonly AdminReportTrendPointView[];
  readonly departments: AdminReportDepartmentsView;
}

export interface HospitalReportView extends AdminReportCommonView {
  readonly doctorWorkload: AdminReportDoctorWorkloadView;
}

export interface PlatformReportView extends AdminReportCommonView {
  readonly doctorWorkload: AdminReportPlatformWorkloadView;
}
