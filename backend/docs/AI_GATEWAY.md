# The AI gateway port

`backend/src/shared/ai` is the only code that may talk to a model. Architecture and open decisions:
[ADR-064](../../docs/adr/ADR-064-ai-architecture.md). **No provider is approved or bound**: the
adapter is `UnconfiguredAiGateway`, every model call is refused with
`service_unavailable` (`/health` shows `ai: unconfigured`), and both assistants are off.

## What exists and what does not

| Part | State |
|---|---|
| The gateway (this port, its timeouts, retries and circuit breaker) | Exists |
| Provider interface | Exists, **text only** |
| A provider | None bound, none approved |
| Tool calling | Does not exist |
| Agent orchestration (Agent Loop) | Does not exist in this repository. Anywhere else: `UNVERIFIED - EXTERNAL SOURCE REQUIRED` |

## Calls

Callers use `AiGatewayPort.generate`, which streams text. A provider adapter implements the port and
is wrapped by `ResilientAiGateway`: overall deadline, first-token timeout, cancellation, retries
until the first text, and a circuit breaker shared by both assistants.

**A stream that ends is a whole answer.** `generate` yields text and nothing else, and both assistants
store a stream that ends as `complete`. An adapter must therefore throw an `AiGatewayError` when the
provider reports that the answer was cut off at the output limit, refused or blocked, empty, or broken
midway. The reader then sees the text so far, marked as failed. The contract kit checks each case. A
stop reason on the port itself would be part of #497.

The port carries no tool requests, structured output or usage counts. Adding them (#497) waits for
ADR-064 D1 and D2.

## Tests

| What | Where |
|---|---|
| Contract an adapter must pass, on recorded fixtures only | `test/support/ai-gateway.contract.ts` |
| Resilience | `src/shared/ai/*.spec.ts` |
| Provider packages, the key and raw HTTP clients stay in `shared/ai`, and no provider is bound | `src/modules/ai/ai-containment.spec.ts` |
| Evaluation harness and its answer checks | `src/modules/ai/ai-evaluation*.spec.ts`, `test/support/ai-evaluation/` |
| Injection and two-hospital isolation | `test/ai-injection-isolation.e2e-spec.ts`, `test/ai-hospital-isolation.e2e-spec.ts` |

## Evaluation

```bash
npm run ai:evaluate -- --model scripted-careful --out /tmp/ai-evaluation
```

runs the 156 invented scenarios (78 in each language) through the shipped patient assistant and writes
the report as JSON and as Markdown. The model ids are scripted doubles; any other id is refused
(ADR-064 D3).

**The evaluation cannot establish clinical safety and cannot reliably select a production provider.** A
passing run says that the server-side rules held and that none of the known bad wordings was found. The
answer checks are patterns (`test/support/ai-evaluation/claims.ts`): `ai-evaluation-claims.spec.ts` lists
what they are known to catch and to leave alone, and any other wording may slip through. There is no pass
mark: those are Clinical's and Security's (ADR-064 D11, D12), and no scenario has a clinical review.

## Limits

The owner requires the rate limiter in production. In production and staging every send, thread create
and thread delete of both assistants is counted per account, whatever `RATE_LIMIT_ENABLED` says, and is
503 when nothing can count. Both also refuse to start with `AI_PROVIDER` set and the flag off, with or
without a key ([RATE_LIMITING_RUNBOOK.md](RATE_LIMITING_RUNBOOK.md) section 8). An emergency message
from a patient still gets the fixed emergency answer. Conversation caps, token budgets
and cost ceilings are not decided (ADR-064 D16) and not implemented.
