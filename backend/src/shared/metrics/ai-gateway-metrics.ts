import { Injectable } from '@nestjs/common';

/**
 * How one generation through the AI gateway ended (traceability M-8).
 *
 * `success`, `aborted` (the caller went away), or a gateway error kind.
 * Declared here rather than imported from `shared/ai` so the metrics kernel
 * depends on nothing above it; `resilient-ai-gateway.spec.ts` asserts the
 * two lists agree.
 */
export type AiGatewayOutcome =
  | 'success'
  | 'aborted'
  | 'timeout'
  | 'unavailable'
  | 'unconfigured'
  | 'rate_limited_upstream'
  | 'circuit_open'
  | 'invalid_response';

export type AiCircuitState = 'closed' | 'open' | 'half_open';

const CIRCUIT_STATES: readonly AiCircuitState[] = ['closed', 'open', 'half_open'];

export interface AiGatewaySnapshot {
  readonly outcomes: ReadonlyMap<string, number>;
  readonly retries: ReadonlyMap<string, number>;
  readonly circuit: AiCircuitState;
  readonly circuitOpened: number;
}

/**
 * The AI gateway's counters, per instance like every other number in
 * `metrics.registry.ts`. Labels are fixed vocabularies only (outcome, error
 * kind, circuit state): **never** a user, a conversation, a patient, a model
 * name, a prompt or any part of an answer.
 */
@Injectable()
export class AiGatewayMetrics {
  private readonly outcomes = new Map<string, number>();
  private readonly retries = new Map<string, number>();
  private circuit: AiCircuitState = 'closed';
  private circuitOpened = 0;

  /** One generation finished (success, abort or a typed failure). */
  observeOutcome(outcome: AiGatewayOutcome): void {
    this.outcomes.set(outcome, (this.outcomes.get(outcome) ?? 0) + 1);
  }

  /** One retry scheduled after a retryable failure of `kind`, before any output. */
  observeRetry(kind: string): void {
    this.retries.set(kind, (this.retries.get(kind) ?? 0) + 1);
  }

  setCircuit(state: AiCircuitState): void {
    if (state === 'open' && this.circuit !== 'open') this.circuitOpened += 1;
    this.circuit = state;
  }

  snapshot(): AiGatewaySnapshot {
    return {
      outcomes: this.outcomes,
      retries: this.retries,
      circuit: this.circuit,
      circuitOpened: this.circuitOpened,
    };
  }
}

/** AI gateway metrics in the Prometheus text format, appended by the endpoint. */
export function renderAiGatewayMetrics(snapshot: AiGatewaySnapshot): string {
  const lines = [
    '# HELP medora_ai_gateway_requests_total Generations through the AI gateway, by outcome (success, aborted, or an error kind).',
    '# TYPE medora_ai_gateway_requests_total counter',
    ...[...snapshot.outcomes].map(
      ([outcome, n]) => `medora_ai_gateway_requests_total{outcome="${outcome}"} ${String(n)}`,
    ),
    '# HELP medora_ai_gateway_retries_total Retries before the first token, by the error kind that caused them.',
    '# TYPE medora_ai_gateway_retries_total counter',
    ...[...snapshot.retries].map(
      ([kind, n]) => `medora_ai_gateway_retries_total{kind="${kind}"} ${String(n)}`,
    ),
    '# HELP medora_ai_gateway_circuit_state 1 for the AI gateway circuit breaker state now (closed, open or half_open).',
    '# TYPE medora_ai_gateway_circuit_state gauge',
    ...CIRCUIT_STATES.map(
      (state) =>
        `medora_ai_gateway_circuit_state{state="${state}"} ${snapshot.circuit === state ? '1' : '0'}`,
    ),
    '# HELP medora_ai_gateway_circuit_opened_total Times the AI gateway circuit breaker opened.',
    '# TYPE medora_ai_gateway_circuit_opened_total counter',
    `medora_ai_gateway_circuit_opened_total ${String(snapshot.circuitOpened)}`,
  ];
  return `${lines.join('\n')}\n`;
}
