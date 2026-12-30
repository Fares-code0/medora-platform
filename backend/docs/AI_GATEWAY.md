# The AI gateway port

`backend/src/shared/ai` is the only code that may talk to a model. Architecture and open decisions:
[ADR-064](../../docs/adr/ADR-064-ai-architecture.md). **No provider is approved or bound**: the
adapter is `UnconfiguredAiGateway`, every call answers 503 `ai: unconfigured`, and both assistants
are off.

## Calls

| Call | What it gives | Used today |
|---|---|---|
| `generate` | Text increments | Both assistants |
| `runAgentStep` | Text, tool requests, and one stop reason (`end`, `tool_use`, `max_tokens`, `refusal`, `other`) | Nothing |
| `generateStructured` | One value checked against a schema, or a stop reason without a value | Nothing |

Callers use `AiGatewayPort`. A provider adapter implements `AiGatewayAdapter` and is wrapped by
`ResilientAiGateway`, which applies to all three calls: the overall deadline, the first-token
timeout (not for a structured answer), cancellation, retries and the shared circuit breaker.

- **Retries** stop as soon as anything was delivered, and there are none after a tool that prepares
  something ran in the same turn.
- **Cancelling** stops the adapter. Tool requests are delivered only when the step ended in
  `tool_use`, so a cancelled, failed or truncated step asks for nothing.
- **Checks.** Arguments and structured values must match their schema. A mismatch is
  `invalid_response`; it is not retried, does not open the circuit, and never quotes the model.
- **Usage** (`onUsage`) is reported once when a call settles, cancelled and failed calls included,
  summed over attempts. No report means the provider gave no count. Nothing stores or logs it yet.

## Tools are off

The port carries what the model asks for; nothing can run it. A request that offers tools is
refused as `unconfigured` before the adapter. That changes only with a reviewed code change
(`AiResilienceOptions.toolCalls`) after ADR-064 D2 is answered, and `ai-containment.spec.ts` fails
if anything in `src` turns it on or calls the two new methods.

`assertToolSpecs` refuses a tool whose arguments name a patient, a user or a role, take a hospital
id other than to filter a public search, or accept unknown fields. The clinician assistant can only
have `read` tools. No effect means "carry out": a patient confirms in the app, on a route that is
not a tool.

## Tests

| What | Where |
|---|---|
| Contract an adapter must pass, on recorded fixtures only | `test/support/ai-gateway.contract.ts` |
| Resilience and checks | `src/shared/ai/*.spec.ts` |
| Provider code stays in `shared/ai`; tools stay off | `src/modules/ai/ai-containment.spec.ts` |
| Evaluation harness with invented English and Arabic scenarios | `src/modules/ai/ai-evaluation.spec.ts`, `test/support/ai-evaluation/` |
| Injection and two-hospital isolation | `test/ai-injection-isolation.e2e-spec.ts` |

The evaluation harness runs scripted models only. A passing run says that the harness measures what
it claims to; it says nothing about any provider. It sets no pass mark: those are Clinical's and
Security's (ADR-064 D11, D12), and the scenarios need a clinical reviewer before they count.

## Limits

Production and staging refuse to start with a provider configured and `RATE_LIMIT_ENABLED` off
([RATE_LIMITING_RUNBOOK.md](RATE_LIMITING_RUNBOOK.md) section 8). Conversation caps, token budgets
and cost ceilings are not decided (ADR-064 D16) and not implemented.
