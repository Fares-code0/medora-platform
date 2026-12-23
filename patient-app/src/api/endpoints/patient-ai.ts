import { z } from 'zod';

import { envelopeSchema, parseResponse } from '@/schemas/envelope';

import { apiClient } from '../client';
import { readSseFrames } from '../sse';

/**
 * The patient assistant — `/me/ai/conversations`.
 *
 *   POST   /me/ai/conversations               { mode } → the conversation
 *   GET    /me/ai/conversations               the caller's own
 *   GET    /me/ai/conversations/{id}          one, with its messages
 *   DELETE /me/ai/conversations/{id}          soft delete
 *   POST   /me/ai/conversations/{id}/messages { content, locale? } → text/event-stream
 *
 * These are NOT the doctor's `/ai/conversations`: patients hold no
 * `ai.use` permission and never reach that tree.
 *
 * ── Two modes, fixed at creation ─────────────────────────────────────
 *
 * `general` never loads any patient data. `personal` is grounded in the
 * patient's own appointments, test status and insurance — no record, no
 * result — assembled and audited SERVER-side on every turn. The mode is
 * chosen by the patient (a general chat is the default; a personal one is
 * an explicit opt-in) and cannot be changed afterwards; this module never
 * sends a patient datum itself, and sends no mode but these two.
 *
 * ── The stream ───────────────────────────────────────────────────────
 *
 * Frames mirror the doctor route's: `event: delta` `{ text }` repeated,
 * then `event: done` `{ messageId, status, error }`. A red-flag message
 * is answered by the server WITHOUT calling the model and arrives as the
 * same frames with `escalated: true` (on `done`, or on an `escalation`
 * frame carrying `{ text }`); this client does not classify anything.
 * Unknown frame names are ignored, so an additive server change does not
 * break an older app.
 */

export const AI_MODES = ['general', 'personal'] as const;
export type WireAiMode = (typeof AI_MODES)[number];

/**
 * The UI language, sent with every turn (audit R-12). The server's
 * `sendPatientMessageSchema` takes `locale: 'en' | 'ar'` (optional, and
 * `.strict()`, so nothing else) and uses it for the answer and for the
 * fixed escalation copy; without it an Arabic-UI patient got English.
 * The create route takes `{ mode }` only and is `.strict()`, so the
 * locale is never sent there.
 */
export type WireAiLocale = 'en' | 'ar';

/** What this client will SEND: only ever one of the two modes. */
function toWireMode(value: string): WireAiMode {
  return value === 'personal' ? 'personal' : 'general';
}

/**
 * What a response may carry. A mode this client does not know (an
 * additive server change) is read as `unknown` rather than failing the
 * whole list; the screens show it neutrally and never send it back.
 */
export type WireAiConversationMode = WireAiMode | 'unknown';

function readMode(value: string): WireAiConversationMode {
  return value === 'personal' || value === 'general' ? value : 'unknown';
}

const conversationSchema = z.object({
  id: z.string().min(1),
  mode: z.string().transform(readMode),
  createdAt: z.string().min(1),
  /** Last activity; absent on an older server, then `createdAt` stands in. */
  updatedAt: z.string().min(1).nullable().optional(),
  title: z.string().nullable().optional(),
});

const messageSchema = z.object({
  id: z.string().min(1),
  // The doctor route stores `USER`/`ASSISTANT`; read either case.
  role: z.string().transform((value) => value.toLowerCase()),
  content: z.string(),
  createdAt: z.string().min(1),
  escalated: z.boolean().optional().default(false),
  /** `complete` | `stopped` | `error`; absent on an older server. */
  status: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});

const conversationDetailSchema = conversationSchema.extend({
  messages: z.array(messageSchema).optional().default([]),
});

/** A bare array or a paginated envelope: the list route's shape is the server's to choose. */
const conversationListSchema = z.union([
  z.array(conversationSchema),
  z.object({ items: z.array(conversationSchema) }).transform((page) => page.items),
]);

export type WireAiConversation = z.infer<typeof conversationSchema>;
export type WireAiConversationDetail = z.infer<typeof conversationDetailSchema>;

export type AiStreamEvent =
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'escalation'; readonly text: string }
  | {
      readonly type: 'done';
      readonly messageId: string | null;
      readonly status: string;
      readonly error: string | null;
      readonly escalated: boolean;
    };

const deltaSchema = z.object({ text: z.string() });
const escalationFrameSchema = z.object({ text: z.string().optional(), content: z.string().optional() });
const doneSchema = z.object({
  messageId: z.string().nullable().optional(),
  status: z.string().optional(),
  error: z.string().nullable().optional(),
  escalated: z.boolean().optional(),
});

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

export const patientAiEndpoints = {
  async createConversation(mode: WireAiMode) {
    // The server's create schema is strict and the mode is required;
    // nothing but these two values is ever sent.
    const raw = await apiClient.post<unknown>('me/ai/conversations', {
      mode: toWireMode(mode),
    });
    return parseResponse(
      'POST /me/ai/conversations',
      envelopeSchema(conversationSchema),
      raw,
    );
  },

  async listConversations() {
    const raw = await apiClient.get<unknown>('me/ai/conversations');
    return parseResponse(
      'GET /me/ai/conversations',
      envelopeSchema(conversationListSchema),
      raw,
    );
  },

  async getConversation(id: string) {
    const raw = await apiClient.get<unknown>(`me/ai/conversations/${encodeURIComponent(id)}`);
    return parseResponse(
      'GET /me/ai/conversations/{id}',
      envelopeSchema(conversationDetailSchema),
      raw,
    );
  },

  async deleteConversation(id: string): Promise<void> {
    await apiClient.delete<unknown>(`me/ai/conversations/${encodeURIComponent(id)}`);
  },

  /**
   * Sends one turn and yields the reply as it arrives.
   *
   * The refusals (503 `service_unavailable`, 409 `patient_not_linked`,
   * 404) are thrown by `openStream` before the first yield, as ordinary
   * `ApiError`s. A frame whose payload does not parse is skipped rather
   * than failing the turn: one malformed delta must not discard a reply
   * the patient is already reading. A `done` frame that does not parse
   * ends the turn as failed.
   */
  async *sendMessage(
    conversationId: string,
    content: string,
    signal?: AbortSignal,
    locale?: WireAiLocale,
  ): AsyncGenerator<AiStreamEvent> {
    const response = await apiClient.openStream(
      `me/ai/conversations/${encodeURIComponent(conversationId)}/messages`,
      locale === undefined ? { content } : { content, locale },
      signal === undefined ? {} : { signal },
    );

    for await (const frame of readSseFrames(response)) {
      const payload = parseJson(frame.data);
      if (frame.event === 'delta') {
        const parsed = deltaSchema.safeParse(payload);
        if (parsed.success) yield { type: 'delta', text: parsed.data.text };
      } else if (frame.event === 'escalation') {
        const parsed = escalationFrameSchema.safeParse(payload);
        const text = parsed.success ? (parsed.data.text ?? parsed.data.content) : undefined;
        if (text !== undefined) yield { type: 'escalation', text };
      } else if (frame.event === 'done') {
        const parsed = doneSchema.safeParse(payload);
        // How the turn ended cannot be read, so it is not called finished.
        const data: z.infer<typeof doneSchema> = parsed.success ? parsed.data : { status: 'ERROR' };
        yield {
          type: 'done',
          messageId: data.messageId ?? null,
          status: data.status ?? 'COMPLETE',
          error: data.error ?? null,
          escalated: data.escalated ?? false,
        };
        return;
      }
    }
  },
};
