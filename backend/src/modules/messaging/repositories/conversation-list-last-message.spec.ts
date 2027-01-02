/**
 * The thread list reads each thread's last message with one bounded probe
 * per thread, not as a nested `messages: { take: 1 }` (which Prisma loads as
 * every message of every listed thread, sliced in memory). Database
 * performance review 2026-11-28 (WS-E).
 */

import { describe, expect, it, vi } from 'vitest';

import type { CacheService } from '../../../shared/cache';
import type { PrismaService } from '../../../shared/database';

import { ConversationRepository } from './conversation.repository';

const HOSPITAL = '00000000-0000-4000-8000-0000000000aa';
const USER = '00000000-0000-4000-8000-0000000000aa';
const C1 = '00000000-0000-4000-8000-0000000000c1';
const C2 = '00000000-0000-4000-8000-0000000000c2';

function participant(conversationId: string) {
  return {
    conversationId,
    unreadCount: 0,
    pinned: false,
    starred: false,
    archived: false,
    muted: false,
    draft: '',
    lastReadAt: null,
    conversation: {
      id: conversationId,
      kind: 'DIRECT',
      topic: 't',
      patientId: null,
      readOnly: false,
      lastActivityAt: new Date(0),
      participants: [{ userId: USER }],
    },
  };
}

function fixture() {
  // Not in the order of the page: the database promises none for an `IN` list.
  const findMany = vi.fn().mockResolvedValue([participant(C2), participant(C1)]);
  const sentAt = new Date('2026-11-28T10:00:00Z');
  // The page of ids and its total, then the last messages.
  const queryRaw = vi
    .fn()
    .mockResolvedValueOnce([{ ids: [C1, C2], totalItems: 7 }])
    .mockResolvedValueOnce([{ id: 'm1', authorId: USER, body: 'hi', sentAt, kind: 'TEXT', conversationId: C1 }]);
  const prisma = {
    db: { conversationParticipant: { findMany } },
    $queryRaw: queryRaw,
  } as unknown as PrismaService;
  const repo = new ConversationRepository(prisma, { invalidate: vi.fn() } as unknown as CacheService);
  return { repo, findMany, queryRaw, sentAt };
}

describe('ConversationRepository.list — last message', () => {
  it('does not ask Prisma for the messages relation', async () => {
    const { repo, findMany } = fixture();
    await repo.list({ userId: USER, hospitalId: HOSPITAL, careHospitalId: null }, { folder: 'inbox', page: 1, pageSize: 20 });
    const args = findMany.mock.calls[0]?.[0] as { select: { conversation: { select: Record<string, unknown> } } };
    const select = args.select;
    expect(select.conversation.select).not.toHaveProperty('messages');
  });

  it('reads one LIMIT 1 probe per listed thread and attaches it as messages[0]', async () => {
    const { repo, queryRaw, sentAt } = fixture();
    const { rows, totalItems } = await repo.list({ userId: USER, hospitalId: HOSPITAL, careHospitalId: null }, { folder: 'inbox', page: 1, pageSize: 20 });

    expect(queryRaw).toHaveBeenCalledTimes(2);
    const [strings, ids] = queryRaw.mock.calls[1] as [TemplateStringsArray, string[]];
    const sql = strings.join('?');
    expect(sql).toMatch(/CROSS JOIN LATERAL/);
    expect(sql).toMatch(/ORDER BY sent_at DESC\s+LIMIT 1/);
    expect(sql).toMatch(/deleted_at IS NULL/);
    expect(ids).toEqual([C1, C2]);

    expect(rows.map((row) => row.conversationId)).toEqual([C1, C2]);
    expect(totalItems).toBe(7);
    expect(rows[0]?.conversation.messages).toEqual([{ id: 'm1', authorId: USER, body: 'hi', sentAt, kind: 'TEXT' }]);
    expect(rows[1]?.conversation.messages).toEqual([]);
  });

  it('skips the probe for an empty page', async () => {
    const { repo, findMany, queryRaw } = fixture();
    queryRaw.mockReset().mockResolvedValueOnce([{ ids: [], totalItems: 7 }]);
    const result = await repo.list({ userId: USER, hospitalId: HOSPITAL, careHospitalId: null }, { folder: 'inbox', page: 9, pageSize: 20 });
    expect(result).toEqual({ rows: [], totalItems: 7 });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(findMany).not.toHaveBeenCalled();
  });
});
