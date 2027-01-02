/**
 * The analytics aggregates (RM M21.1 — API §12.1).
 *
 * ## Doctor scope is a predicate on every query, not a filter afterwards
 *
 * API §12's own header is "Doctor scope = own data only". Every method
 * here takes the `doctors.id` behind the caller's account and puts it in
 * the `where`, so a colleague's practice is never loaded. A snapshot
 * assembled from clinic-wide rows and trimmed later is one refactor away
 * from showing a doctor someone else's numbers.
 *
 * ## Counting is done in the database
 *
 * Every figure is a `groupBy`, a `count` or a SQL `GROUP BY` returning one
 * row per bucket (#273): weekday, weekday x time block, day or month, age
 * band. No method loads the rows it counts. Before #273 the weekday chart,
 * the heatmap, both trends and the messages chart loaded every appointment
 * (or message) in the window and counted in TypeScript, and the patient KPI
 * and the age chart loaded a row per patient. The SQL keeps their exact
 * meaning: UTC days and hours (`AT TIME ZONE 'UTC'`), Monday-first weekdays,
 * the 0-8 / 9-11 / 12-16 / 17-23 blocks, first visit per patient, the
 * 365.25-day age, and the soft-delete filters the client extension applied.
 *
 * ## Demographic filters reach through the patient
 *
 * `gender` and `ageBand` are `ReportFilters` fields, and they filter the
 * *patients* a row is about — so they are expressed as a nested `patient`
 * predicate rather than applied to the aggregate. An age band is a date
 * window on `date_of_birth`, computed from the report's own clock so a
 * report run twice on either side of a birthday does not disagree with
 * itself for a reason nobody can see.
 */

import { Injectable } from '@nestjs/common';

import type { ClinicalEmployment } from '../../../shared/authz';

import { Prisma, type Gender } from '../../../generated/prisma/client';
import { criticalNotSeen, PrismaService } from '../../../shared/database';

export interface Window {
  readonly from: Date;
  readonly to: Date;
}

export interface Demographics {
  readonly gender: 'all' | 'female' | 'male';
  readonly ageBand: 'all' | '0-17' | '18-39' | '40-64' | '65+';
}

export interface LabelledCount {
  readonly label: string;
  readonly value: number;
}

/** Inclusive-of-band birth-date window, or null for "all". */
function birthWindow(band: Demographics['ageBand'], now: Date): { gt?: Date; lte?: Date } | null {
  if (band === 'all') return null;

  const atAge = (years: number): Date =>
    new Date(Date.UTC(now.getUTCFullYear() - years, now.getUTCMonth(), now.getUTCDate()));

  switch (band) {
    // Someone aged 0–17 was born after their 18th birthday would have
    // been; the bound is exclusive at the older end for that reason, so a
    // birthday today counts in the older band only.
    case '0-17':
      return { gt: atAge(18) };
    case '18-39':
      return { gt: atAge(40), lte: atAge(18) };
    case '40-64':
      return { gt: atAge(65), lte: atAge(40) };
    case '65+':
      return { lte: atAge(65) };
  }
}

export function patientWhere(demographics: Demographics, now: Date): Prisma.PatientWhereInput | undefined {
  const birth = birthWindow(demographics.ageBand, now);
  const gender =
    demographics.gender === 'all' ? undefined : (demographics.gender.toUpperCase() as Gender);

  if (birth === null && gender === undefined) return undefined;

  return {
    ...(gender === undefined ? {} : { gender }),
    ...(birth === null ? {} : { dateOfBirth: birth }),
  };
}

/**
 * `appointmentWhere` as SQL, for the aggregates Prisma's `groupBy` cannot
 * express (`date_trunc`, `extract`). Same predicates: the doctor's own book at
 * the active hospital, not deleted, `starts_at` in [from, to), and the
 * demographic filter as a condition on the appointment's patient (a required
 * relation, so EXISTS matches Prisma's nested filter). Dates are passed as
 * `YYYY-MM-DD` and cast, so the session time zone cannot shift them.
 */
function appointmentFilterSql(
  doctor: ClinicalEmployment,
  window: Window,
  demographics: Demographics,
  now: Date,
): Prisma.Sql {
  const birth = birthWindow(demographics.ageBand, now);
  const gender = demographics.gender === 'all' ? undefined : demographics.gender;
  const day = (at: Date) => at.toISOString().slice(0, 10);
  const patient =
    birth === null && gender === undefined
      ? Prisma.empty
      : Prisma.sql`AND EXISTS (SELECT 1 FROM patients p WHERE p.id = a.patient_id
          ${gender === undefined ? Prisma.empty : Prisma.sql`AND p.gender = ${gender}::gender`}
          ${birth?.gt === undefined ? Prisma.empty : Prisma.sql`AND p.date_of_birth > ${day(birth.gt)}::date`}
          ${birth?.lte === undefined ? Prisma.empty : Prisma.sql`AND p.date_of_birth <= ${day(birth.lte)}::date`})`;
  return Prisma.sql`a.doctor_id = ${doctor.doctorId}::uuid
    AND a.hospital_id = ${doctor.hospitalId}::uuid
    AND a.deleted_at IS NULL
    AND a.starts_at >= ${window.from} AND a.starts_at < ${window.to}
    ${patient}`;
}

/** A trend bucket: by day, or by month beyond 62 days (see `seriesFromCounts`). */
function trendUnit(window: Window): { readonly unit: 'day' | 'month'; readonly format: string } {
  const days = Math.ceil((window.to.getTime() - window.from.getTime()) / 86_400_000);
  return days > 62 ? { unit: 'month', format: 'YYYY-MM' } : { unit: 'day', format: 'YYYY-MM-DD' };
}

/** Monday-first, matching the weekday axis the charts render. */
export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** The heatmap's four blocks of the working day. */
export const TIME_BLOCKS = ['Early', 'Morning', 'Afternoon', 'Evening'] as const;

@Injectable()
export class SnapshotRepository {
  constructor(private readonly prisma: PrismaService) {}

  /* ── Counts, for the KPI band and its deltas ─────────────────── */

  appointmentCount(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<number> {
    return this.prisma.db.appointment.count({
      where: this.appointmentWhere(doctor, window, demographics, now),
    });
  }

  /**
   * Distinct patients this doctor saw in the window.
   *
   * Distinct, not appointment count: a patient with three visits is one
   * patient, and a KPI headed "Patients" that counted visits would
   * double the practice's size in a busy month.
   */
  async patientCount(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<number> {
    const [row] = await this.prisma.db.$queryRaw<{ n: number }[]>`
      SELECT count(DISTINCT a.patient_id)::int AS n
        FROM appointments a
       WHERE ${appointmentFilterSql(doctor, window, demographics, now)}`;
    return row?.n ?? 0;
  }

  labOrderCount(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<number> {
    const patient = patientWhere(demographics, now);

    return this.prisma.db.labOrder.count({
      where: {
        orderedBy: doctor.doctorId,
        hospitalId: doctor.hospitalId,
        deletedAt: null,
        requestedAt: { gte: window.from, lt: window.to },
        ...(patient === undefined ? {} : { patient }),
      },
    });
  }

  prescriptionCount(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<number> {
    const patient = patientWhere(demographics, now);

    return this.prisma.db.prescription.count({
      where: {
        prescribingDoctorId: doctor.doctorId,
        hospitalId: doctor.hospitalId,
        deletedAt: null,
        createdAt: { gte: window.from, lt: window.to },
        ...(patient === undefined ? {} : { patient }),
      },
    });
  }

  /* ── Series ──────────────────────────────────────────────────── */

  /**
   * Appointments per UTC weekday (0 = Monday) x time block (0-8, 9-11, 12-16,
   * 17-23 UTC hours): at most 28 rows, whatever the window holds.
   */
  private weekdayBlockGrid(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<{ day: number; block: number; n: number }[]> {
    return this.prisma.db.$queryRaw<{ day: number; block: number; n: number }[]>`
      SELECT extract(isodow FROM a.starts_at AT TIME ZONE 'UTC')::int - 1 AS day,
             CASE WHEN extract(hour FROM a.starts_at AT TIME ZONE 'UTC') < 9 THEN 0
                  WHEN extract(hour FROM a.starts_at AT TIME ZONE 'UTC') < 12 THEN 1
                  WHEN extract(hour FROM a.starts_at AT TIME ZONE 'UTC') < 17 THEN 2
                  ELSE 3 END AS block,
             count(*)::int AS n
        FROM appointments a
       WHERE ${appointmentFilterSql(doctor, window, demographics, now)}
       GROUP BY 1, 2`;
  }

  /** Appointments per weekday, Monday first. */
  async appointmentsByWeekday(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly number[]> {
    const counts = new Array<number>(7).fill(0);
    for (const row of await this.weekdayBlockGrid(doctor, window, demographics, now)) {
      counts[row.day] = (counts[row.day] ?? 0) + row.n;
    }
    return counts;
  }

  /**
   * Appointments per weekday × time block — the activity heatmap.
   *
   * The same 28-cell grid query the weekday chart sums.
   */
  async activityHeatmap(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<{ cells: number[][]; max: number }> {
    const cells = WEEKDAYS.map(() => new Array<number>(TIME_BLOCKS.length).fill(0));
    let max = 0;
    for (const row of await this.weekdayBlockGrid(doctor, window, demographics, now)) {
      cells[row.day]![row.block] = row.n;
      if (row.n > max) max = row.n;
    }
    return { cells, max };
  }

  /** A daily (or monthly) series across the window — the trend line. */
  async appointmentTrend(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly LabelledCount[]> {
    const { unit, format } = trendUnit(window);
    const rows = await this.prisma.db.$queryRaw<{ bucket: string; n: number }[]>`
      SELECT to_char(date_trunc(${unit}, a.starts_at AT TIME ZONE 'UTC'), ${format}) AS bucket, count(*)::int AS n
        FROM appointments a
       WHERE ${appointmentFilterSql(doctor, window, demographics, now)}
       GROUP BY 1`;
    return seriesFromCounts(rows, window);
  }

  async patientTrend(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly LabelledCount[]> {
    // First visit per patient in the window, so the trend counts people
    // arriving rather than appointments happening.
    const { unit, format } = trendUnit(window);
    const rows = await this.prisma.db.$queryRaw<{ bucket: string; n: number }[]>`
      SELECT to_char(date_trunc(${unit}, f.first_at AT TIME ZONE 'UTC'), ${format}) AS bucket, count(*)::int AS n
        FROM (SELECT min(a.starts_at) AS first_at
                FROM appointments a
               WHERE ${appointmentFilterSql(doctor, window, demographics, now)}
               GROUP BY a.patient_id) f
       GROUP BY 1`;
    return seriesFromCounts(rows, window);
  }

  /** Patients per department, from the appointments that name one. */
  async patientsByDepartment(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly LabelledCount[]> {
    const grouped = await this.prisma.db.appointment.groupBy({
      by: ['departmentId'],
      where: {
        ...this.appointmentWhere(doctor, window, demographics, now),
        departmentId: { not: null },
      },
      _count: { _all: true },
    });

    if (grouped.length === 0) return [];

    const ids = grouped.map((row) => row.departmentId).filter((id): id is string => id !== null);
    const names = await this.prisma.db.department.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    const nameById = new Map(names.map((row) => [row.id, row.name]));

    return grouped
      .map((row) => ({
        label:
          row.departmentId === null ? 'Unassigned' : (nameById.get(row.departmentId) ?? 'Unknown'),
        value: row._count._all,
      }))
      .sort((a, b) => b.value - a.value);
  }

  /** Lab orders by status — the donut. */
  async labStatusSplit(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly LabelledCount[]> {
    const patient = patientWhere(demographics, now);

    const grouped = await this.prisma.db.labOrder.groupBy({
      by: ['status'],
      where: {
        orderedBy: doctor.doctorId,
        hospitalId: doctor.hospitalId,
        deletedAt: null,
        requestedAt: { gte: window.from, lt: window.to },
        ...(patient === undefined ? {} : { patient }),
      },
      _count: { _all: true },
    });

    return grouped.map((row) => ({
      label: String(row.status).toLowerCase(),
      value: row._count._all,
    }));
  }

  /** Critical, unreviewed results — the insight and the laboratory KPI. */
  async criticalPending(doctor: ClinicalEmployment): Promise<number> {
    return this.prisma.db.labOrder.count({
      where: {
        orderedBy: doctor.doctorId,
        hospitalId: doctor.hospitalId,
        deletedAt: null,
        ...(await criticalNotSeen(this.prisma, doctor.doctorId)),
      },
    });
  }

  /** The patients' age distribution, bucketed into the four bands. */
  async ageDistribution(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly LabelledCount[]> {
    // Distinct patients in the window, by the age they are at `now`: whole
    // years of 365.25 days from their date of birth (midnight UTC). A patient
    // whom the doctor's hospital removed is not counted.
    const rows = await this.prisma.db.$queryRaw<{ band: string; n: number }[]>`
      SELECT CASE WHEN age < 18 THEN '0-17' WHEN age < 40 THEN '18-39' WHEN age < 65 THEN '40-64' ELSE '65+' END AS band,
             count(*)::int AS n
        FROM (SELECT floor(extract(epoch FROM (${now}::timestamptz - (p.date_of_birth::timestamp AT TIME ZONE 'UTC')))
                           / (365.25 * 86400)) AS age
                FROM patients p
               WHERE p.deleted_at IS NULL
                 AND EXISTS (SELECT 1 FROM hospital_medical_records h
                              WHERE h.patient_id = p.id AND h.hospital_id = ${doctor.hospitalId}::uuid
                                AND h.deleted_at IS NULL)
                 AND p.id IN (SELECT a.patient_id FROM appointments a
                               WHERE ${appointmentFilterSql(doctor, window, demographics, now)})) ages
       GROUP BY 1`;
    const byBand = new Map(rows.map((row) => [row.band, row.n]));
    return ['0-17', '18-39', '40-64', '65+'].map((label) => ({ label, value: byBand.get(label) ?? 0 }));
  }

  /** Medical records by visit type — a varchar vocabulary, not the FK. */
  async recordsByType(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Promise<readonly LabelledCount[]> {
    const patient = patientWhere(demographics, now);

    const grouped = await this.prisma.db.medicalRecord.groupBy({
      by: ['visitType'],
      where: {
        doctorId: doctor.doctorId,
        hospitalId: doctor.hospitalId,
        deletedAt: null,
        createdAt: { gte: window.from, lt: window.to },
        ...(patient === undefined ? {} : { patient }),
      },
      _count: { _all: true },
    });

    return grouped
      .map((row) => ({ label: row.visitType, value: row._count._all }))
      .sort((a, b) => b.value - a.value);
  }

  /**
   * Prescriptions by medication — the pharmacy bar.
   *
   * `medication_id` is on `prescriptions` itself: this schema has no
   * line-item table, one prescription is one medication, so the group is
   * over the prescription rather than over items of it.
   */
  async prescriptionsByMedication(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
    limit: number,
  ): Promise<readonly LabelledCount[]> {
    const patient = patientWhere(demographics, now);

    const grouped = await this.prisma.db.prescription.groupBy({
      by: ['medicationId'],
      where: {
        prescribingDoctorId: doctor.doctorId,
        hospitalId: doctor.hospitalId,
        deletedAt: null,
        createdAt: { gte: window.from, lt: window.to },
        ...(patient === undefined ? {} : { patient }),
      },
      _count: { _all: true },
      orderBy: { _count: { medicationId: 'desc' } },
      take: limit,
    });

    if (grouped.length === 0) return [];

    const names = await this.prisma.db.medication.findMany({
      where: { id: { in: grouped.map((row) => row.medicationId) } },
      select: { id: true, name: true },
    });
    const nameById = new Map(names.map((row) => [row.id, row.name]));

    return grouped.map((row) => ({
      label: nameById.get(row.medicationId) ?? 'Unknown',
      value: row._count._all,
    }));
  }

  /** Messages this user sent at the hospital where they practise now, per weekday. */
  async messagesByWeekday(
    userId: string,
    { hospitalId }: ClinicalEmployment,
    window: Window,
  ): Promise<readonly number[]> {
    // `messages_author_id_sent_at_idx` (#273, 20261212120000); removed
    // messages excluded, as the extension-filtered read this replaces did.
    const rows = await this.prisma.db.$queryRaw<{ day: number; n: number }[]>`
      SELECT extract(isodow FROM m.sent_at AT TIME ZONE 'UTC')::int - 1 AS day, count(*)::int AS n
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id
         AND CASE WHEN c.with_patient THEN c.hospital_id ELSE c.staff_hospital_id END = ${hospitalId}::uuid
       WHERE m.author_id = ${userId}::uuid AND m.deleted_at IS NULL
         AND m.sent_at >= ${window.from} AND m.sent_at < ${window.to}
       GROUP BY 1`;
    const counts = new Array<number>(7).fill(0);
    for (const row of rows) counts[row.day] = row.n;
    return counts;
  }

  /** AI threads by context mode — "usage by feature". */
  async aiUsageByMode(userId: string, window: Window): Promise<readonly LabelledCount[]> {
    const grouped = await this.prisma.db.aiConversation.groupBy({
      by: ['contextMode'],
      where: { ownerId: userId, deletedAt: null, createdAt: { gte: window.from, lt: window.to } },
      _count: { _all: true },
    });

    return grouped.map((row) => ({
      label: String(row.contextMode).toLowerCase(),
      value: row._count._all,
    }));
  }

  private appointmentWhere(
    doctor: ClinicalEmployment,
    window: Window,
    demographics: Demographics,
    now: Date,
  ): Prisma.AppointmentWhereInput {
    const patient = patientWhere(demographics, now);

    return {
      // The doctor's own book at the active hospital (S4); rows with no
      // hospital (#17) or another hospital's are not this practice's.
      doctorId: doctor.doctorId,
      hospitalId: doctor.hospitalId,
      deletedAt: null,
      startsAt: { gte: window.from, lt: window.to },
      ...(patient === undefined ? {} : { patient }),
    };
  }
}

/**
 * Day- (or month-) labelled points spanning the whole window, from the
 * database's per-bucket counts.
 *
 * Every day in range is present, including the empty ones: a trend line
 * that skipped quiet days would draw a straight segment across them and
 * imply activity that did not happen. Windows longer than 62 days are
 * bucketed by month instead — a year of daily points is 365 labels no
 * axis can render. Labels are UTC (`YYYY-MM-DD` / `YYYY-MM`); a count whose
 * label is not one of the window's buckets is not shown, as before.
 */
export function seriesFromCounts(
  rows: readonly { readonly bucket: string; readonly n: number }[],
  window: Window,
): readonly LabelledCount[] {
  const byMonth = trendUnit(window).unit === 'month';
  const counts = new Map<string, number>();

  const key = (at: Date): string =>
    byMonth ? at.toISOString().slice(0, 7) : at.toISOString().slice(0, 10);

  for (
    let cursor = new Date(window.from);
    cursor < window.to;
    cursor = byMonth
      ? new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))
      : new Date(cursor.getTime() + 86_400_000)
  ) {
    counts.set(key(cursor), 0);
  }

  for (const row of rows) {
    if (counts.has(row.bucket)) counts.set(row.bucket, (counts.get(row.bucket) ?? 0) + row.n);
  }

  return [...counts.entries()].map(([label, value]) => ({ label, value }));
}
