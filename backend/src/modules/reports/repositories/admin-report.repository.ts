/**
 * The administrator report aggregates (#289; ADR-061 §9 D8, D9).
 *
 * Every statement returns counts: one row per bucket, department or doctor,
 * never one per appointment or patient. A report is five statements in one
 * REPEATABLE READ transaction, so its figures describe the same instant and
 * it holds a single pooled connection.
 *
 * What the figures count:
 *
 * - **Appointments** by `starts_at`, soft-deleted rows excluded, whatever the
 *   state of the patient or doctor row since. `rescheduled` is a live booking
 *   at its new time (ADR-049), so a moved appointment counts once.
 * - **A hospital** is `appointments.hospital_id`. A legacy row without one is
 *   in no hospital's report; the platform report counts it.
 * - **A doctor** is the one the appointment belongs to now: a reassigned
 *   appointment counts for the receiving doctor only.
 * - **A department** is the catalogue department (`department_id`), the one
 *   every booking path writes; `hospital_department_id` is not written yet.
 * - **A hospital's patients** are its Hospital Medical Records (one per patient
 *   and hospital, by unique key), registered when the record was opened there.
 *   **The platform's** are the `patients` rows, one per person however many
 *   hospitals they use, registered at `registered_at`. A removed
 *   (soft-deleted) patient is in neither.
 */

import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import { PrismaService, runAsSystem } from '../../../shared/database';

/** The most departments or doctors one report lists; `totalItems` says how many there are. */
export const ADMIN_REPORT_LIST_CAP = 100;

const ONE_SNAPSHOT = { isolationLevel: 'RepeatableRead' } as const;

export interface AdminReportWindow {
  /** `YYYY-MM-DD`, both included, read as days of `timeZone`. */
  readonly from: string;
  readonly to: string;
  readonly timeZone: string;
  readonly bucket: 'day' | 'month';
  /** The report's clock: an appointment starting before it has started. */
  readonly now: Date;
}

export interface AppointmentCounts {
  readonly total: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly noShow: number;
  readonly started: number;
  /** No-shows among `started`: one can be recorded earlier on the same day. */
  readonly startedNoShow: number;
}

export type BucketCounts = AppointmentCounts & { readonly bucket: string };
export type DepartmentCounts = AppointmentCounts & { readonly department: string | null; readonly totalItems: number };

export interface DoctorCounts {
  readonly doctorId: string;
  readonly doctorName: string;
  readonly appointments: number;
  readonly completed: number;
  readonly totalItems: number;
}

export interface AdminReportCounts {
  readonly patients: number;
  readonly registrations: readonly { readonly bucket: string; readonly n: number }[];
  readonly appointments: readonly BucketCounts[];
  readonly departments: readonly DepartmentCounts[];
}

/** `column` in [from 00:00, the day after `to` 00:00) of the window's zone. */
function within(column: Prisma.Sql, window: AdminReportWindow): Prisma.Sql {
  return Prisma.sql`${column} >= (${window.from}::date::timestamp AT TIME ZONE ${window.timeZone})
    AND ${column} < ((${window.to}::date + 1)::timestamp AT TIME ZONE ${window.timeZone})`;
}

function bucketOf(column: Prisma.Sql, window: AdminReportWindow): Prisma.Sql {
  const format = window.bucket === 'month' ? 'YYYY-MM' : 'YYYY-MM-DD';
  return Prisma.sql`to_char(${column} AT TIME ZONE ${window.timeZone}, ${format})`;
}

const STARTS_AT = Prisma.sql`a.starts_at`;

function counts(window: AdminReportWindow): Prisma.Sql {
  return Prisma.sql`count(*)::int AS total,
    count(*) FILTER (WHERE a.status = 'completed')::int AS completed,
    count(*) FILTER (WHERE a.status = 'cancelled')::int AS cancelled,
    count(*) FILTER (WHERE a.status = 'no-show')::int AS "noShow",
    count(*) FILTER (WHERE a.starts_at < ${window.now})::int AS started,
    count(*) FILTER (WHERE a.status = 'no-show' AND a.starts_at < ${window.now})::int AS "startedNoShow"`;
}

/** The appointments a report is about: one hospital's, or every one (`null`). */
function appointmentsIn(hospitalId: string | null, window: AdminReportWindow): Prisma.Sql {
  const hospital = hospitalId === null ? Prisma.empty : Prisma.sql`AND a.hospital_id = ${hospitalId}::uuid`;
  return Prisma.sql`a.deleted_at IS NULL ${hospital} AND ${within(STARTS_AT, window)}`;
}

@Injectable()
export class AdminReportRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The stored zone of the caller's own hospital. */
  async hospitalTimezone(hospitalId: string): Promise<string | null> {
    const row = await this.prisma.db.hospital.findUnique({
      where: { id: hospitalId },
      select: { timezone: true },
    });
    return row?.timezone ?? null;
  }

  /** One hospital's report, under the caller's own tenant context. */
  async forHospital(
    hospitalId: string,
    window: AdminReportWindow,
  ): Promise<AdminReportCounts & { readonly doctors: readonly DoctorCounts[] }> {
    const db = this.prisma.db;
    const records = Prisma.sql`hospital_medical_records h
        JOIN patients p ON p.id = h.patient_id AND p.deleted_at IS NULL
       WHERE h.hospital_id = ${hospitalId}::uuid`;
    const openedAt = Prisma.sql`h.created_at`;

    const [patients, registrations, appointments, departments, doctors] = await db.$transaction(
      [
        db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM ${records}`,
        db.$queryRaw<{ bucket: string; n: number }[]>`
          SELECT ${bucketOf(openedAt, window)} AS bucket, count(*)::int AS n
            FROM ${records} AND ${within(openedAt, window)}
           GROUP BY 1`,
        db.$queryRaw<BucketCounts[]>(this.byBucket(hospitalId, window)),
        db.$queryRaw<DepartmentCounts[]>(this.byDepartment(hospitalId, window)),
        db.$queryRaw<DoctorCounts[]>`
          SELECT g.doctor_id AS "doctorId", d.full_name AS "doctorName", g.appointments, g.completed,
                 count(*) OVER ()::int AS "totalItems"
            FROM (SELECT a.doctor_id, count(*)::int AS appointments,
                         count(*) FILTER (WHERE a.status = 'completed')::int AS completed
                    FROM appointments a
                   WHERE ${appointmentsIn(hospitalId, window)}
                   GROUP BY a.doctor_id) g
            JOIN doctors d ON d.id = g.doctor_id
           ORDER BY g.appointments DESC, d.full_name, g.doctor_id
           LIMIT ${ADMIN_REPORT_LIST_CAP}`,
      ],
      ONE_SNAPSHOT,
    );

    return { patients: patients[0]?.n ?? 0, registrations, appointments, departments, doctors };
  }

  /**
   * The platform-wide report. Read under `system` scope (a reviewed call site,
   * F-15), as the doctor directory's counts are: Row-Level Security gives a
   * Platform Admin no patient or appointment row to count. Only numbers and
   * catalogue department names leave here, and nothing is grouped by hospital,
   * doctor or patient. The caller must already have established, and audited,
   * the Platform Admin read; this does not check.
   */
  async forPlatform(window: AdminReportWindow): Promise<AdminReportCounts & { readonly activeDoctors: number }> {
    const db = this.prisma.db;
    const registeredAt = Prisma.sql`p.registered_at`;

    const [patients, registrations, appointments, departments, doctors] = await runAsSystem(
      async () =>
        await db.$transaction(
          [
            db.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM patients p WHERE p.deleted_at IS NULL`,
            db.$queryRaw<{ bucket: string; n: number }[]>`
              SELECT ${bucketOf(registeredAt, window)} AS bucket, count(*)::int AS n
                FROM patients p
               WHERE p.deleted_at IS NULL AND ${within(registeredAt, window)}
               GROUP BY 1`,
            db.$queryRaw<BucketCounts[]>(this.byBucket(null, window)),
            db.$queryRaw<DepartmentCounts[]>(this.byDepartment(null, window)),
            db.$queryRaw<{ n: number }[]>`
              SELECT count(DISTINCT a.doctor_id)::int AS n
                FROM appointments a
               WHERE ${appointmentsIn(null, window)}`,
          ],
          ONE_SNAPSHOT,
        ),
    );

    return {
      patients: patients[0]?.n ?? 0,
      registrations,
      appointments,
      departments,
      activeDoctors: doctors[0]?.n ?? 0,
    };
  }

  private byBucket(hospitalId: string | null, window: AdminReportWindow): Prisma.Sql {
    return Prisma.sql`
      SELECT ${bucketOf(STARTS_AT, window)} AS bucket, ${counts(window)}
        FROM appointments a
       WHERE ${appointmentsIn(hospitalId, window)}
       GROUP BY 1`;
  }

  private byDepartment(hospitalId: string | null, window: AdminReportWindow): Prisma.Sql {
    return Prisma.sql`
      SELECT d.name AS department, g.total, g.completed, g.cancelled, g."noShow", g.started, g."startedNoShow",
             count(*) OVER ()::int AS "totalItems"
        FROM (SELECT a.department_id, ${counts(window)}
                FROM appointments a
               WHERE ${appointmentsIn(hospitalId, window)}
               GROUP BY a.department_id) g
        LEFT JOIN departments d ON d.id = g.department_id
       ORDER BY g.total DESC, d.name NULLS LAST
       LIMIT ${ADMIN_REPORT_LIST_CAP}`;
  }
}
