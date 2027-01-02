/**
 * Assistant persistence (RM M16.2, M16.5, DB §H1–H4).
 *
 * ## Containment is structural here, and it is the point (M16.6)
 *
 * > "The AI module has **no write access to clinical tables**. Saving to
 * > a record happens only through M12.6 notes with `aiAssisted: true`."
 *
 * Every write below names `aiConversation`, `aiMessage` or
 * `aiUserSetting`. There is no method on this class that writes a
 * clinical table, and the clinical reads that do exist —
 * `ai-context.repository.ts` — are a separate class with no write
 * methods at all, so "the assistant cannot write to a chart" is
 * something a reader can check by looking rather than something a
 * comment promises. `ai-containment.spec.ts` asserts it mechanically,
 * against the source, so a later edit cannot quietly add one.
 *
 * ## Soft delete, because a patient-bound thread carries PHI
 *
 * DB §7 makes `ai_conversations` soft-delete and the schema's own
 * comment says why. `deletedAt` is filtered on every read, so a deleted
 * thread is gone from the API while the row — and the audit trail of
 * what was asked about a patient — survives.
 */

import { Injectable } from '@nestjs/common';

import type {
  AiChatRole,
  AiContextMode,
  AiMessageStatus,
  Prisma,
} from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';

import { messageCounts, withLoadedCount } from './ai-message-counts';
import { turnsForModel } from './ai-turns';

/**
 * Live clinician rows only. Repeated as a constant so no read can forget it.
 *
 * `patientMode: null` (ADR-050): a patient's own assistant thread lives in
 * the same table and is never listed, opened, edited, deleted or rated
 * through the clinician routes, whoever asks.
 */
const LIVE = { deletedAt: null, patientMode: null } as const;

/** Whose threads are asked for, and the hospital they work in now. */
export interface ThreadReader {
  readonly ownerId: string;
  /** `PatientScopeService.clinicalHospitalOf`; `null` without unambiguous standing. */
  readonly hospitalId: string | null;
}

/**
 * The caller's own threads that belong to where they work now (OD-12;
 * AI_CHECKLIST.md C1, T6). A thread bound to a patient belongs to the
 * hospital the patient was reached at, and is found only while its owner
 * works there; a thread bound to nobody has no hospital and stays with its
 * owner. No current hospital matches no patient-bound thread, and a legacy
 * patient-bound row with no hospital matches none (IMPLEMENTATION_CONTRACTS.md
 * §7).
 */
function visibleTo(reader: ThreadReader) {
  return {
    ownerId: reader.ownerId,
    OR: [
      { patientId: null, contextMode: 'GENERAL' },
      ...(reader.hospitalId === null ? [] : [{ hospitalId: reader.hospitalId }]),
    ],
  } satisfies Prisma.AiConversationWhereInput;
}

/**
 * The shape of `ai_conversations.id`. A path parameter that is not one
 * names no thread — answered "not found" here, as every other repository
 * does, rather than handed to PostgreSQL as a uuid cast that fails with a
 * 500 (API contract audit, 2026-11-14).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MESSAGE_SELECT = {
  id: true,
  role: true,
  content: true,
  status: true,
  error: true,
  feedback: true,
  createdAt: true,
} satisfies Prisma.AiMessageSelect;

const CONVERSATION_SELECT = {
  id: true,
  title: true,
  contextMode: true,
  refPublicId: true,
  favorite: true,
  createdAt: true,
  updatedAt: true,
  patient: { select: { publicId: true, fullName: true } },
} satisfies Prisma.AiConversationSelect;

const DETAIL_SELECT = {
  ...CONVERSATION_SELECT,
  messages: { select: MESSAGE_SELECT, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.AiConversationSelect;

/**
 * `_count.messages` is attached here rather than selected through Prisma's
 * `_count`: Prisma compiles a relation count to a LEFT JOIN against
 * `SELECT conversation_id, COUNT(*) FROM ai_messages GROUP BY 1` — every
 * message in the table, aggregated for every request. Measured
 * (database performance review 2026-11-28, 50k messages): 22 ms as the
 * owner, 455 ms under RLS for a 25-thread list. Counting only the listed
 * threads (`messageCounts`) or the loaded turns (detail) is exact and
 * bounded by the page.
 */
type MessageCount = { readonly _count: { readonly messages: number } };

export type ConversationRow = Prisma.AiConversationGetPayload<{
  select: typeof CONVERSATION_SELECT;
}> &
  MessageCount;
export type ConversationDetailRow = Prisma.AiConversationGetPayload<{
  select: typeof DETAIL_SELECT;
}> &
  MessageCount;
export type MessageRow = Prisma.AiMessageGetPayload<{ select: typeof MESSAGE_SELECT }>;

const HEADER_SELECT = {
  id: true,
  title: true,
  contextMode: true,
  refPublicId: true,
  patient: { select: { publicId: true } },
} satisfies Prisma.AiConversationSelect;

export type HeaderRow = Prisma.AiConversationGetPayload<{ select: typeof HEADER_SELECT }>;

@Injectable()
export class AiConversationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** API §11.1 — the caller's own threads, newest activity first. */
  async list(
    reader: ThreadReader,
    criteria: { readonly q?: string | undefined; readonly favorite?: boolean | undefined },
  ): Promise<readonly ConversationRow[]> {
    const rows = await this.prisma.db.aiConversation.findMany({
      where: {
        // Ownership first. A thread belongs to the doctor who opened it; a
        // colleague sharing the patient has no business reading their
        // working notes with an assistant.
        ...LIVE,
        ...visibleTo(reader),
        ...(criteria.favorite === undefined ? {} : { favorite: criteria.favorite }),
        ...(criteria.q === undefined
          ? {}
          : {
              // Title only. Searching message bodies would make `?q=`
              // a PHI search surface across every thread the caller
              // owns, and the frontend's own list filters on title.
              title: { contains: criteria.q, mode: 'insensitive' as const },
            }),
      },
      select: CONVERSATION_SELECT,
      orderBy: { updatedAt: 'desc' },
      take: 200,
    });
    const counts = await messageCounts(
      this.prisma,
      rows.map((row) => row.id),
    );
    return rows.map((row) => ({ ...row, _count: { messages: counts.get(row.id) ?? 0 } }));
  }

  /** API §11.2 — one thread with its turns. */
  async detail(reader: ThreadReader, conversationId: string): Promise<ConversationDetailRow | null> {
    if (!UUID.test(conversationId)) return null;
    const row = await this.prisma.db.aiConversation.findFirst({
      where: { ...LIVE, ...visibleTo(reader), id: conversationId },
      select: DETAIL_SELECT,
    });
    // Every turn is loaded (no filter on `messages`), so the count is its length.
    return row === null ? null : withLoadedCount(row);
  }

  /**
   * The header, for a check before a write.
   *
   * The patient comes back as its **handle**, not its uuid, because the
   * only consumer is `AiContextService.reresolve`, which speaks the same
   * `{ mode, patientId, refId }` vocabulary the client does — passing it
   * a uuid would mean translating back at the call site, which is where
   * a `PT-…` and a uuid get confused.
   */
  header(reader: ThreadReader, conversationId: string): Promise<HeaderRow | null> {
    if (!UUID.test(conversationId)) return Promise.resolve(null);
    return this.prisma.db.aiConversation.findFirst({
      where: { ...LIVE, ...visibleTo(reader), id: conversationId },
      select: HEADER_SELECT,
    });
  }

  /** API §11.1 — `POST /ai/conversations`. */
  async create(input: {
    readonly ownerId: string;
    readonly title: string;
    readonly contextMode: AiContextMode;
    readonly patientId: string | null;
    readonly refPublicId: string | null;
    /** The hospital the patient was reached at (F-06); a patient-free thread has none. */
    readonly chart: {
      readonly hospitalId: string;
      readonly hospitalMedicalRecordId: string;
    } | null;
  }): Promise<ConversationDetailRow> {
    const row = await this.prisma.db.aiConversation.create({
      data: {
        ownerId: input.ownerId,
        ...(input.patientId === null || input.chart === null
          ? {}
          : {
              hospitalId: input.chart.hospitalId,
              hospitalMedicalRecordId: input.chart.hospitalMedicalRecordId,
            }),
        title: input.title,
        contextMode: input.contextMode,
        ...(input.patientId === null ? {} : { patientId: input.patientId }),
        ...(input.refPublicId === null ? {} : { refPublicId: input.refPublicId }),
      },
      select: DETAIL_SELECT,
    });
    return withLoadedCount(row);
  }

  /** API §11.1 — `PATCH …/{id}`. Title and favourite only; see the schema. */
  async update(
    reader: ThreadReader,
    conversationId: string,
    patch: { readonly title?: string | undefined; readonly favorite?: boolean | undefined },
  ): Promise<ConversationDetailRow | null> {
    if (!UUID.test(conversationId)) return null;
    const updated = await this.prisma.db.aiConversation.updateMany({
      where: { ...LIVE, ...visibleTo(reader), id: conversationId },
      data: {
        ...(patch.title === undefined ? {} : { title: patch.title }),
        ...(patch.favorite === undefined ? {} : { favorite: patch.favorite }),
      },
    });

    if (updated.count === 0) return null;

    return this.detail(reader, conversationId);
  }

  /**
   * API §11.1 — `DELETE …/{id}`, soft.
   *
   * `updateMany` on the base client rather than `db.delete`: the
   * soft-delete extension would do the same thing, and writing it out
   * here keeps the one place a thread disappears visible. Returns
   * whether a row was actually hidden, so a second delete answers 404
   * rather than reporting success for nothing.
   */
  async softDelete(reader: ThreadReader, conversationId: string): Promise<boolean> {
    if (!UUID.test(conversationId)) return false;
    const updated = await this.prisma.db.aiConversation.updateMany({
      where: { ...LIVE, ...visibleTo(reader), id: conversationId },
      data: { deletedAt: new Date() },
    });

    return updated.count > 0;
  }

  /**
   * Appends a turn and touches the thread, in one transaction.
   *
   * `updatedAt` is what the list orders by, so a thread whose message
   * landed but whose timestamp did not would sink down the sidebar
   * while holding the newest answer.
   */
  async appendMessage(input: {
    readonly conversationId: string;
    readonly role: AiChatRole;
    readonly content: string;
    readonly status: AiMessageStatus;
    readonly error: string | null;
  }): Promise<MessageRow> {
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.aiMessage.create({
        data: {
          conversationId: input.conversationId,
          role: input.role,
          content: input.content,
          status: input.status,
          ...(input.error === null ? {} : { error: input.error }),
        },
        select: MESSAGE_SELECT,
      });

      // eslint-disable-next-line local/soft-delete-write-where -- touches updatedAt of a thread the service read live before this turn; filtering would turn a delete racing a stream into P2025/500 instead of the stored turn (#280)
      await tx.aiConversation.update({
        where: { id: input.conversationId },
        data: { updatedAt: new Date() },
      });

      return message;
    });
  }

  /** Replaces a streamed answer's body once the stream ends. */
  finishMessage(input: {
    readonly messageId: string;
    readonly content: string;
    readonly status: AiMessageStatus;
    readonly error: string | null;
  }): Promise<MessageRow> {
    return this.prisma.db.aiMessage.update({
      where: { id: input.messageId },
      data: {
        content: input.content,
        status: input.status,
        error: input.error,
      },
      select: MESSAGE_SELECT,
    });
  }

  /**
   * The turns to send the model, oldest first, starting with a question. An
   * answer that failed or is empty is dropped with its question. One the
   * doctor stopped is kept: they read it and may refer to it.
   */
  turnsFor(conversationId: string, limit: number): Promise<readonly MessageRow[]> {
    return this.prisma.db.aiMessage
      .findMany({
        where: { conversationId },
        select: MESSAGE_SELECT,
        // Newest `limit` turns, then reversed: a long thread sends the
        // model its recent history, not its opening. Taking the oldest
        // would give the model the least relevant window.
        orderBy: { createdAt: 'desc' },
        take: limit,
      })
      .then((rows) =>
        turnsForModel([...rows].reverse(), (row) => row.status !== 'ERROR' && row.content.trim() !== ''),
      );
  }

  /**
   * API §11.7 — the thumbs.
   *
   * Scoped through the owning conversation rather than by message id
   * alone: a message id is a uuid a caller could otherwise guess at, and
   * rating someone else's answer would write to a thread they cannot
   * read.
   */
  async rateMessage(
    reader: ThreadReader,
    messageId: string,
    rating: number,
  ): Promise<MessageRow | null> {
    const updated = await this.prisma.db.aiMessage.updateMany({
      where: {
        id: messageId,
        // Only an assistant turn can be rated: a thumb on the doctor's
        // own question is a rating of themselves.
        role: 'ASSISTANT',
        conversation: { ...LIVE, ...visibleTo(reader) },
      },
      data: { feedback: rating },
    });

    if (updated.count === 0) return null;

    return this.prisma.db.aiMessage.findUnique({
      where: { id: messageId },
      select: MESSAGE_SELECT,
    });
  }
}
