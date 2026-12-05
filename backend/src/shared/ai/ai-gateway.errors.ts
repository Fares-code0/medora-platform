import { HttpStatus } from '@nestjs/common';

import { AppException } from '../../common/errors/app.exception';

/**
 * The typed failures of the AI gateway (traceability M-8).
 *
 * Every failure a caller of `AI_GATEWAY` can see is one of these kinds.
 * A provider adapter (none is approved yet) translates its SDK's errors
 * into an `AiGatewayError` and says whether a retry could help; the
 * resilience decorator (`resilient-ai-gateway.ts`) raises the kinds it
 * owns itself (`timeout`, `circuit_open`).
 *
 * ## Why a subclass of `AppException`
 *
 * The assistant services render a failed generation as the `error` line of
 * the SSE `done` frame, and they already take `AppException.message` as
 * the line to show (anything else becomes a generic sentence, because a raw
 * provider error can carry request ids, model names or the prompt). Being
 * an `AppException` is what lets every kind below reach the chat with its
 * own safe sentence **without changing the wire shape** of `done`
 * (`{ messageId, status, error }`, API §11.3). The HTTP status/code pair is
 * the existing 503 `service_unavailable` for every kind: none of them is
 * ever rendered as an HTTP error by the stream routes today, and if one
 * were, it would land in a code the clients already know. The kind is for
 * the server (metrics, the transcript log), not for the wire.
 *
 * Messages are fixed sentences: they never carry provider text, a model
 * name, a prompt or a completion.
 */
export type AiGatewayErrorKind =
  | 'timeout'
  | 'unavailable'
  | 'unconfigured'
  | 'rate_limited_upstream'
  | 'circuit_open'
  | 'invalid_response';

export const AI_GATEWAY_ERROR_KINDS: readonly AiGatewayErrorKind[] = [
  'timeout',
  'unavailable',
  'unconfigured',
  'rate_limited_upstream',
  'circuit_open',
  'invalid_response',
];

const MESSAGES: Readonly<Record<AiGatewayErrorKind, string>> = {
  timeout: 'The assistant took too long to answer. Try again.',
  unavailable: 'The assistant is temporarily unavailable. Try again.',
  // Kept verbatim from the pre-M-8 stub: the doctor's stored `error` line
  // and the e2e suite read it.
  unconfigured: 'The AI assistant is not configured',
  rate_limited_upstream: 'The assistant is busy right now. Try again shortly.',
  circuit_open: 'The assistant is temporarily unavailable. Try again shortly.',
  invalid_response: 'The assistant returned an answer that could not be used. Try again.',
};

/** Whether a kind is worth retrying when the adapter does not say. */
const RETRYABLE_BY_DEFAULT: Readonly<Record<AiGatewayErrorKind, boolean>> = {
  timeout: true,
  unavailable: true,
  unconfigured: false,
  rate_limited_upstream: true,
  circuit_open: false,
  invalid_response: false,
};

export interface AiGatewayErrorOptions {
  /** Overrides the kind's default (`RETRYABLE_BY_DEFAULT`). */
  readonly retryable?: boolean;
  /** Operator-facing detail. Never provider text, never content. */
  readonly detail?: string;
  /** An upstream hint (e.g. a provider's Retry-After), in ms. Bounded by the deadline. */
  readonly retryAfterMs?: number;
}

export class AiGatewayError extends AppException {
  readonly kind: AiGatewayErrorKind;
  readonly retryable: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(kind: AiGatewayErrorKind, options: AiGatewayErrorOptions = {}) {
    super(HttpStatus.SERVICE_UNAVAILABLE, {
      message: MESSAGES[kind],
      code: 'service_unavailable',
      ...(options.detail === undefined ? {} : { detail: options.detail }),
    });
    this.name = 'AiGatewayError';
    this.kind = kind;
    this.retryable = options.retryable ?? RETRYABLE_BY_DEFAULT[kind];
    this.retryAfterMs = options.retryAfterMs;
  }
}

/** The kind of a gateway failure, or `null` for anything that is not one. */
export function aiGatewayErrorKind(cause: unknown): AiGatewayErrorKind | null {
  return cause instanceof AiGatewayError ? cause.kind : null;
}

/**
 * The transcript log's `errorCode` for a failed generation: `ai_<kind>` for
 * a typed gateway failure, `generation_failed` (the pre-M-8 value) otherwise.
 */
export function aiFailureCode(cause: unknown): string {
  const kind = aiGatewayErrorKind(cause);
  return kind === null ? 'generation_failed' : `ai_${kind}`;
}
