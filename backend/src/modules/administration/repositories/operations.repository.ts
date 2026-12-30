/**
 * Schedule, queue, waiting room and clinic content
 * (API §18, DB §K5–K12, RM M23.3–M23.5, M23.7).
 *
 * ## The seven weekday rows are updated, never created or deleted
 *
 * `clinic_working_days` is unique on `(hospital_id, day)` (#261, D-02), so
 * each hospital has at most seven rows by construction, and the hospital-less
 * rows — the platform-wide default week — at most seven more (unique on `day`
 * among themselves). The repository offers an upsert per day and no delete —
 * M23.3's verify step asks for precisely that shape, and a schema that made it
 * possible to delete Wednesday would leave the clinic with a week that has a
 * hole in it.
 */

import { setTimeout as sleep } from 'node:timers/promises';

import { Injectable } from '@nestjs/common';

import type { Announcement, DocumentTemplate, Policy, Prisma } from '../../../generated/prisma/client';
import { Weekday, type WaitingStatus } from '../../../generated/prisma/enums';
import { PrismaService } from '../../../shared/database';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SHIFT_SELECT = { id: true, staffId: true, kind: true, days: true } as const;

/** Writes a change's audit row on the change's transaction; called only when a row changed. */
export type AuditWithin = (tx: Prisma.TransactionClient) => Promise<void>;

/** How often {@link OperationsRepository} retries an edit stamped with the millisecond it was read at. */
const VERSION_ATTEMPTS = 10;

/** Rolls back an edit whose `updated_at` would not differ from the row it replaces. */
class SameVersionError extends Error {}

/** One weekday row of a week being saved. */
export interface WorkingDayWrite {
  readonly day: Weekday;
  readonly open: boolean;
  readonly startTime: Date;
  readonly endTime: Date;
  readonly breakLabel: string | null;
}

/** Exported for the ADR-054 exposure contract test. */
export const QUEUE_SELECT = {
  id: true,
  ticket: true,
  patientId: true,
  patientName: true,
  priority: true,
  enqueuedAt: true,
  estimatedMinutes: true,
  roomId: true,
  delayed: true,
  patient: { select: { publicId: true } },
} as const;

/** Exported for the ADR-054 exposure contract test. */
export const WAITING_SELECT = {
  id: true,
  patientId: true,
  appointmentId: true,
  patientName: true,
  appointmentTime: true,
  checkedInAt: true,
  area: true,
  status: true,
  patient: { select: { publicId: true } },
} as const;

@Injectable()
export class OperationsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /* ── Working days ──────────────────────────────────────────── */

  /**
   * One week: a hospital's own rows (`hospitalId`), or the platform-wide
   * default (`null`, the hospital-less rows). Never a mix of the two.
   */
  workingDays(hospitalId: string | null) {
    return this.prisma.db.clinicWorkingDay.findMany({ where: { hospitalId }, orderBy: { day: 'asc' } });
  }

  /**
   * Writes all seven rows of one week in one transaction: a hospital's own
   * (`hospitalId`) or the platform-wide default (`null`).
   *
   * A partial week is not a state the clinic can be in — a save that
   * committed Monday through Thursday and then failed would leave the
   * schedule half-changed with no record of which half.
   *
   * Each day is updated in place and created only when that week has no row
   * for it yet. Not a native upsert: PostgreSQL cannot infer an `ON CONFLICT`
   * target here (the table has two unique keys over `day`, one partial), and
   * the default rows have no hospital for a key to match. The unique keys
   * still refuse a concurrent duplicate (`clinic_working_days_hospital_day_key`,
   * `clinic_working_days_legacy_day_key`), which the caller answers 409.
   */
  replaceWorkingWeek(hospitalId: string | null, rows: readonly WorkingDayWrite[]) {
    return this.prisma.$transaction(async (tx) => {
      for (const row of rows) {
        const { day, ...values } = row;
        const updated = await tx.clinicWorkingDay.updateMany({ where: { hospitalId, day }, data: values });
        if (updated.count === 0) await tx.clinicWorkingDay.create({ data: { ...row, hospitalId } });
      }
    });
  }

  /* ── Holidays ──────────────────────────────────────────────── */

  /** `null` is a Platform Admin's unfiltered read: every hospital's rows and the legacy ones. */
  holidays(hospitalId: string | null) {
    return this.prisma.db.holiday.findMany({
      where: hospitalId === null ? {} : { hospitalId },
      orderBy: { date: 'asc' },
    });
  }

  createHoliday(data: Prisma.HolidayUncheckedCreateInput) {
    return this.prisma.db.holiday.create({ data });
  }

  /** Only the caller's hospital's live row: another hospital's, or a legacy one, counts 0 (404). */
  async deleteHoliday(id: string, hospitalId: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.holiday.updateMany({
      where: { id, hospitalId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  /* ── Shifts ────────────────────────────────────────────────── */

  /**
   * Rota rows: one hospital's (`hospitalId`), or every row including the
   * hospital-less legacy ones (`null`, a Platform Admin's read of all).
   */
  shifts(hospitalId: string | null) {
    return this.prisma.db.staffShiftAssignment.findMany({
      where: hospitalId === null ? {} : { hospitalId },
      select: SHIFT_SELECT,
      orderBy: { createdAt: 'asc' },
    });
  }

  createShift(data: Prisma.StaffShiftAssignmentUncheckedCreateInput) {
    return this.prisma.db.staffShiftAssignment.create({ data, select: SHIFT_SELECT });
  }

  /** Soft-deletes one of the hospital's own rows; another hospital's or a legacy row is not found (0). */
  async deleteShift(id: string, hospitalId: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.staffShiftAssignment.updateMany({
      where: { id, hospitalId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  /**
   * The staff member's active affiliation at this hospital (D-02: staff
   * identity is platform-level, the hospital link is the affiliation), or
   * null — for an unknown staff member, one not affiliated here, and one
   * whose affiliation here has ended alike.
   */
  async activeAffiliation(staffId: string, hospitalId: string): Promise<string | null> {
    if (!UUID.test(staffId)) return null;

    const row = await this.prisma.db.hospitalStaffAffiliation.findFirst({
      where: { staffId, hospitalId, endedAt: null, staff: { deletedAt: null } },
      select: { id: true },
    });

    return row?.id ?? null;
  }

  /* ── Queue ─────────────────────────────────────────────────── */

  /* Every queue and waiting-room read and write is confined to one hospital
   * (F-01, OD-07): the operator's own. */

  queue(hospitalId: string) {
    return this.prisma.db.queueEntry.findMany({
      where: { hospitalId },
      select: QUEUE_SELECT,
      // Urgent first, then longest waiting — the order a receptionist
      // works the list in, and the one the estimate assumes.
      orderBy: [{ priority: 'desc' }, { enqueuedAt: 'asc' }],
    });
  }

  queueEntry(id: string, hospitalId: string) {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.db.queueEntry.findFirst({ where: { id, hospitalId }, select: QUEUE_SELECT });
  }

  /**
   * Whether `roomId` is a live room of `hospitalId` (D-02, #56). Another
   * hospital's room, a legacy room with no hospital and an unknown id all
   * answer `false` alike.
   */
  async roomInHospital(roomId: string, hospitalId: string): Promise<boolean> {
    if (!UUID.test(roomId)) return false;

    return (await this.prisma.db.room.count({ where: { id: roomId, hospitalId } })) > 0;
  }

  /**
   * The row is locked before the write, so `audit` receives the room it really
   * replaced: of two concurrent assignments the second sees the first one's.
   */
  async assignRoom(
    id: string,
    roomId: string,
    hospitalId: string,
    audit: (tx: Prisma.TransactionClient, previousRoomId: string | null) => Promise<void>,
  ) {
    if (!UUID.test(id)) return null;

    const moved = await this.prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<{ roomId: string | null }[]>`
        SELECT room_id::text AS "roomId"
          FROM queue_entries
         WHERE id = ${id}::uuid AND hospital_id = ${hospitalId}::uuid AND deleted_at IS NULL
           FOR UPDATE`;
      if (locked === undefined) return false;

      const result = await tx.queueEntry.updateMany({ where: { id, hospitalId, deletedAt: null }, data: { roomId } });
      if (result.count === 0) return false;
      await audit(tx, locked.roomId);

      return true;
    });

    return moved ? this.queueEntry(id, hospitalId) : null;
  }

  async removeFromQueue(id: string, hospitalId: string, audit: AuditWithin): Promise<number> {
    if (!UUID.test(id)) return 0;

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.queueEntry.updateMany({
        where: { id, hospitalId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (result.count > 0) await audit(tx);

      return result.count;
    });
  }

  /* ── Waiting room ──────────────────────────────────────────── */

  waitingRoom(hospitalId: string) {
    return this.prisma.db.waitingRoomEntry.findMany({
      where: { hospitalId },
      select: WAITING_SELECT,
      orderBy: { checkedInAt: 'asc' },
    });
  }

  waitingEntry(id: string, hospitalId: string) {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.db.waitingRoomEntry.findFirst({ where: { id, hospitalId }, select: WAITING_SELECT });
  }

  /**
   * Compare-and-set on the current status.
   *
   * The predicate carries the state the caller believed the row was in,
   * so two receptionists calling the same patient at once produce one
   * write and one 409 — rather than the second silently overwriting a
   * transition the first had already made.
   */
  async transitionWaiting(
    id: string,
    from: WaitingStatus,
    to: WaitingStatus,
    hospitalId: string,
    audit: AuditWithin,
  ): Promise<number> {
    if (!UUID.test(id)) return 0;

    return this.prisma.$transaction(async (tx) => {
      const result = await tx.waitingRoomEntry.updateMany({
        where: { id, hospitalId, status: from, deletedAt: null },
        data: { status: to },
      });
      if (result.count > 0) await audit(tx);

      return result.count;
    });
  }

  /* ── Announcements, policies, templates ────────────────────── */

  /**
   * Runs one conditional edit so that it always moves `updated_at`, which is
   * what the `ETag` is made of (ADR-055). The database stamps milliseconds, so
   * an edit made in the same one as the write before it would leave both
   * versions with one tag, and a client holding the older could overwrite the
   * newer. Such an edit is rolled back and made again a moment later, still
   * only if the row is as it was read. An edit that names no column writes
   * nothing and keeps the version.
   *
   * Null when the row was no longer as it was read.
   */
  private async editToNewVersion<T extends { readonly updatedAt: Date }>(
    seen: T,
    data: object,
    write: (tx: Prisma.TransactionClient) => Promise<T[]>,
  ): Promise<T | null> {
    const changes = Object.keys(data).length > 0;

    for (let attempt = 0; attempt < VERSION_ATTEMPTS; attempt += 1) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const [row] = await write(tx);
          if (changes && row?.updatedAt.getTime() === seen.updatedAt.getTime()) throw new SameVersionError();
          return row ?? null;
        });
      } catch (error) {
        if (!(error instanceof SameVersionError)) throw error;
        await sleep(2);
      }
    }

    return null;
  }

  /**
   * One hospital's announcements (`hospitalId`), or every row including the
   * hospital-less legacy ones (`null`, a Platform Admin's read of all) —
   * #261, D-261-01.
   */
  announcements(hospitalId: string | null, includeExpired: boolean, now: Date) {
    return this.prisma.db.announcement.findMany({
      where: {
        ...(hospitalId === null ? {} : { hospitalId }),
        ...(includeExpired
          ? {}
          : {
              archived: false,
              // An expired announcement drops out of the active list —
              // M23.5's verify step. `null` never expires.
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            }),
      },
      orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }],
    });
  }

  createAnnouncement(data: Prisma.AnnouncementUncheckedCreateInput) {
    return this.prisma.db.announcement.create({ data });
  }

  /** One of the hospital's own announcements; another hospital's or a legacy row is not found (null). */
  announcementById(id: string, hospitalId: string) {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.db.announcement.findFirst({ where: { id, hospitalId } });
  }

  /**
   * Edits one of the hospital's own rows, only while it is still as `seen`:
   * the comparison is part of the `UPDATE`, so of two edits of one state the
   * second matches nothing. `updated_at` is the version. A database trigger
   * stamps it to the millisecond; two edits never share one
   * ({@link editToNewVersion}), but a write made outside this class can, so the
   * editable columns are compared too, and it is still noticed.
   *
   * Null when nothing was written: the row moved on, or is another
   * hospital's, a legacy one or deleted. The row returned is the one this
   * statement wrote.
   */
  updateAnnouncement(
    seen: Announcement,
    hospitalId: string,
    data: Prisma.AnnouncementUncheckedUpdateManyInput,
  ) {
    return this.editToNewVersion(seen, data, (tx) =>
      tx.announcement.updateManyAndReturn({
        where: {
          id: seen.id,
          hospitalId,
          deletedAt: null,
          updatedAt: seen.updatedAt,
          title: seen.title,
          body: seen.body,
          priority: seen.priority,
          pinned: seen.pinned,
          archived: seen.archived,
          expiresAt: seen.expiresAt,
        },
        data,
      }),
    );
  }

  /** Soft-deletes one of the hospital's own rows; another hospital's or a legacy row is not found (0). */
  async deleteAnnouncement(id: string, hospitalId: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.announcement.updateMany({
      where: { id, hospitalId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  /**
   * One hospital's policies (`hospitalId`), or every row including the
   * hospital-less legacy ones (`null`, a Platform Admin's read of all) —
   * #261, D-261-02.
   */
  policies(hospitalId: string | null) {
    return this.prisma.db.policy.findMany({
      where: hospitalId === null ? {} : { hospitalId },
      orderBy: { title: 'asc' },
    });
  }

  /** One of the hospital's own policies; another hospital's or a legacy row is not found (null). */
  policyById(id: string, hospitalId: string) {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.db.policy.findFirst({ where: { id, hospitalId } });
  }

  createPolicy(data: Prisma.PolicyUncheckedCreateInput) {
    return this.prisma.db.policy.create({ data });
  }

  /**
   * Revises one of the hospital's own rows, only while it is still at the
   * version of `seen`: the comparison is part of the `UPDATE`, so of two
   * revisions of one version the second matches nothing. Null when nothing was
   * written: the version moved on, or the row is another hospital's, a legacy
   * one or retired. The row returned is the one this statement wrote.
   */
  updatePolicy(seen: Policy, hospitalId: string, data: Prisma.PolicyUncheckedUpdateManyInput) {
    return this.editToNewVersion(seen, data, (tx) =>
      tx.policy.updateManyAndReturn({
        where: {
          id: seen.id,
          hospitalId,
          deletedAt: null,
          updatedAt: seen.updatedAt,
          version: seen.version,
        },
        data,
      }),
    );
  }

  /** Retires (soft-deletes) one of the hospital's own rows; another hospital's or a legacy row is not found (0). */
  async deletePolicy(id: string, hospitalId: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.policy.updateMany({
      where: { id, hospitalId, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  templates() {
    return this.prisma.db.documentTemplate.findMany({ orderBy: { name: 'asc' } });
  }

  createTemplate(data: Prisma.DocumentTemplateUncheckedCreateInput) {
    return this.prisma.db.documentTemplate.create({ data });
  }

  templateById(id: string) {
    if (!UUID.test(id)) return Promise.resolve(null);

    return this.prisma.db.documentTemplate.findFirst({ where: { id } });
  }

  /** Edits a template only while it is still as `seen`, as {@link updateAnnouncement} does. */
  updateTemplate(seen: DocumentTemplate, data: Prisma.DocumentTemplateUncheckedUpdateManyInput) {
    return this.editToNewVersion(seen, data, (tx) =>
      tx.documentTemplate.updateManyAndReturn({
        where: {
          id: seen.id,
          deletedAt: null,
          updatedAt: seen.updatedAt,
          name: seen.name,
          kind: seen.kind,
          description: seen.description,
          archived: seen.archived,
        },
        data,
      }),
    );
  }

  async deleteTemplate(id: string): Promise<number> {
    if (!UUID.test(id)) return 0;

    const result = await this.prisma.db.documentTemplate.updateMany({
      where: { id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    return result.count;
  }

  /* ── M23.1 overview and M23.7 audit feed ───────────────────── */

  overviewCounts(from: Date, to: Date) {
    const window = { gte: from, lt: to };

    return this.prisma.$transaction([
      this.prisma.db.appointment.count({ where: { startsAt: window } }),
      this.prisma.db.appointment.count({ where: { startsAt: window, status: 'COMPLETED' } }),
      this.prisma.db.appointment.count({ where: { startsAt: window, status: 'CANCELLED' } }),
      this.prisma.db.waitingRoomEntry.count({ where: { status: 'WAITING' } }),
      this.prisma.db.queueEntry.count(),
      this.prisma.db.doctor.count(),
      this.prisma.db.room.count(),
      this.prisma.db.room.count({ where: { status: 'OCCUPIED' } }),
    ]);
  }

  /** Distinct patients with an appointment today. */
  async todaysPatients(from: Date, to: Date): Promise<number> {
    const grouped = await this.prisma.db.appointment.groupBy({
      by: ['patientId'],
      where: { startsAt: { gte: from, lt: to } },
    });

    return grouped.length;
  }

  /** Start times, for the hourly-activity histogram. */
  todaysStarts(from: Date, to: Date) {
    return this.prisma.db.appointment.findMany({
      where: { startsAt: { gte: from, lt: to } },
      select: { startsAt: true },
    });
  }

  /** Doctors with at least one appointment today, for utilisation. */
  async busyDoctors(from: Date, to: Date): Promise<number> {
    const grouped = await this.prisma.db.appointment.groupBy({
      by: ['doctorId'],
      where: { startsAt: { gte: from, lt: to } },
    });

    return grouped.length;
  }

  /** Waiting-room check-in times, for the average wait. */
  waitingSince() {
    return this.prisma.db.waitingRoomEntry.findMany({
      where: { status: 'WAITING' },
      select: { checkedInAt: true },
    });
  }

  /** M23.7 — the thin recent feed. The full surface is M28. */
  recentAuditEvents(take: number) {
    return this.prisma.auditEvent.findMany({
      select: {
        id: true,
        occurredAt: true,
        actorId: true,
        actorRole: true,
        category: true,
        eventType: true,
        severity: true,
        summary: true,
        target: true,
      },
      orderBy: { occurredAt: 'desc' },
      take,
    });
  }
}

export type QueueRow = Prisma.QueueEntryGetPayload<{ select: typeof QUEUE_SELECT }>;
export type WaitingRow = Prisma.WaitingRoomEntryGetPayload<{ select: typeof WAITING_SELECT }>;
