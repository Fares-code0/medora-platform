/**
 * Public API — the LLM gateway (RM M16.1).
 *
 * The token and the shapes a caller needs to build a request, and
 * nothing else. `UnconfiguredAiGateway` is deliberately absent: a module
 * that could name the concrete class could construct one, and the point
 * of the token is that the binding is the kernel's decision.
 */
export { AiKernelModule } from './ai.module';
export {
  AI_GATEWAY,
  type AiDelta,
  type AiGatewayAdapter,
  type AiGatewayPort,
  type AiGenerationRequest,
  type AiModelDescription,
  type AiRole,
  type AiTurn,
} from './ai-gateway.types';
export type {
  AiAgentEvent,
  AiAgentRequest,
  AiAgentTurn,
  AiAudience,
  AiStopReason,
  AiStructuredRequest,
  AiStructuredResult,
  AiToolCall,
  AiToolEffect,
  AiToolOutcome,
  AiToolSpec,
  AiUsage,
  AiUsageSink,
} from './ai-agent.types';
export {
  AI_GATEWAY_ERROR_KINDS,
  AiGatewayError,
  aiFailureCode,
  aiGatewayErrorKind,
  type AiGatewayErrorKind,
  type AiGatewayErrorOptions,
} from './ai-gateway.errors';
export {
  AI_LOG_RETENTION_DAYS,
  AiTranscriptLog,
  type AiTranscriptRecord,
} from './ai-transcript.log';
