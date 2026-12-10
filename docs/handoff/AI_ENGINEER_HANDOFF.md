# AI Engineer Handoff — Backend Integration Boundary

**Date:** 2026-12-10 · **Base:** `main` at `cc4210a` · **Audience:** the AI Engineer connecting a
model to Medora.
**Status:** the backend is ready to accept a **text-generation adapter** behind the existing port.
**Tool calling and structured output (IC-01) are not available.** They are blocked on KD-1 (see §7).

This page explains how to connect to the backend. It does not decide anything. The decisions it
relies on are recorded in ADR-050 (patient AI), ADR-061 (owner policy, 2026-12-10), the M16 sections
of `docs/DECISIONS.md` and `docs/multi-hospital/AI_*.md`. Where this page and the code disagree, the
code is right.

---

## 1. Where your implementation connects

There is exactly one connection point:

```
backend/src/shared/ai/ai.module.ts
  { provide: AI_GATEWAY_INNER, useClass: UnconfiguredAiGateway }   ← your adapter replaces this
  { provide: AI_GATEWAY, useFactory: inner => new ResilientAiGateway(inner, …) }
```

- Your adapter implements `AiGatewayPort` (`backend/src/shared/ai/ai-gateway.types.ts`). It lives
  in `backend/src/shared/ai/`, which is the only folder that may read `AI_API_KEY` or import a
  provider SDK. The lint boundary (M2.2) stops any module from importing past
  `shared/ai/index.ts`.
- Callers inject `AI_GATEWAY` only. They automatically get the resilience wrapper, which provides
  the deadline, first-token timeout, retry before the first token, circuit breaker and abort
  propagation. **Do not reimplement these in the adapter.**
- No controller, service or DTO in `modules/ai` needs to change to connect a text adapter.

## 2. The port you implement

```ts
interface AiGatewayPort {
  generate(request: AiGenerationRequest, signal?: AbortSignal): AsyncIterable<AiDelta>;
  describe(): AiModelDescription;
}

interface AiGenerationRequest {
  readonly system: string;              // grounding prompt, built by the calling service
  readonly turns: readonly AiTurn[];    // oldest first, ends with the new user turn
  readonly temperature: number;         // 0–1, 0.1 steps — map to the provider's scale
  readonly maxOutputTokens: number;     // ceiling on the answer
  readonly language: string;            // 'en' | 'ar'
}
interface AiTurn { readonly role: 'user' | 'assistant'; readonly content: string }
interface AiDelta { readonly text: string }   // an increment, never the cumulative answer
interface AiModelDescription { readonly name: string; readonly version: string; readonly configured: boolean }
```

The port carries **no** patient id, record id or context object. Scoping happens above the port
(`PatientScopeService`, `PatientSelfScopeService`). An adapter that could fetch data would break the
containment rule (M16.6, `ai-containment.spec.ts`).

### Rules the adapter must follow

| Rule | Why |
|---|---|
| Yield `{ text }` increments only, in order, with no extra fields | The services append each delta to the stored answer and to the SSE stream |
| Never mutate the request | It is shared with the transcript log |
| On failure, **reject before the first delta**, using `AiGatewayError` | The wrapper only retries while nothing has been emitted. A raw SDK error is turned into a **non-retryable** `unavailable` |
| Map 429 → `rate_limited_upstream`, 5xx/unreachable → `unavailable`, unusable body → `invalid_response`, own transport timeout → `timeout` | These kinds drive retry, the breaker, metrics and the fixed user-facing sentence (`ai-gateway.errors.ts`) |
| Error `message`/`detail` never carry provider text, request ids, model output, prompts or the key | The message is shown to the user, and the detail reaches logs |
| Honour `signal`: settle promptly on abort and yield nothing afterwards | A client disconnect becomes a `stopped` message |
| `describe().configured` is `true` only when the adapter can really generate; `version` is the pinned model id | Both assistants refuse with a 503 on `configured: false`. The status card shows `name`/`version` |

These rules are executable: see §5.

## 3. What the backend already handles

| Concern | Where | Evidence |
|---|---|---|
| Authentication; clinician capability `ai.use`; patient-only for `/me/ai/*` (403 `patient_only`) | controllers, `PatientAiService` | `test/ai-assistant.e2e-spec.ts`, `test/patient-ai.e2e-spec.ts` |
| Ownership: another user's thread returns 404; clinician and patient threads are invisible to each other | repositories (`owner_id`, `patient_mode` filters), RLS owner-only policies | `test/patient-ai.e2e-spec.ts` (both directions) |
| Care scope and hospital binding of the clinician context, re-resolved **every turn** | `ai-context.service.ts` (`PatientScopeService.reachAt`) | `test/ai-assistant.e2e-spec.ts` (ending employment stops the next send) |
| Patient personal context: patient-facing layer only, re-read every turn, never stored on the thread | `patient-ai-context.repository.ts` (explicit selects) | `ai-containment.spec.ts`, ADR-050 §3 |
| Validation: strict Zod bodies, so no client-supplied `patientId`, context or system prompt; content 1–2 000 (patient) / 1–8 000 (clinician) | `dto/*.schema.ts` | e2e suites |
| Conversation lifecycle: create, list (clinician: search and pagination), read, rename/favourite (clinician), soft delete; message persistence with `complete`/`stopped`/`error` | `ai-conversation.service.ts`, `patient-ai.service.ts` | e2e suites |
| Duplicate submit / retry of a failed turn: one provider call, no duplicated question (R-22, #89) | `PatientAiConversationRepository.beginTurn` | `test/patient-ai-retry.e2e-spec.ts` |
| Rate limits (`ai_doctor`, `patient_ai` buckets) and the clinician concurrency guard | `@RateLimited`, `ai-generation-slots.ts` | `test/ai-doctor-limits.e2e-spec.ts` |
| Red-flag escalation **before** any provider call (patient) | `patient-ai-red-flags.ts` | `patient-ai-red-flags.spec.ts` |
| Unconfigured provider → 503 `service_unavailable`, nothing fabricated (patient: before anything is written) | `UnconfiguredAiGateway`, services | e2e, `ai-gateway.contract.spec.ts` |
| Metadata-only transcript log; no prompt or completion text is logged | `ai-transcript.log.ts` | `ai-transcript.log.spec.ts` |
| Audit: `patient_ai.conversation.create/.delete`, `patient_ai.context.read` (counts only) | `patient-ai.service.ts` | e2e |

## 4. HTTP surface (unchanged by your work)

All routes are under `/api/v1`.

**Patient (`@Authenticated()`, role `patient` only)**

| Method | Route | Body | Notes |
|---|---|---|---|
| GET | `/me/ai/conversations` | — | Own threads |
| POST | `/me/ai/conversations` | `{ "mode": "general" \| "personal" }` | `personal` needs a linked record, otherwise 409 `patient_not_linked` |
| GET | `/me/ai/conversations/:id` | — | Own only, otherwise 404 |
| DELETE | `/me/ai/conversations/:id` | — | Soft delete |
| POST | `/me/ai/conversations/:id/messages` | `{ "content": "…", "locale"?: "en" \| "ar" }` | SSE response; `@RateLimited('patient_ai')` |

**Clinician (`ai.use`)**: `GET|POST /ai/conversations`, `GET|PATCH|DELETE /ai/conversations/:id`,
`POST /ai/conversations/:id/messages` (SSE, `@RateLimited('ai_doctor')`), `GET /ai/prompts`,
`GET /ai/model` (returns `describe()`), `POST /ai/messages/:id/feedback` `{ rating: 'up'|'down' }`,
`GET|PUT /me/ai-settings`.

**SSE frames** (both assistants):

```
event: delta
data: {"text":"…"}

event: done
data: {"messageId":"…","status":"complete"|"stopped"|"error","error":null|"<fixed sentence>","escalated":false}
```

`escalated` appears on the patient route only. When a refusal happens before streaming (401, 403,
404, 409, 422, 429 or the patient's 503), the client receives that HTTP status, never an error event
inside a 200. A provider failure **after** the stream has opened arrives as
`done.status = "error"`, with the `AiGatewayError` kind's fixed sentence.

## 5. How to test your adapter

The conformance kit is `backend/test/support/ai-gateway.contract.ts`. Register your adapter with it
in a spec next to the adapter:

```ts
import { describeAiGatewayAdapterContract } from '../../../test/support/ai-gateway.contract';

describeAiGatewayAdapterContract('MyAdapter', {
  // Return an adapter whose transport plays the scenario: recorded fixtures or a local HTTP stub.
  // Never a live provider, and never a working key.
  create: (scenario) => new MyAdapter(fixtureTransport(scenario)),
  secrets: ['the-test-key', 'a raw provider error body'],
});
```

Scenarios: `text`, `rate_limited`, `server_error`, `malformed`, `timeout`, `hang` (abort). The kit
checks every rule in §2 and reports each violation by name. Its own spec
(`src/shared/ai/ai-gateway.contract.spec.ts`) proves three things: today's production binding
passes the unconfigured contract; a conforming adapter passes the full contract; and each kind of
broken adapter is caught.

Then run the existing suites, which must stay green without changes:

```bash
npm --prefix backend run test -- src/shared/ai src/modules/ai
npm --prefix backend run test -- test/ai-assistant.e2e-spec.ts test/ai-doctor-limits.e2e-spec.ts \
  test/patient-ai.e2e-spec.ts test/patient-ai-retry.e2e-spec.ts test/patient-ai-unlink.e2e-spec.ts
npm --prefix backend run typecheck && npm --prefix backend run lint && npm --prefix backend run build
```

The e2e suites override `AI_GATEWAY` with a test double (`overrides: [{ token: AI_GATEWAY, … }]`).
Test doubles stay in tests. **Never bind a fake in `ai.module.ts`.** The staging env schema already
refuses an `AI_PROVIDER` that names a mock.

## 6. What you supply (AI Engineer)

- Provider selection evidence and the adapter itself (#142; KD-10). Per ADR-061 #5: a primary
  provider plus a fallback, no training on patient data. The provider, DPA, region, budget and
  output validation are **separate gates** that must be approved first (#73).
- Prompt content, medical reasoning, evaluation suites and thresholds (#145), the knowledge corpus
  and retrieval (#140), and the agent runtime (#141). These are outside the backend.
- Today's prompt builders (`ai-prompt.builder.ts`, `patient-ai-prompt.builder.ts`) and the red-flag
  lists predate this handoff and were accepted under M16 and ADR-050. Changing their content is yours
  to propose. The red-flag lists and escalation copy also need clinical sign-off (ADR-061 #32).

## 7. Open dependencies: nothing below is implemented

| Item | Owner | Blocked on |
|---|---|---|
| **IC-01 / AST-E9 / AG-1.6**: port extension for tool calls, structured output, stop reasons and usage (`runAgentStep?`, `generateStructured?`) | Backend, authored with AI | **KD-1**: whether the loop runs in the backend or in a separate AI service, and with which credential. ADR-061 #18 sets the direction (a least-privilege AI service identity; authority derived server-side) but needs security approval. The contract stays **proposed** |
| New AI env vars (`AI_MODEL`, turn deadline, tool rounds, daily limits, cost ceiling, region) | Backend + owner | IC-01 and KD-1. A configuration change needs explicit authorization |
| `/health` reporting `ai: configured`: today it is hard-coded `unconfigured` (`health.module.ts`), and `ConfigService.isAiConfigured` reads env vars only | Joint, done when the adapter lands | An adapter existing. It must then read `describe().configured`, never the env vars alone (#73 acceptance) |
| Assistant routes `/me/assistant/*`, SSE events `emergency`/`tool_status`/`citation`/`intent_*`, patient message feedback (IC-02) | Backend + AI | KD-1; proposed contract |
| Appointment intents (10-minute expiry, per the 2026-12-10 decision on #144); there is no model-facing confirm | Backend + Database | KD-2 and the intent store (DATABASE I2): **a schema change for the Database team** |
| Patient-thread retention per data category (ADR-061 #5) | Product/legal, then Backend (job) and Database | An approved retention schedule (#73, #148) |
| C2 cross-hospital context tagging, purge, save-to-record (#143) | Backend + Database + AI | Phase 22 grants/Break-Glass; Database C2 tagging contract |
| Output validation before patient release (#73, R-29) | Security/product spec, then Backend | A specification |
| Red-flag categories and EN/AR crisis wording (R-10, R-11) | Clinical governance | Clinical sign-off |
