/**
 * Conversations and their per-viewer state (API §9.1, §9.2, §9.7).
 *
 * ## Membership is the authorization, and it is a join
 *
 * Every query here goes through `conversation_participants` with the
 * caller's `userId` in the predicate. There is no path that loads a
 * thread by id alone, so a later caller cannot forget a check that is
 * not optional — a thread the caller is not in is never loaded rather
 * than loaded and then rejected. `@@id([conversationId, userId])` makes
 * that lookup the primary key.
 *
 * ## Per-viewer state lives on the participant row
 *
 * Unread count, pinned, starred, archived, muted and the draft are the
 * participant's, not the thread's — DB §14.5 says why, and the sharpest
 * case is the draft: on the thread row it would be visible to everyone
 * in it.
 */

import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { BADGE_COUNTS, CacheService } from '../../../shared/cache';
import { PrismaService } from '../../../shared/database';
import { commitIdempotencyWithin } from '../../../shared/idempotency';
import type { ClinicalReach } from '../../../shared/authz';
import type { MessagingFolder } from '../dto/messaging-enums';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ConversationCriteria {
  readonly folder: MessagingFolder;
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

const MEMBERSHIP_SELECT = {
  conversationId: true,
  userId: true,
  unreadCount: true,
  lastReadAt: true,
  conversation: {
    select: { id: true, patientId: true, readOnly: true, kind: true, topic: true },
  },
} as const;

const LIST_SELECT = {
  conversationId: true,
  unreadCount: true,
  pinned: true,
  starred: true,
  archived: true,
  muted: true,
  draft: true,
  lastReadAt: true,
  conversation: {
    select: {
      id: true,
      kind: true,
      topic: true,
      patientId: true,
      readOnly: true,
      lastActivityAt: true,
      participants: { select: { userId: true } },
    },
  },
} as const;

/**
 * The last live message of each listed thread is read by `lastMessages`,
 * not as a nested `messages: { take: 1 }`: Prisma loads that relation as
 * every message of every thread on the page (`WHERE conversation_id IN
 * (…) ORDER BY sent_at DESC`, no LIMIT) and slices in memory, so the cost
 * grows with thread length, and under RLS each of those rows pays the
 * participant check. Database performance review 2026-11-28: 25–33 ms /
 * 1,621 buffers for a 20-thread page → 1.4 ms / 140 buffers.
 */
type LastMessage = Prisma.MessageGetPayload<{
  select: { id: true; authorId: true; body: true; sentAt: true; kind: true };
}>;

/**
 * The six folders, transcribed from `messaging/model/selectors.ts`'s
 * `inFolder`.
 *
 * Five of the six are "not archived, and …" — archiving is the one state
 * that takes a thread out of every other folder, which is what makes it
 * filing rather than another flag.
 *
 * `sent` is the only folder that is not a column: it asks whether the
 * **last** message is the caller's. That cannot be answered by a
 * participant predicate, so it is applied after the page is read — see
 * `list`.
 */
function folderWhere(folder: MessagingFolder, userId: string): Prisma.ConversationParticipantWhereInput {
  switch (folder) {
    case 'unread':
      return { archived: false, unreadCount: { gt: 0 } };
    case 'starred':
      return { archived: false, starred: true };
    case 'drafts':
      return { archived: false, draft: { not: '' } };
    case 'archived':
      return { archived: true };
    case 'sent':
      // Narrowed here to threads the caller has actually written in;
      // "is the last message mine" is decided in the service.
      return { archived: false, conversation: { messages: { some: { authorId: userId } } } };
    case 'inbox':
    default:
      return { archived: false };
  }
}

@Injectable()
export class ConversationRepository {
  constructor(
    private readonly prisma: PrismaService,
    /**
     * Badge invalidation (RM M31.1). `unread_count` and `archived` on
     * `conversation_participants` are half of every participant's badge,
     * so each write here bumps the badges it touched — after the commit.
     */
    private readonly cache: CacheService,
  ) {}

  async list(
    userId: string,
    criteria: ConversationCriteria,
  ): Promise<{ rows: readonly ParticipantRow[]; totalItems: number }> {
    if (!UUID.test(userId)) return { rows: [], totalItems: 0 };

    const where: Prisma.ConversationParticipantWhereInput = {
      userId,
      ...folderWhere(criteria.folder, userId),
      ...(criteria.q === undefined
        ? {}
        : {
            conversation: {
              ...(criteria.folder === 'sent' ? { messages: { some: { authorId: userId } } } : {}),
              OR: [
                { topic: { contains: criteria.q, mode: 'insensitive' } },
                { messages: { some: { body: { contains: criteria.q, mode: 'insensitive' } } } },
              ],
            },
          }),
    };

    const [page, totalItems] = await Promise.all([
      this.prisma.db.conversationParticipant.findMany({
        where,
        select: LIST_SELECT,
        // Pinned first, then most recently active — the order the thread
        // list renders in, and the index `[lastActivityAt desc]` serves.
        orderBy: [{ pinned: 'desc' }, { conversation: { lastActivityAt: 'desc' } }],
        skip: (criteria.page - 1) * criteria.pageSize,
        take: criteria.pageSize,
      }),
      this.prisma.db.conversationParticipant.count({ where }),
    ]);

    const last = await this.lastMessages(page.map((row) => row.conversationId));
    const rows = page.map((row) => {
      const message = last.get(row.conversationId);
      return { ...row, conversation: { ...row.conversation, messages: message === undefined ? [] : [message] } };
    });

    return { rows, totalItems };
  }

  /**
   * The newest live message of each thread: one index probe per thread on
   * `messages (conversation_id, sent_at DESC)`, read under the caller's RLS
   * context like every other statement here. Ties on `sent_at` resolve as
   * the nested `take: 1` did — by the index's order — which is not a
   * documented order either way. `kind` is returned as Prisma's enum name:
   * `message_kind`'s labels are the lower-case `@map`s of `TEXT` / `SYSTEM`.
   */
  private async lastMessages(conversationIds: readonly string[]): Promise<ReadonlyMap<string, LastMessage>> {
    if (conversationIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<(LastMessage & { conversationId: string })[]>`
      SELECT m.id::text AS "id", m.author_id::text AS "authorId", m.body AS "body",
             m.sent_at AS "sentAt", upper(m.kind::text) AS "kind", c.id::text AS "conversationId"
        FROM unnest(${[...conversationIds]}::uuid[]) AS c(id)
        CROSS JOIN LATERAL (
          SELECT id, author_id, body, sent_at, kind
            FROM public.messages
           WHERE conversation_id = c.id AND deleted_at IS NULL
           ORDER BY sent_at DESC
           LIMIT 1) m`;
    return new Map(
      rows.map(({ conversationId, ...message }) => [conversationId, message] as const),
    );
  }

  /** The caller's membership row, or null — the authorization check. */
  async membership(userId: string, conversationId: string): Promise<MembershipRow | null> {
    if (!UUID.test(userId) || !UUID.test(conversationId)) return null;

    return this.prisma.db.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
      select: MEMBERSHIP_SELECT,
    });
  }

  /**
   * Creates the thread and every membership in one transaction.
   *
   * A thread that committed without its participants would be invisible
   * to everyone including its author, and recoverable only by an
   * administrator — so the two writes share a commit.
   */
  async create(input: {
    readonly authorId: string;
    readonly participantIds: readonly string[];
    readonly topic?: string | undefined;
    /** The patient the thread is about, where the author reached them (F-06). */
    readonly chart?: ClinicalReach | undefined;
  }): Promise<string> {
    const id = await this.prisma.$transaction(async (tx) => {
      // The id is chosen here and the row inserted without RETURNING (F-04's
      // lesson): the author becomes a participant only in the next
      // statement, so Row-Level Security would not let the new row be
      // read back yet.
      const conversation = { id: randomUUID() };
      await tx.conversation.createMany({
        data: {
          id: conversation.id,
          // A thread with more than two people is a group, and the kind
          // is derived rather than taken from the client: a `direct`
          // thread with five participants is a state no reader expects.
          kind: input.participantIds.length > 1 ? 'GROUP' : 'DIRECT',
          ...(input.topic === undefined ? {} : { topic: input.topic }),
          ...(input.chart === undefined
            ? {}
            : {
                patientId: input.chart.patientId,
                hospitalId: input.chart.hospitalId,
                hospitalMedicalRecordId: input.chart.hospitalMedicalRecordId,
              }),
        },
      });

      // The author first, in its own statement: Row-Level Security admits the
      // first participant of an empty thread only if it is the caller itself
      // (audit F-10), and the others only once the caller is a participant.
      await tx.conversationParticipant.createMany({
        data: [{ conversationId: conversation.id, userId: input.authorId }],
      });

      const others = [...new Set(input.participantIds)].filter((userId) => userId !== input.authorId);
      if (others.length > 0) {
        await tx.conversationParticipant.createMany({
          data: others.map((userId) => ({ conversationId: conversation.id, userId })),
          // The set is what matters, not the client's care in building it.
          skipDuplicates: true,
        });
      }

      // D-06: the Idempotency-Key is marked applied in the same commit, so a
      // retry after a crash can never open the thread twice.
      await commitIdempotencyWithin(tx);

      return conversation.id;
    });

    await this.cache.invalidate(BADGE_COUNTS, [input.authorId, ...input.participantIds]);

    return id;
  }

  /** API §9.7 — one control writes one field, scoped to the viewer. */
  async patchState(
    userId: string,
    conversationId: string,
    patch: Prisma.ConversationParticipantUpdateInput,
  ): Promise<number> {
    if (!UUID.test(userId) || !UUID.test(conversationId)) return 0;

    const result = await this.prisma.db.conversationParticipant.updateMany({
      where: { conversationId, userId },
      data: patch,
    });

    // Archiving a thread drops its unread messages from the badge; the
    // other flags do not move it, but one bump is cheaper than deciding.
    if (result.count > 0) await this.cache.invalidate(BADGE_COUNTS, [userId]);

    return result.count;
  }

  /** Every participant except the sender — the fan-out for unread counts. */
  async otherParticipants(
    conversationId: string,
    exceptUserId: string,
  ): Promise<readonly string[]> {
    const rows = await this.prisma.db.conversationParticipant.findMany({
      where: { conversationId, userId: { not: exceptUserId } },
      select: { userId: true },
    });

    return rows.map((row) => row.userId);
  }

  /** Which of these ids are real, active accounts (API §9.2). */
  async existingUsers(ids: readonly string[]): Promise<readonly string[]> {
    const rows = await this.prisma.db.user.findMany({
      where: { id: { in: [...ids] }, status: 'ACTIVE' },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }
}

type ListedParticipant = Prisma.ConversationParticipantGetPayload<{
  select: typeof LIST_SELECT;
}>;

export type ParticipantRow = Omit<ListedParticipant, 'conversation'> & {
  readonly conversation: ListedParticipant['conversation'] & { readonly messages: readonly LastMessage[] };
};

export type MembershipRow = Prisma.ConversationParticipantGetPayload<{
  select: typeof MEMBERSHIP_SELECT;
}>;
