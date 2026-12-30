/**
 * The administrator reports (#289; ADR-061 §9 D8, D9).
 *
 * - **Hospital Admin**: the one hospital its server-side assignment names. A
 *   Platform Admin and an administrator without a resolved scope get 403.
 * - **Platform Admin**: platform-wide totals only, with no hospital in them:
 *   D9 authorizes no cross-hospital drill-down. The read is audited like the
 *   other cross-hospital operational reads, before anything is counted.
 *
 * What each figure counts is defined in `admin-report.repository.ts`.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AdminScopeService, HospitalOperationalAccess } from '../../../shared/authz';
import type {
  AdminReportAppointmentsView,
  AdminReportTrendPointView,
  HospitalReportView,
  PlatformReportView,
} from '../dto/admin-report.dto';
import type { AdminReportQuery } from '../dto/admin-report.schema';
import {
  AdminReportRepository,
  type AdminReportCounts,
  type AdminReportWindow,
  type AppointmentCounts,
} from '../repositories/admin-report.repository';

const DAY_MS = 86_400_000;
/** The longest range drawn by day, as in the doctor trends; longer ones are by month. */
const MAX_DAILY_BUCKETS = 62;

const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function bucketUnit(from: string, to: string): 'day' | 'month' {
  return (dayMs(to) - dayMs(from)) / DAY_MS + 1 > MAX_DAILY_BUCKETS ? 'month' : 'day';
}

/** Every bucket from `from` to `to`, both included: at most 62 days, or 13 months of a 366-day range. */
export function bucketsOf(from: string, to: string, unit: 'day' | 'month'): string[] {
  const buckets: string[] = [];
  for (let at = dayMs(from); at <= dayMs(to); at += DAY_MS) {
    const bucket = new Date(at).toISOString().slice(0, unit === 'month' ? 7 : 10);
    if (buckets.at(-1) !== bucket) buckets.push(bucket);
  }
  return buckets;
}

/** The hospital's stored zone, or `UTC` when this runtime cannot use it (as elsewhere on the wire). */
function usableZone(stored: string | null): string {
  if (stored === null || stored === '') return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: stored });
    return stored;
  } catch {
    return 'UTC';
  }
}

/**
 * The same definition as `noShowRate7d` of `GET /admin/appointments/summary`:
 * the no-shows among the appointments whose start has passed. `null`, not 0, without one.
 */
function appointmentsView(counts: AppointmentCounts): AdminReportAppointmentsView {
  const { total, completed, cancelled, noShow, started, startedNoShow } = counts;
  return {
    total,
    completed,
    cancelled,
    noShow,
    started,
    noShowRate: started === 0 ? null : Math.round((startedNoShow / started) * 10_000) / 10_000,
  };
}

function sum(rows: readonly AppointmentCounts[]): AppointmentCounts {
  const total = { total: 0, completed: 0, cancelled: 0, noShow: 0, started: 0, startedNoShow: 0 };
  for (const row of rows) {
    total.total += row.total;
    total.completed += row.completed;
    total.cancelled += row.cancelled;
    total.noShow += row.noShow;
    total.started += row.started;
    total.startedNoShow += row.startedNoShow;
  }
  return total;
}

@Injectable()
export class AdminReportService {
  constructor(
    private readonly reports: AdminReportRepository,
    private readonly scopes: AdminScopeService,
    private readonly access: HospitalOperationalAccess,
  ) {}

  async hospital(actor: AuthenticatedUser, query: AdminReportQuery, now = new Date()): Promise<HospitalReportView> {
    const hospitalId = await this.scopes.requireHospitalAdmin(actor);
    const window = this.window(query, usableZone(await this.reports.hospitalTimezone(hospitalId)), now);
    const counts = await this.reports.forHospital(hospitalId, window);

    return {
      ...this.common(window, counts),
      doctorWorkload: {
        items: counts.doctors.map(({ doctorId, doctorName, appointments, completed }) => ({
          doctorId,
          doctorName,
          appointments,
          completed,
        })),
        totalItems: counts.doctors[0]?.totalItems ?? 0,
      },
    };
  }

  async platform(actor: AuthenticatedUser, query: AdminReportQuery, now = new Date()): Promise<PlatformReportView> {
    await this.scopes.requirePlatform(actor);
    await this.access.auditPlatformRead(actor, null, 'operations_report');

    const window = this.window(query, 'UTC', now);
    const counts = await this.reports.forPlatform(window);
    const common = this.common(window, counts);

    return {
      ...common,
      doctorWorkload: {
        doctorsWithAppointments: counts.activeDoctors,
        averageAppointmentsPerDoctor:
          counts.activeDoctors === 0
            ? null
            : Math.round((common.appointments.total / counts.activeDoctors) * 100) / 100,
      },
    };
  }

  private window(query: AdminReportQuery, timeZone: string, now: Date): AdminReportWindow {
    return { from: query.from, to: query.to, timeZone, bucket: bucketUnit(query.from, query.to), now };
  }

  private common(window: AdminReportWindow, counts: AdminReportCounts) {
    const booked = new Map(counts.appointments.map((row) => [row.bucket, row]));
    const registered = new Map(counts.registrations.map((row) => [row.bucket, row.n]));
    const trend: AdminReportTrendPointView[] = bucketsOf(window.from, window.to, window.bucket).map((bucket) => {
      const row = booked.get(bucket);
      return {
        bucket,
        appointments: row?.total ?? 0,
        completed: row?.completed ?? 0,
        cancelled: row?.cancelled ?? 0,
        noShow: row?.noShow ?? 0,
        newPatients: registered.get(bucket) ?? 0,
      };
    });

    return {
      range: { from: window.from, to: window.to, timezone: window.timeZone, bucket: window.bucket },
      generatedAt: window.now.toISOString(),
      patients: {
        total: counts.patients,
        newRegistrations: counts.registrations.reduce((total, row) => total + row.n, 0),
      },
      appointments: appointmentsView(sum(counts.appointments)),
      trend,
      departments: {
        items: counts.departments.map((row) => ({ department: row.department, ...appointmentsView(row) })),
        totalItems: counts.departments[0]?.totalItems ?? 0,
      },
    };
  }
}
