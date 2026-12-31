# The AI gateway port

`backend/src/shared/ai` is the only code that may talk to a model. Architecture and open decisions:
[ADR-064](../../docs/adr/ADR-064-ai-architecture.md). **No provider is approved or bound**: the
adapter is `UnconfiguredAiGateway`, every model call is refused with
`service_unavailable` (`/health` shows `ai: unconfigured`), and both assistants are off.

## Calls

Callers use `AiGatewayPort.generate`, which streams text. A provider adapter implements the port and
is wrapped by `ResilientAiGateway`: overall deadline, first-token timeout, cancellation, retries
until the first text, and a circuit breaker shared by both assistants.

The port carries no tool requests, structured output or usage counts. Adding them (#497) waits for
ADR-064 D1 and D2.

## Tests

| What | Where |
|---|---|
| Contract an adapter must pass, on recorded fixtures only | `test/support/ai-gateway.contract.ts` |
| Resilience | `src/shared/ai/*.spec.ts` |
| Provider code stays in `shared/ai` | `src/modules/ai/ai-containment.spec.ts` |
| Evaluation harness with invented English and Arabic scenarios | `src/modules/ai/ai-evaluation.spec.ts`, `test/support/ai-evaluation/` |
| Injection and two-hospital isolation | `test/ai-injection-isolation.e2e-spec.ts` |

The evaluation harness runs scripted models only. A passing run says that the harness measures what
it claims to; it says nothing about any provider. It sets no pass mark: those are Clinical's and
Security's (ADR-064 D11, D12), and the scenarios need a clinical reviewer before they count.

## Limits

The owner requires the rate limiter in production. In production and staging every send, thread create
and thread delete of both assistants is counted per account, whatever `RATE_LIMIT_ENABLED` says, and is
503 when nothing can count. Both also refuse to start with `AI_PROVIDER` set and the flag off, with or
without a key ([RATE_LIMITING_RUNBOOK.md](RATE_LIMITING_RUNBOOK.md) section 8). An emergency message
from a patient still gets the fixed emergency answer. Conversation caps, token budgets
and cost ceilings are not decided (ADR-064 D16) and not implemented.
