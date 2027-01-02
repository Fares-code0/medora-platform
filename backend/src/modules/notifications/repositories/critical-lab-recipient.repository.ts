/**
 * Who a critical laboratory result concerns today (ADR-065).
 *
 * Everything is read from the order's own row and the staffing in force now,
 * never from an event's payload. Every answer is for one hospital, the
 * order's: a colleague who treats the same patient elsewhere is not in it.
 *
 * Read by the notification jobs, which run in `system` scope, so the hospital
 * condition below is what keeps the hospitals apart.
 */

import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import { DoctorPracticeStatus, LabResultFlag, NotificationPriority } from '../../../generated/prisma/enums';
import { liveCareAssignment } from '../../../shared/authz';
import { PrismaService } from '../../../shared/database';

export interface CriticalLabOrder {
  readonly id: string;
  readonly publicId: string;
  readonly patientId: string;
  readonly patientPublicId: string;
  /** `null` for a legacy order nobody has assigned to a hospital. */
  readonly hospitalId: string | null;
  /** `doctors.id` and account of whoever ordered the test; they never change. */
  readonly orderedBy: string;
  readonly ordererUserId: string;
  /** When its newest critical value was entered: a notice from before is not about it. */
  readonly criticalSince: Date;
  /** Reviewed after that value. A review from before it did not see it. */
  readonly reviewed: boolean;
  /** The hospital has removed the patient, whom nobody there treats any more. */
  readonly patientRemoved: boolean;
  /** Still waiting for its first review, which every doctor of the hospital can record. */
  readonly reviewable: boolean;
  /** Its critical notices. */
  readonly notices: readonly CriticalLabNotice[];
}

export interface CriticalLabNotice {
  readonly userId: string;
  readonly at: Date;
  /** To a Hospital Admin, because no doctor was available. */
  readonly escalation: boolean;
  /**
   * Its email or push was held back, and none was sent, because at that moment
   * the recipient did not treat the patient or work at the hospital, or their
   * account was closed.
   */
  readonly heldBack: boolean;
}

/** What a Hospital Admin reads when no treating doctor is available. */
export const ESCALATION_TITLE = 'Critical lab result needs a doctor';

/** Why a hospital's notice is not sent to somebody who has left that hospital. */
export const LEFT_HOSPITAL = 'left-hospital';
/** Why a critical result is not sent to a doctor whose assignment to the patient has ended. */
export const ASSIGNMENT_ENDED = 'assignment-ended';
/** Why an appointment's notice is not sent to a doctor who has handed it over. */
export const APPOINTMENT_REASSIGNED = 'appointment-reassigned';
/** Why nothing is sent to an account that was closed or suspended before the send. */
export const ACCOUNT_INACTIVE = 'account-inactive';
const HELD_BACK: readonly (string | null)[] = [LEFT_HOSPITAL, ASSIGNMENT_ENDED, ACCOUNT_INACTIVE];

export interface TreatingDoctor {
  readonly userId: string;
  readonly authzVersion: number;
  /** In practice today. A doctor on vacation keeps access and is told, but is not available. */
  readonly available: boolean;
}

const ORDER = {
  id: true,
  publicId: true,
  patientId: true,
  hospitalId: true,
  orderedBy: true,
  requestedAt: true,
  reviewedAt: true,
  orderer: { select: { userId: true } },
  patient: { select: { publicId: true } },
  hospitalMedicalRecord: { select: { deletedAt: true } },
  results: {
    where: { deletedAt: null, flag: { in: [LabResultFlag.CRITICAL_LOW, LabResultFlag.CRITICAL_HIGH] } },
    orderBy: { resultedAt: 'desc' },
    take: 1,
    select: { resultedAt: true },
  },
  notifications: {
    where: { priority: NotificationPriority.CRITICAL },
    select: {
      recipientId: true,
      createdAt: true,
      title: true,
      deliveries: { select: { status: true, error: true } },
    },
  },
} satisfies Prisma.LabOrderSelect;

/**
 * `o` has a critical value that nobody has reviewed. Results can be added
 * after a review, which then stays as it is (`LabResultRepository`), so a
 * value entered later than the review counts as not reviewed.
 */
const UNREVIEWED = Prisma.sql`
  o.has_critical_result AND o.deleted_at IS NULL
  AND (o.reviewed_at IS NULL OR EXISTS (
    SELECT 1 FROM lab_results r
     WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL
       AND r.flag IN ('critical-low', 'critical-high') AND r.resulted_at > o.reviewed_at))`;

@Injectable()
export class CriticalLabRecipientRepository {
  constructor(private readonly prisma: PrismaService) {}

  async order(publicId: string): Promise<CriticalLabOrder | null> {
    const row = await this.prisma.db.labOrder.findUnique({ where: { publicId }, select: ORDER });

    return row === null ? null : orderOf(row);
  }

  /**
   * The unreviewed orders (public ids) with an event of `topic` that has
   * reached nobody: still waiting, or dead-lettered.
   */
  async awaitingAlert(
    topic: string,
  ): Promise<{ readonly pending: ReadonlySet<string>; readonly failed: ReadonlySet<string> }> {
    const rows = await this.prisma.db.$queryRaw<{ order: string; status: string }[]>`
      SELECT DISTINCT o.public_id AS "order", e.status
        FROM domain_events e
        JOIN lab_orders o ON o.public_id = e.payload->>'labOrderId'
       WHERE e.topic = ${topic} AND e.status IN ('pending', 'failed') AND ${UNREVIEWED}`;
    const having = (status: string) =>
      new Set(rows.filter((row) => row.status === status).map((row) => row.order));

    return { pending: having('pending'), failed: having('failed') };
  }

  /**
   * Orders with a critical value that nobody has reviewed, at an ACTIVE
   * hospital: nobody works at another. All of them, or one's. A page, by id, along
   * `lab_orders_critical_idx`; `next` is where the following one starts.
   */
  async unreviewed(
    after: string | undefined,
    take: number,
    hospitalId?: string,
  ): Promise<{ readonly orders: readonly CriticalLabOrder[]; readonly next: string | undefined }> {
    const page = await this.prisma.db.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM lab_orders o JOIN hospitals h ON h.id = o.hospital_id
       WHERE ${UNREVIEWED}
         AND h.status = 'ACTIVE' AND h.deleted_at IS NULL
         AND o.id > ${after ?? NO_ID}::uuid
         ${hospitalId === undefined ? Prisma.empty : Prisma.sql`AND o.hospital_id = ${hospitalId}::uuid`}
       ORDER BY o.id LIMIT ${take}`;
    const rows = await this.prisma.db.labOrder.findMany({
      where: { id: { in: page.map(({ id }) => id) }, deletedAt: null },
      orderBy: { id: 'asc' },
      select: ORDER,
    });

    // By the ids, not the rows: an order deleted in between ends no page early.
    return { orders: rows.map(orderOf), next: page.length < take ? undefined : page.at(-1)?.id };
  }

  /** The ACTIVE hospitals with such an order, and when the oldest value that waits there was entered. */
  async hospitalsWaiting(): Promise<
    readonly { readonly hospitalId: string; readonly timeZone: string; readonly since: Date }[]
  > {
    return this.prisma.db.$queryRaw`
      SELECT h.id AS "hospitalId", h.timezone AS "timeZone", min(critical.since) AS since
        FROM lab_orders o
        JOIN hospitals h ON h.id = o.hospital_id AND h.status = 'ACTIVE' AND h.deleted_at IS NULL
        JOIN LATERAL (
          SELECT min(r.resulted_at) AS since FROM lab_results r
           WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL AND r.flag IN ('critical-low', 'critical-high')
             AND (o.reviewed_at IS NULL OR r.resulted_at > o.reviewed_at)
        ) critical ON critical.since IS NOT NULL
       WHERE ${UNREVIEWED}
       GROUP BY h.id
       ORDER BY h.id`;
  }

  async hospital(id: string): Promise<{
    readonly id: string;
    readonly publicId: string;
    readonly name: string;
    readonly timeZone: string;
    readonly inService: boolean;
  } | null> {
    const row = await this.prisma.db.hospital.findUnique({
      where: { id },
      select: { id: true, publicId: true, name: true, timezone: true, status: true, deletedAt: true },
    });
    if (row === null) return null;
    const { status, deletedAt, timezone: timeZone, ...hospital } = row;
    return { ...hospital, timeZone, inService: status === 'ACTIVE' && deletedAt === null };
  }

  /** The patient's care team at the order's hospital, per order id. */
  async treatingDoctors(
    orders: readonly CriticalLabOrder[],
  ): Promise<ReadonlyMap<string, readonly TreatingDoctor[]>> {
    const rows = await this.prisma.db.patientDoctorAssignment.findMany({
      where: {
        ...liveCareAssignment(),
        patientId: { in: [...new Set(orders.map((order) => order.patientId))] },
        hospitalId: { in: hospitalsOf(orders) },
      },
      orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
      select: {
        patientId: true,
        hospitalId: true,
        doctor: {
          select: { userId: true, practiceStatus: true, user: { select: { authzVersion: true } } },
        },
      },
    });

    return new Map(
      orders.map((order) => [
        order.id,
        rows
          .filter((row) => row.patientId === order.patientId && row.hospitalId === order.hospitalId)
          .map(({ doctor }) => ({
            userId: doctor.userId,
            authzVersion: doctor.user.authzVersion,
            available: doctor.practiceStatus === DoctorPracticeStatus.ACTIVE,
          })),
      ]),
    );
  }

  /** The Hospital Admins in office at each of these hospitals, by hospital id. */
  async hospitalAdministrators(
    hospitalIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly string[]>> {
    const rows = await this.prisma.db.hospitalRoleAssignment.findMany({
      where: {
        hospitalId: { in: [...new Set(hospitalIds)] },
        hospital: { is: { status: 'ACTIVE', deletedAt: null } },
        revokedAt: null,
        role: { is: { code: 'admin' } },
        user: { is: { status: 'ACTIVE', deletedAt: null, role: { is: { code: 'admin' } } } },
      },
      orderBy: { id: 'asc' },
      select: { hospitalId: true, userId: true },
    });
    const byHospital = new Map<string, string[]>();
    for (const { hospitalId, userId } of rows) {
      byHospital.set(hospitalId, [...(byHospital.get(hospitalId) ?? []), userId]);
    }

    return byHospital;
  }
}

function hospitalsOf(orders: readonly CriticalLabOrder[]): string[] {
  return [...new Set(orders.flatMap(({ hospitalId }) => (hospitalId === null ? [] : [hospitalId])))];
}

/** Before every id. */
const NO_ID = '00000000-0000-0000-0000-000000000000';

function orderOf(row: Prisma.LabOrderGetPayload<{ select: typeof ORDER }>): CriticalLabOrder {
  const criticalSince = row.results[0]?.resultedAt;

  return {
    id: row.id,
    publicId: row.publicId,
    patientId: row.patientId,
    patientPublicId: row.patient.publicId,
    hospitalId: row.hospitalId,
    orderedBy: row.orderedBy,
    ordererUserId: row.orderer.userId,
    criticalSince: criticalSince ?? row.requestedAt,
    // Without a critical value any more, it was corrected: nothing to review.
    reviewed: criticalSince === undefined || (row.reviewedAt !== null && row.reviewedAt >= criticalSince),
    patientRemoved: (row.hospitalMedicalRecord?.deletedAt ?? null) !== null,
    reviewable: row.reviewedAt === null,
    notices: row.notifications.map(({ recipientId, createdAt, title, deliveries }) => ({
      userId: recipientId,
      at: createdAt,
      escalation: title === ESCALATION_TITLE,
      heldBack:
        deliveries.some(({ error }) => HELD_BACK.includes(error)) && !deliveries.some(({ status }) => status === 'sent'),
    })),
  };
}
