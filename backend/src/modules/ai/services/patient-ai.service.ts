/**
 * The patient assistant, Medora AI (ADR-050, contract §6, amended
 * 2026-12-12): one identity, one service, no shared prompt with the
 * clinician assistant.
 *
 * ## Thread modes
 *
 * - **`unified`** — every thread created since the amendment (and the
 *   default when `mode` is omitted). Per message, `classifyPatientIntent`
 *   decides which approved categories the message asks about; only those
 *   are read, audited and attached. A general question attaches nothing;
 *   an ambiguous own-data question attaches nothing and the model is told
 *   to ask which; an unlinked account gets an honest "not linked" answer
 *   instead of a 409.
 * - **`general`** / **`personal`** — legacy threads, unchanged: general is
 *   never given patient data, personal reads all three categories and
 *   needs a linked account (409 `patient_not_linked`).
 *
 * ## Who may call it
 *
 * A principal whose role is `patient`, and nobody else (403 `patient_only`).
 * Patients hold no `ai.use`, so they never reach `/ai/conversations`; and
 * clinicians never reach these routes. Threads are owner-only: someone
 * else's thread, a clinician's thread and an unknown id all answer 404.
 *
 * ## A send, in order
 *
 * 0. Over the send limit, or nothing can count it (#269): refused, unless the
 *    message matches the red-flag check. Then the fixed escalation answer is
 *    sent and nothing is stored, so the limit still bounds what is written.
 * 1. Ownership (404).
 * 2. **Red-flag pre-check** — deterministic, before anything else that could
 *    fail. On a match: the question and a fixed, localised escalation answer
 *    are persisted together (`escalated: true`), and the gateway is **not**
 *    called. If they cannot be stored, the answer is sent all the same.
 *    This runs even with no provider configured.
 * 3. Unconfigured gateway → 503 `service_unavailable`, nothing persisted —
 *    the model is never faked.
 * 4. Personal mode, or a unified message that asks about the patient's own
 *    data: the patient-facing context (only the asked-for categories, for
 *    unified) is re-read from the session and audited
 *    (`patient_ai.context.read`).
 * 5. The question is persisted (or, on a retry of a failed turn, reused),
 *    then the answer streams (`delta` frames,
 *    then `done`), finishing as `complete` | `stopped` | `error` exactly as
 *    the clinician path does.
 *
 * The transcript log records shape only (M37.3): no text, no patient id.
 */

import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { AI_GATEWAY, aiFailureCode, AiTranscriptLog, type AiGatewayPort } from '../../../shared/ai';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import type {
  PatientAiConversationCreated,
  PatientAiConversationDetailView,
  PatientAiConversationView,
  PatientAiMessageView,
} from '../dto/patient-ai.dto';
import type {
  CreatePatientConversationInput,
  SendPatientMessageInput,
} from '../dto/patient-ai.schema';
import {
  isInFlight,
  PatientAiConversationRepository,
  type PatientAiMode,
  type PatientMessageRow,
  type PatientThreadRow,
} from '../repositories/patient-ai-conversation.repository';
import { titleFromMessage } from './ai-prompt.builder';
import { AiSettingsService } from './ai-settings.service';
import { PatientAiContextService } from './patient-ai-context.service';
import { classifyPatientIntent, type PatientIntent } from './patient-ai-intent';
import {
  buildGeneralPatientPrompt,
  buildPersonalPatientPrompt,
  buildUnifiedPatientPrompt,
  PATIENT_PLACEHOLDER_TITLE,
  type PatientAiLocale,
} from './patient-ai-prompt.builder';
import { detectRedFlag, ESCALATION_MESSAGE } from './patient-ai-red-flags';

const PATIENT_ROLE = 'patient';
const TURN_WINDOW = 20;
const TEMPERATURE = 0.3;
const MAX_OUTPUT_TOKENS = 1_000;
/**
 * M2 — a placeholder whose turn started (its `createdAt`, moved on a
 * claim) longer ago than this is treated as abandoned (a crash, or a stream that outlived any
 * provider call) and taken over; a younger one is waited for and replayed.
 * How often the wait looks. Technical bounds, not a product rule.
 */
const IN_FLIGHT_STALE_MS = 120_000;
const IN_FLIGHT_POLL_MS = 250;

/** One SSE frame. `done.escalated` is true on the red-flag answer. */
export type PatientAiStreamEvent =
  | { readonly type: 'delta'; readonly text: string }
  | {
      readonly type: 'done';
      /** `null` for an emergency answer that is not stored: sent past the rate limit, or the write failed. */
      readonly messageId: string | null;
      readonly status: string;
      readonly error: string | null;
      readonly escalated: boolean;
    };

@Injectable()
export class PatientAiService {
  private readonly logger = new Logger(PatientAiService.name);

  constructor(
    private readonly conversations: PatientAiConversationRepository,
    private readonly context: PatientAiContextService,
    private readonly settings: AiSettingsService,
    private readonly transcript: AiTranscriptLog,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
    @Inject(AI_GATEWAY) private readonly gateway: AiGatewayPort,
  ) {}

  async list(user: AuthenticatedUser): Promise<readonly PatientAiConversationView[]> {
    requirePatient(user);
    const rows = await this.conversations.list(user.id);

    return rows.map(toView);
  }

  async detail(
    user: AuthenticatedUser,
    conversationId: string,
  ): Promise<PatientAiConversationDetailView> {
    requirePatient(user);
    const row = await this.conversations.detail(user.id, conversationId);
    if (row === null) throw notFound();

    return { ...toView(row), messages: row.messages.map(toMessageView) };
  }

  async create(
    user: AuthenticatedUser,
    input: CreatePatientConversationInput,
  ): Promise<PatientAiConversationCreated> {
    requirePatient(user);

    // A legacy personal thread needs a linked record to have anything to
    // say; refusing now lets an older app show its linking screen. Unified
    // threads need no link: an unlinked account is answered honestly.
    const mode = input.mode ?? 'unified';
    if (mode === 'personal') await this.context.requireLinkedPatient(user);

    const row = await this.conversations.create({
      ownerId: user.id,
      mode,
      title: PATIENT_PLACEHOLDER_TITLE,
    });

    await this.audit.record({
      action: 'patient_ai.conversation.create',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'ai_conversation',
      entityId: row.id,
      metadata: { mode },
    });

    return {
      id: row.id,
      mode: modeOf(row),
      createdAt: row.createdAt.toISOString(),
      title: row.title,
    };
  }

  async remove(user: AuthenticatedUser, conversationId: string): Promise<void> {
    requirePatient(user);
    const removed = await this.conversations.softDelete(user.id, conversationId);
    if (!removed) throw notFound();

    await this.audit.record({
      action: 'patient_ai.conversation.delete',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'ai_conversation',
      entityId: conversationId,
    });
  }

  /** Streams one exchange; see the file header for the order of the checks. */
  async *send(
    user: AuthenticatedUser,
    conversationId: string,
    input: SendPatientMessageInput,
    signal: AbortSignal,
    limitRefusal?: AppException,
  ): AsyncGenerator<PatientAiStreamEvent> {
    requirePatient(user);
    const emergency = detectRedFlag(input.content) !== null;
    if (limitRefusal !== undefined && !emergency) throw limitRefusal;

    const header = await this.conversations.header(user.id, conversationId);
    if (header === null) throw notFound();

    const mode = modeOf(header);
    // Settings that cannot be read must not hold back an emergency answer.
    const locale =
      input.locale ??
      (await this.preferredLocale(user.id).catch((cause: unknown): PatientAiLocale => {
        if (emergency) return 'en';
        throw cause;
      }));
    const startedAt = Date.now();

    // 2. The red-flag pre-check, before the gateway and before the
    //    configuration check: an emergency is answered on every deployment.
    if (emergency && limitRefusal !== undefined) {
      yield { type: 'delta', text: ESCALATION_MESSAGE[locale] };
      yield { type: 'done', messageId: null, status: 'complete', error: null, escalated: true };
      return;
    }
    if (emergency) {
      const text = ESCALATION_MESSAGE[locale];
      // The safety text does not depend on the exchange being stored: when a
      // write fails it is still sent, as an answer that was not kept.
      let messageId: string | null = null;
      try {
        messageId = await this.conversations.appendEscalation({
          conversationId,
          question: input.content,
          answer: text,
        });
        await this.nameThread(user.id, header, input.content);
      } catch (cause) {
        // The class of the failure only: its message can quote the patient.
        this.logger.error({
          event: 'patient_ai.escalation_store_failed',
          conversationId,
          error: cause instanceof Error ? cause.name : 'unknown',
        });
      }

      // Shape only. The matched category is deliberately not logged or
      // audited: "this patient mentioned suicide" is itself health data.
      this.transcript.record({
        conversationId,
        userId: user.id,
        patientBound: mode === 'personal',
        contextMode: `patient_${mode}`,
        promptChars: input.content.length,
        completionChars: text.length,
        durationMs: Date.now() - startedAt,
        outcome: 'escalated',
      });

      yield { type: 'delta', text };
      yield { type: 'done', messageId, status: 'complete', error: null, escalated: true };
      return;
    }

    // 3. No provider → an honest 503 before anything is written.
    if (!this.gateway.describe().configured) throw unconfigured();

    // 4. Context: legacy personal re-reads all of it every turn; unified
    //    reads only what this message asks for (and the classification
    //    grants nothing — `load` still resolves the caller's own record
    //    from the session first); legacy general reads nothing, ever.
    let patientBound = mode === 'personal';
    let system: string;
    if (mode === 'personal') {
      system = buildPersonalPatientPrompt(await this.context.load(user, conversationId), locale);
    } else if (mode === 'unified') {
      const previous = await this.conversations.previousQuestion(conversationId, input.content);
      const intent = classifyPatientIntent(input.content, previous ?? undefined);
      const built = await this.unifiedPrompt(user, conversationId, intent, locale);
      system = built.system;
      patientBound = built.patientBound;
    } else {
      system = buildGeneralPatientPrompt(locale);
    }

    // 5. Persist the question, then stream.
    //    A retry of a failed turn reuses the stored question and answer row
    //    instead of inserting them again (see `beginTurn`).
    const { assistant: answer, inFlight } = await this.conversations.beginTurn({
      conversationId,
      content: input.content,
    });
    await this.nameThread(user.id, header, input.content);

    // M2: a double submit of a question another request is answering waits
    // for that answer and replays it — one provider call, one writer. A
    // stale placeholder is claimed by exactly one taker (L-b), which then
    // generates; an aborted waiter leaves without writing (M-a).
    if (inFlight) {
      const outcome = await this.awaitAnswer(conversationId, answer.id, signal);
      if (outcome.kind === 'aborted') return;
      if (outcome.kind === 'settled') {
        const settled = outcome.message;
        if (settled.content !== '') yield { type: 'delta', text: settled.content };
        yield {
          type: 'done',
          messageId: settled.id,
          status: settled.status.toLowerCase(),
          error: settled.error,
          escalated: false,
        };
        return;
      }
    }

    // Only answered turns reach the provider; the in-flight row is left out.
    const turns = await this.conversations.turnsFor(conversationId, TURN_WINDOW, answer.id);
    // Earlier answers of a unified thread travel with this turn and may quote the
    // record; the thread does not store which do, so the incident log assumes it.
    if (mode === 'unified' && turns.some((turn) => turn.role === 'ASSISTANT')) patientBound = true;

    let text = '';
    let status: 'COMPLETE' | 'STOPPED' | 'ERROR' = 'COMPLETE';
    let error: string | null = null;
    let failure: unknown = null;
    let stored: PatientMessageRow | undefined;

    try {
      const stream = this.gateway.generate(
        {
          system,
          // Patient text travels only as turns — never inside `system`.
          turns: turns.map((row) => ({
            role: row.role === 'ASSISTANT' ? 'assistant' : 'user',
            content: row.content,
          })),
          temperature: TEMPERATURE,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          language: locale,
        },
        signal,
      );

      for await (const delta of stream) {
        text += delta.text;
        yield { type: 'delta', text: delta.text };
      }
    } catch (cause) {
      if (signal.aborted) {
        status = 'STOPPED';
      } else {
        status = 'ERROR';
        // A typed gateway failure (M-8) is an AppException: its fixed sentence is shown.
        error = cause instanceof AppException ? cause.message : 'The assistant could not answer. Try again.';
        failure = cause;
      }
    } finally {
      // See `AiMessageService.send`: a generator returned at a suspended
      // `yield` resumes only its `finally`.
      if (signal.aborted && status === 'COMPLETE') status = 'STOPPED';
      // M-b: a COMPLETE empty row is the in-flight placeholder; an empty
      // answer is stored as a failure the patient can retry instead.
      if (status === 'COMPLETE' && text.trim() === '') {
        status = 'ERROR';
        error = 'The assistant could not answer. Try again.';
      }

      const finished = await this.conversations.finishMessage({
        messageId: answer.id,
        content: text,
        status,
        error,
      });
      stored = finished;

      this.transcript.record({
        conversationId,
        userId: user.id,
        patientBound,
        contextMode: `patient_${mode}`,
        promptChars: input.content.length,
        completionChars: text.length,
        durationMs: Date.now() - startedAt,
        outcome: finished.status.toLowerCase(),
        ...(error === null ? {} : { errorCode: aiFailureCode(failure) }),
      });
    }

    // The frame reports what is stored (LOW-1): when another writer finished
    // this row first (a takeover of a slow turn), what this caller streamed
    // is not the stored answer, so it is told to reload rather than "complete".
    const superseded = stored !== undefined && (stored.content !== text || stored.status !== status);
    yield {
      type: 'done',
      messageId: answer.id,
      status: superseded ? 'error' : status.toLowerCase(),
      error: superseded ? 'This answer was replaced. Reload the conversation.' : error,
      escalated: false,
    };
  }

  /**
   * The unified prompt for one message. Reads (and audits) only the
   * categories the intent names; an unlinked account is told it is not
   * linked rather than refused, because a unified thread is also the
   * general assistant.
   */
  private async unifiedPrompt(
    user: AuthenticatedUser,
    conversationId: string,
    intent: PatientIntent,
    locale: PatientAiLocale,
  ): Promise<{ readonly system: string; readonly patientBound: boolean }> {
    if (intent.categories.length === 0) {
      const kind = intent.ambiguous ? 'ambiguous' : 'general';
      return { system: buildUnifiedPatientPrompt({ kind }, locale), patientBound: false };
    }

    try {
      const context = await this.context.load(user, conversationId, intent.categories);
      return {
        system: buildUnifiedPatientPrompt(
          { kind: 'context', categories: intent.categories, context },
          locale,
        ),
        patientBound: true,
      };
    } catch (cause) {
      if (!(cause instanceof AppException) || cause.code !== 'patient_not_linked') throw cause;
      return {
        system: buildUnifiedPatientPrompt(
          { kind: 'not_linked', categories: intent.categories },
          locale,
        ),
        patientBound: false,
      };
    }
  }

  /**
   * Waits on an in-flight assistant row until it is finished (`settled`),
   * the request is aborted, or the turn is stale and this caller won the
   * claim on it (`claimed` — the caller generates into the row).
   */
  private async awaitAnswer(
    conversationId: string,
    messageId: string,
    signal: AbortSignal,
  ): Promise<
    | { readonly kind: 'settled'; readonly message: PatientMessageRow }
    | { readonly kind: 'aborted' }
    | { readonly kind: 'claimed' }
  > {
    for (;;) {
      if (signal.aborted) return { kind: 'aborted' };
      const message = await this.conversations.message(conversationId, messageId);
      // The thread or row went away (deleted meanwhile): nothing to replay.
      if (message === null) return { kind: 'aborted' };
      if (!isInFlight(message)) return { kind: 'settled', message };
      if (Date.now() - message.createdAt.getTime() >= IN_FLIGHT_STALE_MS) {
        const claim = await this.conversations.claimStaleTurn(
          conversationId,
          messageId,
          message.createdAt,
        );
        if (claim === 'claimed') return { kind: 'claimed' };
        // A later question moved on: this turn is abandoned, so close it
        // as a retryable failure rather than answer it out of order.
        if (claim === 'superseded') {
          const closed = await this.conversations.finishMessage({
            messageId,
            content: '',
            status: 'ERROR',
            error: 'The assistant could not answer. Try again.',
          });
          return { kind: 'settled', message: closed };
        }
        // `lost`: another waiter claimed it; the turn is live again.
      }
      await new Promise((resolve) => setTimeout(resolve, IN_FLIGHT_POLL_MS));
    }
  }

  private async preferredLocale(userId: string): Promise<PatientAiLocale> {
    const { language } = await this.settings.effective(userId);

    return language === 'ar' ? 'ar' : 'en';
  }

  private async nameThread(ownerId: string, header: PatientThreadRow, content: string): Promise<void> {
    if (header.title !== PATIENT_PLACEHOLDER_TITLE) return;
    await this.conversations.rename(ownerId, header.id, titleFromMessage(content, header.title));
  }
}

/** 403 `patient_only` for anyone whose role is not `patient` (contract §6). */
export function requirePatient(user: AuthenticatedUser): void {
  if (user.role !== PATIENT_ROLE) {
    throw AppException.forbidden('This assistant is for patients only', 'patient_only');
  }
}

function modeOf(row: { readonly patientMode: string | null }): PatientAiMode {
  if (row.patientMode === 'personal' || row.patientMode === 'unified') return row.patientMode;
  // `general`, and — defensively — anything unrecognised: the mode that
  // reads no patient data.
  return 'general';
}

function toView(row: PatientThreadRow): PatientAiConversationView {
  return {
    id: row.id,
    mode: modeOf(row),
    title: row.title,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    messageCount: row._count.messages,
  };
}

function toMessageView(row: PatientMessageRow): PatientAiMessageView {
  return {
    id: row.id,
    role: row.role === 'ASSISTANT' ? 'assistant' : 'user',
    content: row.content,
    status: row.status.toLowerCase(),
    error: row.error,
    escalated: row.escalated,
    createdAt: row.createdAt.toISOString(),
  };
}

function notFound(): AppException {
  return AppException.notFound('Conversation not found');
}

/** The same envelope `UnconfiguredAiGateway` raises, so both paths read alike. */
function unconfigured(): AppException {
  return new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
    message: 'The AI assistant is not configured',
    code: 'service_unavailable',
    detail: 'No AI provider is configured for this deployment',
  });
}
