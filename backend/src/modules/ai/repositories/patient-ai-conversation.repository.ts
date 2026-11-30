/**
 * Patient assistant persistence (ADR-050).
 *
 * The same `ai_conversations` / `ai_messages` tables as the clinician
 * assistant, told apart by `patient_mode`: NULL on every clinician thread,
 * `general` | `personal` on a patient's. Every read and write here is keyed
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

import type { AiChatRole, AiMessageStatus, Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';

import { messageCounts, withLoadedCount } from './ai-message-counts';

export type PatientAiMode = 'general' | 'personal';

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

  /** Appends a turn and touches the thread, in one transaction. */
  async appendMessage(input: {
    readonly conversationId: string;
    readonly role: AiChatRole;
    readonly content: string;
    readonly status: AiMessageStatus;
    readonly escalated?: boolean;
  }): Promise<PatientMessageRow> {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.aiMessage.create({
        data: {
          conversationId: input.conversationId,
          role: input.role,
          content: input.content,
          status: input.status,
          escalated: input.escalated ?? false,
        },
        select: MESSAGE_SELECT,
      });

      await tx.aiConversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      });

      return message;
    });
  }

  finishMessage(input: {
    readonly messageId: string;
    readonly content: string;
    readonly status: AiMessageStatus;
    readonly error: string | null;
  }): Promise<PatientMessageRow> {
    return this.prisma.db.aiMessage.update({
      where: { id: input.messageId },
      data: { content: input.content, status: input.status, error: input.error },
      select: MESSAGE_SELECT,
    });
  }

  /** The newest `limit` turns, oldest first. Escalation turns are included as said. */
  turnsFor(conversationId: string, limit: number): Promise<readonly PatientMessageRow[]> {
    return this.prisma.db.aiMessage
      .findMany({
        where: { conversationId },
        select: MESSAGE_SELECT,
        orderBy: { createdAt: 'desc' },
        take: limit,
      })
      .then((rows) => [...rows].reverse());
  }
}
