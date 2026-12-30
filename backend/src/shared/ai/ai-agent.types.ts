import type { z } from 'zod';

import type { AiGenerationRequest } from './ai-gateway.types';

/**
 * Tool requests, structured output, stop reasons and usage on the AI port
 * (IC-01, #497; ADR-064 §7).
 *
 * ## The port carries requests. Nothing here executes one.
 *
 * A `tool_call` event is the model *asking*. The port has no callback, no
 * registry and no way to run a tool, and it knows no user, patient or
 * hospital. Who may run what is decided above it (#141), and that layer does
 * not exist: it waits for ADR-064 D2, the Security Lead's answer on the
 * identity a tool runs under. Until then a request that offers tools is
 * refused before it reaches an adapter (`AiResilienceOptions.toolCalls`).
 *
 * ## What the contract already fixes, whatever D2 answers (ADR-064 §6, §10)
 *
 * - **Authorization.** A tool cannot declare an argument that names a
 *   patient, a user or a role: identity comes from the signed-in request,
 *   never from the model. `assertToolSpecs` refuses such a declaration.
 * - **Hospital scope.** A hospital id may only filter a public search, and
 *   the tool must say that is what it is (`hospitalFilter`). It never widens
 *   what the caller may see.
 * - **Patient confirmation.** `effect` has no value for doing something. A
 *   tool reads, or prepares something the patient then confirms in the app on
 *   a route that is not a tool.
 * - **Audit.** `audience`, the stop reason, the usage and `describe()` are
 *   what the ledger entry of ADR-064 §12 needs. Prompts, answers and argument
 *   values are never part of an error, a log line or a metric.
 */

/** Which assistant is asking. Each has its own tools, switches and gates (ADR-064 §12, §13). */
export type AiAudience = 'patient' | 'clinician';

export type AiToolEffect =
  /** Changes nothing. */
  | 'read'
  /** Stores a proposal the patient must confirm. Never the action itself. */
  | 'prepare';

/** A tool as the model is told about it. */
export interface AiToolSpec {
  /** `snake_case`, stable: it is what an audit entry names. */
  readonly name: string;
  readonly description: string;
  readonly audience: AiAudience;
  readonly effect: AiToolEffect;
  /** Whether `hospitalId` is an argument: a filter on a public search, never an authority. */
  readonly hospitalFilter?: 'public_search';
  /**
   * The arguments, as a strict object. One schema for both directions: the
   * adapter sends `providerSchemaOf(input)`, and the gateway parses what comes
   * back with the same schema, so the two cannot drift.
   */
  readonly input: z.ZodType;
}

/** What a tool answered, as the next step's history carries it. */
export type AiToolOutcome =
  /** Untrusted: the adapter sends it as a tool result, never as instructions. */
  | { readonly ok: true; readonly data: unknown }
  /** The model sees the code and may not guess the data (ADR-064 §12). */
  | { readonly ok: false; readonly code: string };

export interface AiToolCall {
  /** Pairs a call with its result. Unique within a step. */
  readonly id: string;
  readonly name: string;
  /** Parsed by the tool's own schema. */
  readonly input: unknown;
}

/** The conversation so far, tool calls and results included, oldest first. */
export type AiAgentTurn =
  | { readonly role: 'user'; readonly content: string }
  | { readonly role: 'assistant'; readonly content: string; readonly toolCalls?: readonly AiToolCall[] }
  | {
      readonly role: 'tool';
      readonly callId: string;
      readonly name: string;
      readonly effect: AiToolEffect;
      readonly outcome: AiToolOutcome;
    };

/** One call to the model, which may answer, ask for tools, or both. */
export interface AiAgentRequest extends Omit<AiGenerationRequest, 'turns'> {
  readonly audience: AiAudience;
  readonly turns: readonly AiAgentTurn[];
  /** Empty means text only. */
  readonly tools: readonly AiToolSpec[];
}

/**
 * Why the model stopped.
 *
 * `refusal` is an outcome and not an error: the caller shows a safe message
 * and never retries it silently. `max_tokens` means the answer is cut short.
 */
export type AiStopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'other';

export type AiAgentEvent =
  | { readonly type: 'text'; readonly text: string }
  | ({ readonly type: 'tool_call' } & AiToolCall)
  /** Always the last event, exactly once. */
  | { readonly type: 'stop'; readonly reason: AiStopReason };

/** One answer in a fixed shape instead of prose. */
export interface AiStructuredRequest<T = unknown> extends AiGenerationRequest {
  /** `snake_case`, for providers that want the shape named. */
  readonly schemaName: string;
  /** No transforms: a provider can only be told the shape it must produce. */
  readonly schema: z.ZodType<T, T>;
}

/** A value only when the model finished one; a refusal or a cut answer never carries a partial. */
export type AiStructuredResult<T> =
  | { readonly stopReason: 'end'; readonly value: T }
  | { readonly stopReason: Exclude<AiStopReason, 'end' | 'tool_use'> };

/** Tokens as the provider counted them. */
export interface AiUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/**
 * Where usage is reported.
 *
 * A callback and not a field of the last event, because a cancelled or failed
 * call has no last event and is billed all the same.
 *
 * - An **adapter** calls it whenever the provider supplies a count, with the
 *   running total of that one call; the last report counts.
 * - A **caller** of `AI_GATEWAY` is called at most once, when the call settles
 *   (finished, failed or cancelled), with the total of every attempt. Never
 *   called means the provider supplied nothing, which is not zero.
 */
export type AiUsageSink = (usage: AiUsage) => void;
