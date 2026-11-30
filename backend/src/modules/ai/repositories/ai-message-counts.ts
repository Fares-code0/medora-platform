import type { PrismaService } from '../../../shared/database';

/**
 * Message counts for a page of AI threads, in one bounded query.
 *
 * Replaces Prisma's `_count: { messages }` on thread lists. Prisma compiles
 * that to a LEFT JOIN against an aggregate of the whole `ai_messages`
 * table, so its cost grows with every message ever written rather than
 * with the page (database performance review 2026-11-28). This reads only
 * the listed threads' rows, through `ai_messages (conversation_id, …)`.
 */
export async function messageCounts(
  prisma: PrismaService,
  conversationIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  if (conversationIds.length === 0) return new Map();
  const grouped = await prisma.db.aiMessage.groupBy({
    by: ['conversationId'],
    where: { conversationId: { in: [...conversationIds] } },
    _count: { _all: true },
  });
  return new Map(grouped.map((row) => [row.conversationId, row._count._all]));
}

/** A thread loaded with every one of its turns: the count is their number. */
export function withLoadedCount<T extends { readonly messages: readonly unknown[] }>(
  row: T,
): T & { readonly _count: { readonly messages: number } } {
  return { ...row, _count: { messages: row.messages.length } };
}
