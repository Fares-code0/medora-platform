/**
 * Patient assistant persistence (ADR-050).
 *
 * The same `ai_conversations` / `ai_messages` tables as the clinician
 * assistant, told apart by `patient_mode`: NULL on every clinician thread,
 * `general` | `personal` (legacy) or `unified` (Medora AI, since
 * 2026-12-12) on a patient's. Every read and write here is keyed
 * on **both** the owner and `patientMode: { not: null }`, and the clinician
 * repository filters `patientMode: null` — so neither surface can list or
 * open the other's threads even if ownership were somehow shared.
 *
 * A patient thread never stores a patient id, chart or reference (a CHECK
 * in `20261126120000_patient_ai` makes that structural): the personal
 * mode's context is re-read from the session every turn.
 *
 * Writes touch `aiConversation` and `aiMessage` only (M16.6 containment).
 */

import { Injectable } from '@nestjs/common';

import type { AiMessageStatus, Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';

import { messageCounts, withLoadedCount } from './ai-message-counts';
import { turnsForModel } from './ai-turns';

export type PatientAiMode = 'general' | 'personal' | 'unified';

const PATIENT_LIVE = { deletedAt: null, patientMode: { not: null } } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MESSAGE_SELECT = {
  id: true,
  role: true,
  content: true,
  status: true,
  error: true,
  escalated: true,
  createdAt: true,
} satisfies Prisma.AiMessageSelect;

const THREAD_SELECT = {
  id: true,
  title: true,
  patientMode: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.AiConversationSelect;

const DETAIL_SELECT = {
  ...THREAD_SELECT,
  messages: { select: MESSAGE_SELECT, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.AiConversationSelect;

/** `_count.messages` is attached by the repository, not Prisma's `_count` (see `ai-message-counts.ts`). */
type MessageCount = { readonly _count: { readonly messages: number } };

export type PatientThreadRow = Prisma.AiConversationGetPayload<{ select: typeof THREAD_SELECT }> & MessageCount;
export type PatientThreadDetailRow = Prisma.AiConversationGetPayload<{
  select: typeof DETAIL_SELECT;
}> &
  MessageCount;
export type PatientMessageRow = Prisma.AiMessageGetPayload<{ select: typeof MESSAGE_SELECT }>;

@Injectable()
export class PatientAiConversationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async list(ownerId: string): Promise<readonly PatientThreadRow[]> {
    const rows = await this.prisma.db.aiConversation.findMany({
      where: { ...PATIENT_LIVE, ownerId },
      select: THREAD_SELECT,
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    return this.withCounts(rows);
  }

  async detail(ownerId: string, conversationId: string): Promise<PatientThreadDetailRow | null> {
    if (!UUID.test(conversationId)) return null;
    const row = await this.prisma.db.aiConversation.findFirst({
      where: { ...PATIENT_LIVE, id: conversationId, ownerId },
      select: DETAIL_SELECT,
    });
    // Every turn is loaded (no filter on `messages`), so the count is its length.
    return row === null ? null : withLoadedCount(row);
  }

  async header(ownerId: string, conversationId: string): Promise<PatientThreadRow | null> {
    if (!UUID.test(conversationId)) return null;
    const row = await this.prisma.db.aiConversation.findFirst({
      where: { ...PATIENT_LIVE, id: conversationId, ownerId },
      select: THREAD_SELECT,
    });
    return row === null ? null : ((await this.withCounts([row]))[0] ?? null);
  }

  private async withCounts<T extends { readonly id: string }>(
    rows: readonly T[],
  ): Promise<(T & { readonly _count: { readonly messages: number } })[]> {
    const counts = await messageCounts(
      this.prisma,
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({ ...row, _count: { messages: counts.get(row.id) ?? 0 } }));
  }

  async create(input: {
    readonly ownerId: string;
    readonly mode: PatientAiMode;
    readonly title: string;
  }): Promise<PatientThreadRow> {
    const row = await this.prisma.db.aiConversation.create({
      data: {
        ownerId: input.ownerId,
        title: input.title,
        contextMode: 'GENERAL',
        patientMode: input.mode,
      },
      select: THREAD_SELECT,
    });
    // Just inserted, in this statement: it has no turns yet.
    return { ...row, _count: { messages: 0 } };
  }

  async rename(ownerId: string, conversationId: string, title: string): Promise<void> {
    await this.prisma.db.aiConversation.updateMany({
      where: { ...PATIENT_LIVE, id: conversationId, ownerId },
      data: { title },
    });
  }

  async softDelete(ownerId: string, conversationId: string): Promise<boolean> {
    if (!UUID.test(conversationId)) return false;
    const updated = await this.prisma.db.aiConversation.updateMany({
      where: { ...PATIENT_LIVE, id: conversationId, ownerId },
      data: { deletedAt: new Date() },
    });

    return updated.count > 0;
  }

  /**
   * Stores an emergency question and its fixed answer: both or neither. A
   * question kept without its answer would show the patient no safety text,
   * and would reach the model as an open question on the next turn.
   */
  async appendEscalation(input: {
    readonly conversationId: string;
    readonly question: string;
    readonly answer: string;
  }): Promise<string> {
    const { conversationId } = input;
    return this.prisma.$transaction(async (tx) => {
      // eslint-disable-next-line local/soft-delete-write-where -- turn lock on a thread the service read live, as in `beginTurn` (#280)
      await tx.aiConversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
      const newest = await tx.aiMessage.findFirst({
        where: { conversationId },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
      });
      // Never before the thread's newest row, and question before answer.
      const now = Math.max(Date.now(), (newest?.createdAt.getTime() ?? 0) + 1);
      await tx.aiMessage.create({
        data: { conversationId, role: 'USER', content: input.question, status: 'COMPLETE', createdAt: new Date(now) },
        select: { id: true },
      });
      const { id } = await tx.aiMessage.create({
        data: {
          conversationId,
          role: 'ASSISTANT',
          content: input.answer,
          status: 'COMPLETE',
          escalated: true,
          createdAt: new Date(now + 1),
        },
        select: { id: true },
      });
      return id;
    });
  }

  /**
   * Finishes an in-flight answer — once (M-a / L-b). The write applies only
   * while the row is still the empty placeholder, so a second writer (a
   * takeover racing a slow original) cannot overwrite an answer already
   * stored; it gets the stored row back instead.
   */
  async finishMessage(input: {
    readonly messageId: string;
    readonly content: string;
    readonly status: AiMessageStatus;
    readonly error: string | null;
  }): Promise<PatientMessageRow> {
    await this.prisma.db.aiMessage.updateMany({
      where: { id: input.messageId, status: 'COMPLETE', content: '' },
      data: { content: input.content, status: input.status, error: input.error },
    });
    return this.prisma.db.aiMessage.findUniqueOrThrow({
      where: { id: input.messageId },
      select: MESSAGE_SELECT,
    });
  }

  /**
   * Opens a turn: the patient's question and the (empty, in-flight) assistant
   * row it will be answered into — in one transaction, under a row lock on
   * the thread (taken by updating it) so two concurrent sends serialise.
   *
   * **Retry.** The patient app retries a failed turn by POSTing the same text
   * again (the request shape carries no retry key). If the thread's newest
   * exchange is that same question followed by an assistant row that never
   * produced an answer (`ERROR`, `STOPPED`, or empty), the pair is reused:
   * the assistant row is reset and streamed into again, and nothing is
   * inserted. The stored history therefore keeps one USER and one ASSISTANT
   * message, however many times the retry is submitted. A question with no
   * assistant row at all (a crash between the two writes) is reused too.
   *
   * **In flight (M2).** An assistant row that is `COMPLETE` and still empty
   * is being streamed into by another request (a double submit). It is
   * neither reset nor reused for a second generation: it is returned with
   * `inFlight: true`, and the caller waits for it instead of calling the
   * provider again — so two overlapping submits never race to write one row.
   */
  beginTurn(input: {
    readonly conversationId: string;
    readonly content: string;
  }): Promise<{
    readonly user: PatientMessageRow;
    readonly assistant: PatientMessageRow;
    readonly reused: boolean;
    readonly inFlight: boolean;
  }> {
    return this.prisma.$transaction(async (tx) => {
      // The module issues no raw SQL (ai-containment.spec), so the lock is an
      // UPDATE of the thread row: a second concurrent turn waits here until
      // this transaction commits, then reads what this one wrote.
      // eslint-disable-next-line local/soft-delete-write-where -- turn lock on a thread the service read live; the UPDATE only serialises turns, and filtering would turn a delete racing a turn into P2025/500 (#280)
      await tx.aiConversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      });

      const latest = await tx.aiMessage.findMany({
        where: { conversationId: input.conversationId },
        select: MESSAGE_SELECT,
        orderBy: [{ createdAt: 'desc' }, { role: 'desc' }],
        take: 2,
      });
      const [newest, previous] = latest;

      if (
        newest?.role === 'ASSISTANT' &&
        isInFlight(newest) &&
        previous?.role === 'USER' &&
        previous.content === input.content
      ) {
        return { user: previous, assistant: newest, reused: true, inFlight: true };
      }

      let user: PatientMessageRow | undefined;
      let failed: PatientMessageRow | undefined;
      if (newest?.role === 'USER' && newest.content === input.content) {
        user = newest;
      } else if (
        newest?.role === 'ASSISTANT' &&
        !isAnswered(newest) &&
        previous?.role === 'USER' &&
        previous.content === input.content
      ) {
        user = previous;
        failed = newest;
      }

      // Never before the thread's newest row (LOW-2): `createdAt` comes from
      // this instance's clock, and one running behind another must not sort
      // a new turn before an earlier one.
      const now = Math.max(Date.now(), (newest?.createdAt.getTime() ?? 0) + 1);
      user ??= await tx.aiMessage.create({
        data: {
          conversationId: input.conversationId,
          role: 'USER',
          content: input.content,
          status: 'COMPLETE',
          createdAt: new Date(now),
        },
        select: MESSAGE_SELECT,
      });

      // `now()` is the transaction start in Postgres, so the two rows would tie
      // on `created_at`; the explicit +1 ms keeps question-then-answer order.
      const assistant =
        failed === undefined
          ? await tx.aiMessage.create({
              data: {
                conversationId: input.conversationId,
                role: 'ASSISTANT',
                content: '',
                status: 'COMPLETE',
                createdAt: new Date(now + 1),
              },
              select: MESSAGE_SELECT,
            })
          : await tx.aiMessage.update({
              where: { id: failed.id },
              // `createdAt` is when the placeholder's turn started — what the
              // in-flight wait measures staleness by (M-b); it stays after
              // the question it answers, and it is the thread's newest row.
              data: { content: '', status: 'COMPLETE', error: null, createdAt: new Date(now + 1) },
              select: MESSAGE_SELECT,
            });

      return {
        user,
        assistant,
        reused: failed !== undefined || user.id === newest?.id,
        inFlight: false,
      };
    });
  }

  /** One message of the thread, or `null` — the in-flight wait's poll. */
  message(conversationId: string, messageId: string): Promise<PatientMessageRow | null> {
    return this.prisma.db.aiMessage.findFirst({
      where: { id: messageId, conversationId },
      select: MESSAGE_SELECT,
    });
  }

  /**
   * Claims a stale in-flight placeholder for one taker (L-b), under the
   * thread lock `beginTurn` takes: a compare-and-set on its `createdAt` (the
   * turn start) as last read, moved to now — so of two waiters only one
   * wins, and the claimed turn is live again for the other. `superseded`
   * when a newer message exists: a later question has moved on, and moving
   * this row's `createdAt` would reorder the history.
   */
  claimStaleTurn(
    conversationId: string,
    messageId: string,
    seenCreatedAt: Date,
  ): Promise<'claimed' | 'lost' | 'superseded'> {
    return this.prisma.$transaction(async (tx) => {
      // eslint-disable-next-line local/soft-delete-write-where -- turn lock on a thread the caller read live; serialises waiters only (#280)
      await tx.aiConversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      });
      const newest = await tx.aiMessage.findFirst({
        where: { conversationId },
        select: { id: true },
        orderBy: [{ createdAt: 'desc' }, { role: 'desc' }],
      });
      if (newest?.id !== messageId) return 'superseded';

      const claimed = await tx.aiMessage.updateMany({
        where: { id: messageId, status: 'COMPLETE', content: '', createdAt: seenCreatedAt },
        data: { createdAt: new Date(Math.max(Date.now(), seenCreatedAt.getTime() + 1)) },
      });
      return claimed.count === 1 ? 'claimed' : 'lost';
    });
  }

  /**
   * The question before `content` in a thread, or `null` — what a unified
   * turn's short follow-up may refer back to. The newest stored question
   * that is not `content` itself: a retry (or a double submit) of a failed
   * turn finds its own question already stored, and must be classified
   * exactly as it was the first time. The caller has already checked
   * ownership (`header`).
   */
  async previousQuestion(conversationId: string, content: string): Promise<string | null> {
    const row = await this.prisma.db.aiMessage.findFirst({
      where: { conversationId, role: 'USER', content: { not: content } },
      select: { content: true },
      orderBy: { createdAt: 'desc' },
    });
    return row?.content ?? null;
  }

  /**
   * The newest `limit` turns, oldest first, as the provider should see them:
   * only turns that were answered. An assistant row that is not `COMPLETE`
   * (or is empty) is dropped, and so is the USER question it was meant to
   * answer (`turnsForModel`). `excludeMessageId` is the in-flight placeholder of the
   * current turn: it is left out, and the current question (now without a
   * following answer) is kept. Escalation turns are included as said.
   */
  async turnsFor(
    conversationId: string,
    limit: number,
    excludeMessageId?: string,
  ): Promise<readonly PatientMessageRow[]> {
    const rows = await this.prisma.db.aiMessage.findMany({
      where: {
        conversationId,
        ...(excludeMessageId === undefined ? {} : { id: { not: excludeMessageId } }),
      },
      select: MESSAGE_SELECT,
      orderBy: [{ createdAt: 'desc' }, { role: 'desc' }],
      take: limit,
    });

    return turnsForModel([...rows].reverse(), isAnswered);
  }
}

/** An assistant row that finished and said something. */
function isAnswered(row: PatientMessageRow): boolean {
  return row.status === 'COMPLETE' && row.content.trim() !== '';
}

/**
 * The placeholder `beginTurn` opens a turn with, before `finishMessage`:
 * `COMPLETE` and empty. A row a crash left this way looks the same; the
 * caller's bounded wait takes such a row over.
 */
export function isInFlight(row: PatientMessageRow): boolean {
  return row.status === 'COMPLETE' && row.content === '';
}
