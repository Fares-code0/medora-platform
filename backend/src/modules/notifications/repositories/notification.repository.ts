/**
 * The caller's own notification feed (API §10).
 *
 * ## Ownership is a WHERE clause, and it is also the index
 *
 * Every query here is scoped by `recipientId` taken from the access
 * token, and there is no path that reads a notification without it. A
 * later caller cannot forget a filter that is not optional, and a row
 * belonging to someone else is never loaded rather than loaded and then
 * rejected.
 *
 * `@@index([recipientId, createdAt(sort: Desc)])` is exactly this access
 * pattern — the feed, newest first — so the security property and the
 * fast path are the same clause.
 *
 * ## Writes are scoped the same way
 *
 * `markRead` and `markUnread` use `updateMany` with the recipient in the
 * predicate rather than `update` by id. `update` would throw a
 * `RecordNotFound` for someone else's notification, and a caller could
 * tell that apart from a genuinely missing one — an enumeration oracle on
 * a write route. `updateMany` returns a count instead, so "not yours" and
 * "no such row" are the same answer: zero.
 *
 * ## A hospital's notice stays with that hospital (ADR-065)
 *
 * A notice about an order or an appointment belongs to a hospital. It is shown
 * to the patient it is about, and to a colleague while they work there; after
 * they leave it is not theirs to read. `readable` is that condition, on every
 * read and write here, and `notifications_own_hospital` holds it again in the
 * database.
 */

import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import type { NotificationCategory, NotificationPriority } from '../../../generated/prisma/enums';
import { BADGE_COUNTS, CacheService } from '../../../shared/cache';
import { patientLabOrderPublicIds, PrismaService } from '../../../shared/database';

export interface FeedCriteria {
  readonly category?: NotificationCategory | undefined;
  readonly priority?: NotificationPriority | undefined;
  readonly status: 'active' | 'unread' | 'read' | 'archived';
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

/** The mutable row flags of API §10.2, one write per control. */
export type NotificationFlag = 'archived' | 'favorite' | 'pinned';

const FEED_SELECT = {
  id: true,
  title: true,
  body: true,
  category: true,
  priority: true,
  kind: true,
  sender: true,
  readAt: true,
  archived: true,
  favorite: true,
  pinned: true,
  createdAt: true,
  // Public ids only (never the FK columns): the join runs under the
  // recipient's own Row-Level Security scope, so a related row the recipient
  // cannot see comes back `null` rather than falling back to the row UUID.
  patient: { select: { publicId: true, deletedAt: true } },
  record: { select: { publicId: true, deletedAt: true } },
  labOrder: { select: { publicId: true, deletedAt: true } },
  labOrderId: true,
  prescription: { select: { publicId: true, deletedAt: true } },
  appointment: { select: { publicId: true, deletedAt: true } },
} as const;

/** Translates the contract's `status` vocabulary into column predicates. */
function statusWhere(status: FeedCriteria['status']): Record<string, unknown> {
  switch (status) {
    case 'unread':
      return { readAt: null, archived: false };
    case 'read':
      return { readAt: { not: null }, archived: false };
    case 'archived':
      return { archived: true };
    case 'active':
    default:
      // "Active" is the default feed: everything not filed away.
      return { archived: false };
  }
}

@Injectable()
export class NotificationRepository {
  constructor(
    private readonly prisma: PrismaService,
    /**
     * Badge invalidation (RM M31.1). Every write below changes the
     * recipient's unread, unarchived set — the badge's `notifications` —
     * so each bumps that badge once it has committed.
     */
    private readonly cache: CacheService,
  ) {}

  /** What this account may see of its own notifications: see the header. */
  private async readable(recipientId: string): Promise<Prisma.NotificationWhereInput> {
    // `OFFSET 0`: or the planner asks per notice instead of per hospital.
    const hospitals = await this.prisma.db.$queryRaw<{ id: string }[]>`
      SELECT h.id
      FROM (SELECT DISTINCT hospital_id AS id FROM notifications
             WHERE recipient_id = ${recipientId}::uuid AND hospital_id IS NOT NULL OFFSET 0) h
      WHERE app_rls.current_staff_of_hospital_ctx(${recipientId}::uuid, h.id)`;

    return {
      recipientId,
      OR: [
        { hospitalId: null },
        { patient: { is: { userId: recipientId } } },
        { hospitalId: { in: hospitals.map(({ id }) => id) } },
      ],
    };
  }

  async feed(
    recipientId: string,
    criteria: FeedCriteria,
  ): Promise<{ rows: readonly FeedRow[]; totalItems: number }> {
    if (!UUID.test(recipientId)) return { rows: [], totalItems: 0 };

    const where = {
      AND: [await this.readable(recipientId)],
      ...statusWhere(criteria.status),
      ...(criteria.category === undefined ? {} : { category: criteria.category }),
      ...(criteria.priority === undefined ? {} : { priority: criteria.priority }),
      // Title *or* body, case-insensitively. Scoped by the recipient
      // above, so the scan a `contains` implies is over one caller's own
      // feed rather than the table.
      ...(criteria.q === undefined
        ? {}
        : {
            OR: [
              { title: { contains: criteria.q, mode: 'insensitive' as const } },
              { body: { contains: criteria.q, mode: 'insensitive' as const } },
            ],
          }),
    };

    const [rows, totalItems] = await Promise.all([
      this.prisma.db.notification.findMany({
        where,
        select: FEED_SELECT,
        // Pinned first (UX 2.9: critical alerts stay pinned until acted
        // on), then newest. The second key is what the index serves.
        orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      }),
      this.prisma.db.notification.count({ where }),
    ]);

    return { rows: await this.withOwnLabOrders(recipientId, rows), totalItems };
  }

  /**
   * A patient cannot read `lab_orders` (#236), so the join above is `null` for
   * their own order too. Its public id comes from the view they may read; for
   * any other recipient the view is empty and the row stays `null`.
   */
  private async withOwnLabOrders(
    recipientId: string,
    rows: readonly (FeedRow & { readonly labOrderId: string | null })[],
  ): Promise<readonly FeedRow[]> {
    const hidden = rows.flatMap((row) =>
      row.labOrderId !== null && row.labOrder === null ? [row.labOrderId] : [],
    );
    if (hidden.length === 0) return rows;
    const visible = await patientLabOrderPublicIds(this.prisma, recipientId, [...new Set(hidden)]);
    return rows.map((row) => {
      const publicId = row.labOrderId === null ? undefined : visible.get(row.labOrderId);
      return row.labOrder !== null || publicId === undefined
        ? row
        : { ...row, labOrder: { publicId, deletedAt: null } };
    });
  }

  /** Returns how many rows moved — 0 for "not yours" and "no such row" alike. */
  async setRead(recipientId: string, notificationId: string, readAt: Date | null): Promise<number> {
    if (!UUID.test(recipientId) || !UUID.test(notificationId)) return 0;

    const result = await this.prisma.db.notification.updateMany({
      where: { AND: [await this.readable(recipientId)], id: notificationId },
      data: { readAt },
    });

    if (result.count > 0) await this.cache.invalidate(BADGE_COUNTS, [recipientId]);

    return result.count;
  }

  /** Marks every unread, unarchived notification read. Returns the count. */
  async markAllRead(recipientId: string, readAt: Date): Promise<number> {
    if (!UUID.test(recipientId)) return 0;

    const result = await this.prisma.db.notification.updateMany({
      where: { AND: [await this.readable(recipientId)], readAt: null, archived: false },
      data: { readAt },
    });

    if (result.count > 0) await this.cache.invalidate(BADGE_COUNTS, [recipientId]);

    return result.count;
  }

  /**
   * Sets one flag, scoped to the owner (API §10.2).
   *
   * The column is chosen from a closed union rather than interpolated,
   * so no caller can reach a column this route does not own — and each
   * control writes exactly one field, which is what keeps "mark read"
   * from silently unpinning.
   */
  async setFlag(
    recipientId: string,
    notificationId: string,
    flag: NotificationFlag,
    value: boolean,
  ): Promise<number> {
    if (!UUID.test(recipientId) || !UUID.test(notificationId)) return 0;

    const result = await this.prisma.db.notification.updateMany({
      where: { AND: [await this.readable(recipientId)], id: notificationId },
      data: { [flag]: value },
    });

    if (result.count > 0) await this.cache.invalidate(BADGE_COUNTS, [recipientId]);

    return result.count;
  }

  /**
   * API §10.3 "clear-read" — archives every read, unarchived row.
   *
   * Archives rather than deletes: the frontend port names this
   * `archiveAllRead` and returns "how many it moved", and a delete would
   * make the toast's count the record of something irrecoverable.
   */
  async archiveAllRead(recipientId: string): Promise<number> {
    if (!UUID.test(recipientId)) return 0;

    const result = await this.prisma.db.notification.updateMany({
      where: { AND: [await this.readable(recipientId)], readAt: { not: null }, archived: false },
      data: { archived: true },
    });

    if (result.count > 0) await this.cache.invalidate(BADGE_COUNTS, [recipientId]);

    return result.count;
  }

  /**
   * API §10.6 — the summary cards.
   *
   * One `groupBy` for the per-category counts rather than eight counts:
   * the cards are drawn from the same unread, unarchived set, and asking
   * the same question eight ways is the N+1 this endpoint would be
   * easiest to write as.
   */
  async summary(recipientId: string): Promise<{
    unread: number;
    critical: number;
    byCategory: Record<string, number>;
  }> {
    if (!UUID.test(recipientId)) return { unread: 0, critical: 0, byCategory: {} };

    const where = { AND: [await this.readable(recipientId)], readAt: null, archived: false };

    const [unread, critical, grouped] = await Promise.all([
      this.prisma.db.notification.count({ where }),
      this.prisma.db.notification.count({ where: { ...where, priority: 'CRITICAL' } }),
      this.prisma.db.notification.groupBy({
        by: ['category'],
        where,
        _count: { _all: true },
      }),
    ]);

    const byCategory: Record<string, number> = {};
    for (const row of grouped) byCategory[row.category] = row._count._all;

    return { unread, critical, byCategory };
  }

  /**
   * API §10.4 — "must be O(1)-cheap", because this is the 10–15 s
   * foreground poll.
   *
   * Two indexed aggregates, returning integers. No row is loaded and nothing
   * is serialized beyond two numbers.
   */
  async badgeCounts(recipientId: string): Promise<{ notifications: number; messages: number }> {
    if (!UUID.test(recipientId)) return { notifications: 0, messages: 0 };

    // The database counts for the signed caller, in the hospital of the context
    // (`app_rls.my_badge_counts`, #576): one signature check and one look at the
    // employment, where the policies repeat both for each table and row.
    const [signed] = await this.prisma.db.$queryRaw<{ notifications: number; messages: number }[]>`
      SELECT notifications, messages FROM app_rls.my_badge_counts(${recipientId}::uuid)`;
    if (signed !== undefined) return signed;

    // No hospital or patient context, such as a platform administrator.
    const [counts] = await this.prisma.db.$queryRaw<{ notifications: number; messages: number }[]>(
      badgeCountsUnderPolicies(recipientId),
    );

    return counts ?? { notifications: 0, messages: 0 };
  }
}

/**
 * The badge where `app_rls.my_badge_counts` has no answer: the same rules,
 * counted under the policies. `test/rls-hospital-isolation.e2e-spec.ts` holds
 * the two against each other.
 *
 * One statement, not two: outside a transaction each read carries its own
 * tenant context, and that costs more than the counting (#175). Unread
 * messages live on the participant row, per viewer; a conversation between
 * colleagues of a hospital the recipient has left, or about a patient they do
 * not treat any more, is not theirs to open, so it is not counted (OD-12). Nor is a notice of such a hospital: one question per
 * hospital, not per notice (which `OFFSET 0` keeps so).
 */
export function badgeCountsUnderPolicies(recipientId: string): Prisma.Sql {
  return Prisma.sql`
    WITH unread AS MATERIALIZED (
      SELECT hospital_id, patient_id FROM notifications
       WHERE recipient_id = ${recipientId}::uuid AND read_at IS NULL AND NOT archived)
    SELECT
      (SELECT count(*) FROM unread u
        WHERE u.hospital_id IS NULL
           OR u.hospital_id IN (
                SELECT h.id FROM (SELECT DISTINCT hospital_id AS id FROM unread OFFSET 0) h
                 WHERE app_rls.current_staff_of_hospital_ctx(${recipientId}::uuid, h.id))
           OR u.patient_id IN (
                SELECT p.id FROM patients p WHERE p.user_id = ${recipientId}::uuid))::int AS notifications,
      (SELECT coalesce(sum(p.unread_count), 0) FROM conversation_participants p
         JOIN conversations c ON c.id = p.conversation_id
        WHERE p.user_id = ${recipientId}::uuid AND NOT p.archived AND p.unread_count > 0
          AND (c.with_patient
               OR EXISTS (SELECT 1 FROM app_rls.readable_threads_ctx(
                    'hospital', p.user_id, c.staff_hospital_id, NULL::uuid, ARRAY[c.id]))))::int AS messages`;
}

/**
 * A related row's public handle. `deletedAt` is read because nested relation
 * reads are not soft-delete filtered (`shared/database/soft-delete.ts`): a
 * soft-deleted row must project as `null`, like a hidden one (review L1).
 */
export interface RelatedRef {
  readonly publicId: string;
  readonly deletedAt: Date | null;
}

export interface FeedRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly category: string;
  readonly priority: string;
  readonly kind: string;
  readonly sender: string;
  readonly readAt: Date | null;
  readonly archived: boolean;
  readonly favorite: boolean;
  readonly pinned: boolean;
  readonly createdAt: Date;
  readonly patient: RelatedRef | null;
  readonly record: RelatedRef | null;
  readonly labOrder: RelatedRef | null;
  readonly prescription: RelatedRef | null;
  readonly appointment: RelatedRef | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
