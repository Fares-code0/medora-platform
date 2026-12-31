/**
 * The figures of `GET /administration/overview` (API §18.1, #536).
 *
 * Read under `system` scope (a reviewed call site, F-15), as the platform
 * report of `admin-report.repository.ts` is: Row-Level Security gives a
 * Platform Admin no appointment, queue or waiting-room row, so in the caller's
 * own scope every figure built on them was 0 for the runtime role.
 *
 * Only numbers leave here: no id, name or time of a row, and nothing is
 * grouped by hospital, doctor or patient. The caller must already have
 * established, and audited, the Platform Admin read; this does not check.
 *
 * The statements run in one REPEATABLE READ transaction, so all figures
 * describe the same instant and the page holds one connection.
 */

import { Injectable } from '@nestjs/common';

import { PrismaService, runAsSystem } from '../../../shared/database';

export interface OverviewCounts {
  readonly appointments: {
    readonly total: number;
    readonly completed: number;
    readonly cancelled: number;
    readonly patients: number;
    readonly doctors: number;
  };
  /** Appointments by UTC hour; an hour without any is absent. */
  readonly byHour: readonly { readonly hour: number; readonly n: number }[];
  readonly waiting: { readonly n: number; readonly averageMinutes: number };
  readonly queueLength: number;
  readonly doctors: number;
  readonly rooms: { readonly total: number; readonly occupied: number };
}

@Injectable()
export class OverviewRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Appointments starting in [from, to); the waiting time is measured against `now`. */
  async counts(from: Date, to: Date, now: Date): Promise<OverviewCounts> {
    const db = this.prisma.db;

    const [appointments, byHour, waiting, queue, doctors, rooms] = await runAsSystem(
      async () =>
        await db.$transaction(
          [
            db.$queryRaw<OverviewCounts['appointments'][]>`
              SELECT count(*)::int AS total,
                     count(*) FILTER (WHERE status = 'completed')::int AS completed,
                     count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
                     count(DISTINCT patient_id)::int AS patients,
                     count(DISTINCT doctor_id)::int AS doctors
                FROM appointments
               WHERE deleted_at IS NULL AND starts_at >= ${from} AND starts_at < ${to}`,
            db.$queryRaw<{ hour: number; n: number }[]>`
              SELECT extract(hour FROM starts_at AT TIME ZONE 'UTC')::int AS hour, count(*)::int AS n
                FROM appointments
               WHERE deleted_at IS NULL AND starts_at >= ${from} AND starts_at < ${to}
               GROUP BY 1`,
            db.$queryRaw<OverviewCounts['waiting'][]>`
              SELECT count(*)::int AS n,
                     coalesce(avg(extract(epoch FROM (${now}::timestamptz - checked_in_at)) / 60), 0)::float8
                       AS "averageMinutes"
                FROM waiting_room_entries
               WHERE deleted_at IS NULL AND status = 'waiting'`,
            db.queueEntry.count(),
            db.doctor.count(),
            db.$queryRaw<OverviewCounts['rooms'][]>`
              SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'occupied')::int AS occupied
                FROM rooms
               WHERE deleted_at IS NULL`,
          ],
          { isolationLevel: 'RepeatableRead' },
        ),
    );

    return {
      // An aggregate without GROUP BY always answers one row.
      appointments: appointments[0]!,
      byHour,
      waiting: waiting[0]!,
      queueLength: queue,
      doctors,
      rooms: rooms[0]!,
    };
  }
}
