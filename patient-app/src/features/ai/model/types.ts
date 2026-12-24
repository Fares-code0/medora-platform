/**
 * The patient assistant's vocabulary — one assistant, two kinds of chat.
 *
 * ── One assistant, "Medora AI"; the mode is a property of a chat ─────
 *
 * - **`general`** — the default. General health information. It is
 *   given NO patient data, by the server, in any turn.
 * - **`personal`** — started only by the patient's explicit opt-in. The
 *   server attaches their appointments, the status of their tests, and
 *   the insurance on file to every turn of THAT conversation. **Not**
 *   their results and **not** their medical record — neither is exposed
 *   to anyone through this app (ADR-050, ADR-031). It needs a linked
 *   account.
 *
 * The mode is fixed when the conversation is created (a general chat can
 * never become personal; the opt-in starts a new one) and is never
 * inferred from what the patient types. This client sends no patient data
 * of its own in either mode; what a personal chat is grounded in is
 * assembled and audited server-side.
 *
 * ── What this client does NOT do ─────────────────────────────────────
 *
 * It does not classify symptoms, detect emergencies, script a reply or
 * keep a transcript on the device. Red-flag detection runs on the server
 * BEFORE the model and answers with a fixed escalation message; the
 * client renders what it is given and puts the Emergency screen one tap
 * away. `ai-honesty.test.ts` holds those lines.
 */

export const AI_MODES = ['general', 'personal'] as const;
export type AiMode = (typeof AI_MODES)[number];

/**
 * What a conversation is DISPLAYED as. A mode this client does not know
 * (an additive server change) is `unknown`: shown neutrally, with no
 * claim about whether the patient's records are used and no opt-in. It is
 * never sent anywhere — only `AiMode` is.
 */
export type AiConversationMode = AiMode | 'unknown';

/** Who said it. Rendered as text, never by alignment or colour alone (WCAG 1.4.1). */
export type AiAuthor = 'patient' | 'assistant';

/** The longest message the server accepts. The composer enforces it. */
export const AI_MESSAGE_MAX_LENGTH = 2000;

export interface AiConversationSummary {
  readonly id: string;
  readonly mode: AiConversationMode;
  readonly title: string | null;
  /** ISO-8601 instant. */
  readonly createdAt: string;
  /** ISO-8601 instant of the last activity; `createdAt` when the server sent none. */
  readonly updatedAt: string;
}

/** One rendered turn. */
export interface AiMessage {
  readonly id: string;
  readonly author: AiAuthor;
  readonly body: string;
  /** ISO-8601 instant. Formatted by `utils/datetime`, never computed here. */
  readonly at: string;
  /**
   * The SERVER's red-flag pre-check fired and this is its fixed
   * escalation message, not model output. Rendered prominently with the
   * Emergency route attached.
   */
  readonly escalated?: boolean;
  /**
   * An assistant reply the server has not finished writing: empty, no
   * error, and `complete` or no status. A `stopped` or `error` message is
   * never pending — it will not change. Drawn as the typing indicator,
   * not as an empty bubble.
   */
  readonly pending?: boolean;
  /**
   * An assistant reply that ended before it was finished: stopped, failed,
   * or cut off. The transcript says so, so a partial answer about somebody's
   * health is never read as a whole one. Its `body` may be empty.
   */
  readonly incomplete?: boolean;
}

export interface AiConversation extends AiConversationSummary {
  readonly messages: readonly AiMessage[];
}

/** One frame of a reply, as the port yields it. */
export type AiTurnEvent =
  | { readonly type: 'delta'; readonly text: string }
  | { readonly type: 'escalation'; readonly text: string }
  | {
      readonly type: 'done';
      readonly messageId: string | null;
      readonly status: string;
      readonly error: string | null;
      readonly escalated: boolean;
    };

export interface AiService {
  createConversation(mode: AiMode): Promise<AiConversationSummary>;
  listConversations(): Promise<readonly AiConversationSummary[]>;
  getConversation(id: string): Promise<AiConversation>;
  deleteConversation(id: string): Promise<void>;
  /**
   * Yields the reply as it arrives; rejects before the first yield on a refusal.
   * `locale` is the UI language: the server answers, and escalates, in it (R-12).
   */
  sendMessage(
    conversationId: string,
    content: string,
    signal?: AbortSignal,
    locale?: 'en' | 'ar',
  ): AsyncIterable<AiTurnEvent>;
}

/**
 * What the composer and the transcript are doing.
 *
 * - `idle` — waiting for the patient.
 * - `sending` — the turn has left the composer; nothing has come back.
 * - `responding` — a reply is arriving. What the typing indicator draws.
 * - `failed` — the turn did not complete and can be retried.
 * - `unavailable` — the server answered 503: no assistant is configured.
 *   Not an error to retry past, and deliberately its own state.
 * - `rate_limited` — the server answered 429, or 503 because its limiter
 *   could not count. Retryable, but only once
 *   its `Retry-After` has passed; the screen says how long.
 */
export type AiTurnState =
  'idle' | 'sending' | 'responding' | 'failed' | 'unavailable' | 'rate_limited';
