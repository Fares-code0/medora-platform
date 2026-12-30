import { Injectable } from '@nestjs/common';

import { AiGatewayError } from './ai-gateway.errors';
import type {
  AiAgentEvent,
  AiAgentRequest,
  AiStructuredRequest,
} from './ai-agent.types';
import type {
  AiDelta,
  AiGatewayAdapter,
  AiGenerationRequest,
  AiModelDescription,
} from './ai-gateway.types';

/**
 * The binding until a provider is wired: every generation answers 503.
 *
 * The same choice `UnconfiguredFileStorage` makes, for a sharper reason.
 * A stub that returned canned prose would be worse than a failure: the
 * answer would arrive in a clinical assistant's own voice, rendered in
 * the chat exactly as a real one, with nothing on screen to say a model
 * was never consulted. A clinician reading "no interaction found" has no
 * way to know whether anything looked. Failing loudly is the only honest
 * behaviour.
 *
 * `/health` already reports `ai: unconfigured` when `AI_PROVIDER` and
 * `AI_API_KEY` are unset (ADR-016, API §20.1), and `ConfigService`
 * already computes it — so the endpoint and this binding agree by
 * construction rather than by coincidence.
 *
 * **Everything else about the assistant still works.** Conversations,
 * context binding, settings, prompts and feedback are this module's own
 * data and do not need a model; only `POST …/messages` reaches a
 * provider. So the surface a deployment gets without a key is the whole
 * assistant minus generation, which is exactly what M16.4 persists as a
 * message with status `error`.
 */
@Injectable()
export class UnconfiguredAiGateway implements AiGatewayAdapter {
  /**
   * Rejects on the first pull, before any delta.
   *
   * Written as a plain method returning an async iterable rather than as
   * an `async *` generator, because a generator whose body only throws
   * never yields — which lint correctly objects to, and suppressing that
   * would hide the same objection on a generator that *should* have
   * yielded. The shape returned is the one the port promises, and
   * `next()` rejecting is what "throws before the first delta" means to
   * a `for await`.
   */
  generate(_request: AiGenerationRequest, _signal?: AbortSignal): AsyncIterable<AiDelta> {
    return refusing();
  }

  runAgentStep(_request: AiAgentRequest, _signal?: AbortSignal): AsyncIterable<AiAgentEvent> {
    return refusing();
  }

  generateStructured(_request: AiStructuredRequest, _signal?: AbortSignal): Promise<never> {
    return Promise.reject(unconfigured());
  }

  describe(): AiModelDescription {
    return {
      name: 'Medora Clinical Assistant',
      version: 'unconfigured',
      configured: false,
    };
  }
}

function refusing<T>(): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]: (): AsyncIterator<T> => ({
      next: () => Promise.reject(unconfigured()),
    }),
  };
}

/**
 * The same 503 `service_unavailable` envelope and message as before M-8,
 * now typed (`kind: 'unconfigured'`, never retryable) so the resilience
 * decorator neither retries it nor counts it against the circuit breaker:
 * a deployment without a key is a configuration state, not a provider
 * outage.
 */
function unconfigured(): AiGatewayError {
  return new AiGatewayError('unconfigured', {
    detail: 'Set AI_PROVIDER and AI_API_KEY to enable generation',
  });
}
