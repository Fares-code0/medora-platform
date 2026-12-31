# ADR-064 — AI architecture: assistant inside the backend, external model provider

> **Proposed, not accepted.** This document records an owner preference and the design that follows from it.
> It authorizes no code, schema, migration, dependency, provider account, API key, live provider call or use of real patient data.
> Generation stays off: with no provider bound, the assistant answers 503.

**Status:** Proposed (Backend, 2026-12-23). Owner preference recorded; the approvals in section 14 are pending
**Owner part accepted, 2026-12-30** ([record](../DECISIONS.md#owner-decision-record--approval-of-2026-12-30)); see the note at the end. The ADR as a whole stays Proposed
**Decision register:** [docs/DECISIONS.md](../DECISIONS.md)
**Answers, once accepted:** #249, decision KD-1 in [BACKEND_CHECKLIST.md](../multi-hospital/BACKEND_CHECKLIST.md) K.3, and D-18 in #243
**Builds on:** [ADR-050](../DECISIONS.md#adr-050--patient-facing-information-layer-and-patient-ai) (patient AI), [ADR-061](ADR-061-owner-product-and-operational-decisions.md) items 5, 9, 17, 18, 19, 22, 23 and 32, DR-13 / OD-11 in [OWNER_DECISIONS.md](../multi-hospital/OWNER_DECISIONS.md)
**Related issues:** #73, #141, #142, #143, #144, #145, #269, #358
**Evidence:** `main` `2d33aef`. Code paths are under `backend/src/` unless stated; line numbers are for that commit

## 1. Question

Where does the AI assistant run, with what authority does it act, and what must be true before a real
model provider may answer a patient or a clinician?

## 2. Owner preference (2026-12-23)

**Option A:** a modular AI implementation inside the NestJS backend, with **Gemini Flash** as the
external provider.

- The backend stays responsible for authentication, authorization, patient-data access, clinical
  safety, tool execution, audit and business rules.
- The provider never gets database access.
- The patient must approve before a booking or any other consequential action.

The preference does **not** decide conversation history, deletion, retention or privacy. It does not
authorize a live provider or real patient data. Section 14 lists what is still open.

## 3. What exists today

| Control | State | Evidence |
|---|---|---|
| Provider abstraction | **Exists, text only.** One port, `AI_GATEWAY`: a system prompt and turns in, text deltas out. It has no tool calls, structured output, stop reason or token usage | `shared/ai/ai-gateway.types.ts:67-127` |
| Provider adapter | **None.** The only binding is `UnconfiguredAiGateway` | `shared/ai/ai.module.ts:29`; `shared/ai/unconfigured-ai-gateway.ts:35` |
| Default off | **Exists.** `AI_PROVIDER` and `AI_API_KEY` are optional and empty, and setting them enables nothing: no code binds an adapter from them. The patient route answers 503 before it writes anything or reads any context | `config/env.schema.ts:300-301`; `modules/ai/services/patient-ai.service.ts:237` |
| Adapter conformance tests | **Exists** for text generation | `backend/test/support/ai-gateway.contract.ts` |
| Provider and credential isolation | **Exists.** A source test allows provider packages and the key only in `shared/ai` (and `config`). Its package list must name the SDK actually chosen | `modules/ai/ai-containment.spec.ts:222-260` |
| No clinical writes by AI | **Exists.** The AI module may write only `ai_*` tables and may not use raw SQL | `modules/ai/ai-containment.spec.ts:128-210` |
| Tool allowlist and tool execution | **Missing.** There is no tool, registry or agent loop | no match in `src` |
| Server-side validation of tool arguments | **Missing**, because there are no tools. The HTTP request bodies are strict: a client cannot send a patient id or a context | `modules/ai/dto/patient-ai.schema.ts:17-31` |
| Patient confirmation of actions | **Missing.** There is no appointment intent. The assistant can therefore take no action at all | no `appointment_intents` in `backend/prisma` |
| Patient identity from the session | **Exists.** Patient only, owner only, patient resolved server-side on every turn | `modules/ai/services/patient-ai.service.ts:190-192, 468`; `patient-ai-context.service.ts:88-98` |
| Data minimization, patient assistant | **Partly.** Fixed field lists, 20 rows at most, and only the categories the message asks for. There are no results, records, notes or policy number. Earlier answers are sent again with later questions | `patient-ai-context.repository.ts:74-157`; `patient-ai.service.ts:248-252, 288-306` |
| Data minimization, clinician assistant | **Not sufficient for an external provider.** The prompt carries the patient's full name and `PT-` id, and a one-line summary of the bound record, lab order or prescription | `modules/ai/services/ai-prompt.builder.ts:101-119`; `repositories/ai-context.repository.ts:62-123` |
| Prompt-injection protection | **Partly.** The patient data block is escaped and labelled as data, and patient text travels only as user turns. The clinician prompt has no equivalent data block | `patient-ai-prompt.builder.ts:183, 203-217, 281-283` |
| Emergency check before the model | **Exists** (English and Arabic, runs with no provider). It covers the patient assistant and has no clinical sign-off | `patient-ai.service.ts:198-234`; `patient-ai-red-flags.ts:249-273`; #73 |
| Check of the model's output | **Missing.** Text is streamed to the reader as it arrives | `patient-ai.service.ts:315-318` |
| Consent to external processing | **Missing.** Only the general terms and privacy timestamps from sign-up exist. The app's per-chat opt-in is stored only as the thread's mode | `prisma/schema/03-identity.prisma:69`; `patient-app/src/i18n/messages/en.ts:1213-1221` |
| Audit | **Partly.** Thread create and delete, and each patient context read (counts and category names). A generation is written to the log stream as metadata, not to the audit ledger | `patient-ai.service.ts:154, 175`; `patient-ai-context.service.ts:128-142`; `shared/ai/ai-transcript.log.ts:102-116` |
| Timeouts, retries, circuit breaker | **Exists.** Per process, never measured against a real provider | `shared/ai/resilient-ai-gateway.ts:152-353` |
| Fallback provider | **Missing.** On failure the reader sees a fixed error message | `shared/ai/ai-gateway.errors.ts:48-57` |
| Request limits | **Partly.** Thread create and delete are always limited in production. The two send routes are limited only while `RATE_LIMIT_ENABLED` is on; the patient one counts per address, not per account | `shared/rate-limit/rate-limit.types.ts:62-87`; `rate-limit.guard.ts:69-90`; #269 |
| Token and cost limits | **Partly.** Output tokens per answer, 20 turns and message length are capped. There is no token count, daily limit or cost ceiling | `patient-ai.service.ts:84-86`; `ai-prompt.builder.ts:36-40` |
| Kill switch | **Missing as a control.** Today "off" is the absence of an adapter. Once one is bound, nothing would turn generation off for one audience or without a restart | `shared/ai/ai.module.ts:26-39` |
| Deletion | **Partly.** Deleting a thread hides it; the text stays in the database. Unlinking an account erases its `personal` and `unified` threads | `patient-ai-conversation.repository.ts:133-137`; `modules/patients/repositories/patient-account-link.repository.ts:408-410` |
| Retention | **Missing.** The job is registered but blocked, and the retention framework cannot yet place a hold on AI threads | `modules/ai/services/ai.jobs.ts:38-50`; [ADR-058](ADR-058-retention-framework.md) |
| Health status | **Fixed at `unconfigured`.** No probe reads the AI configuration | `modules/health/health.module.ts:41-44` |

**Changes since `2d33aef`, 2026-12-31.** The clinician prompt has an escaped data block, as the patient prompt does. The send
routes are limited per account (section 17). The other rows still hold: the gateway and its text-only provider interface exist; tool calling and agent
orchestration do not. An Agent Loop outside this repository: `UNVERIFIED - EXTERNAL SOURCE REQUIRED`.

## 4. Where the record or the code disagrees with the preference

| # | Disagreement | Proposed resolution |
|---|---|---|
| C-1 | ADR-061 item 5 selects a primary provider **and a fallback**. The preference names one provider | Release with one provider and a safe message on failure. A fallback is added only after passing the same gates. **Owner to confirm** |
| C-2 | ADR-061 item 18 selects an "AI service identity". Option A runs tools as the signed-in patient, with no new credential | Read item 18 as a restricted in-process tool context (section 6): the patient's authority, reduced to the allowlist, marked as assistant-originated. **Security Lead to confirm this reading** |
| C-3 | KD-10 and the plan in [AI_ARCHITECTURE.md](../multi-hospital/AI_ARCHITECTURE.md) §4.3 require a measured evaluation before a provider is approved. None exists, and Gemini is listed there as not verified | Gemini Flash is the **preferred candidate**. Approval still needs the evaluation (#142) and the contract answers (section 9). **Owner to confirm** |
| C-4 | ADR-050 in the register defines two modes, `general` and `personal`. The code has a third, `unified`, which is the default and attaches the patient's data when a message asks for it. The code cites an ADR-050 amendment that the register does not contain (`patient-ai.schema.ts:11-15`; #358) | The owner accepts or rejects the amendment before any release. This ADR does not accept it |
| C-5 | The patient app asks before it uses personal data in a chat. A `unified` thread does not ask | Consent (section 8) is decided before `unified` is used with a provider |
| C-6 | The backend is to own clinical safety, but model text reaches the reader unchecked | Output checks (section 11) before release |
| C-7 | ADR-050 leaves the clinician assistant unchanged. Binding a provider to `AI_GATEWAY` would turn on **both** assistants at once | Separate switches per audience, both off by default (section 12). The clinician assistant needs its own release decision |

ADR-050 does not contradict Option A on where the code runs: its implementation is already inside the
backend, read-only, and behind the one gateway.

## 5. Alternatives

| Option | For | Against |
|---|---|---|
| **A. Inside the backend (preferred)** | Existing sign-in, hospital isolation, limits and audit apply directly. No new credential. Provider key in one folder. Nothing new to deploy | Shares CPU, memory and database connections with the clinical API. AI releases follow backend releases. Needs strict module boundaries |
| **B. Separate AI service** | Isolated resources and releases. Clear team ownership | Needs a new credential type that the backend can tell apart from the patient app. Second place to secure, limit, monitor and staff. Streaming and cancellation cross two hops. Patient data crosses one more boundary |
| **C. Separate package, run by the backend** | Clear ownership of AI code with A's security model | A new top-level tree with its own CI rules. No isolation at run time |
| **D. App calls the provider directly** | Least backend work | Rejected: exposes a key, and bypasses authorization, safety checks and audit |

Option A is preferred because it needs no new trust relationship. Move to B only on evidence, such as
AI load measurably harming the clinical API. The port in section 7 and the tool boundary in section 6 keep that move possible.

Provider alternatives (another hosted model, or a self-hosted one) are compared in #142 on the
criteria of AI_ARCHITECTURE.md §4.3. This ADR makes no claim about their quality, price or terms.

## 6. Structure and tool authorization

```text
patient app ──► backend: sign-in, limits, emergency check
                   │
                   ▼
             AI module ──► AI_GATEWAY ──► provider adapter ──► Gemini Flash
                   │            (text and tool requests only)
                   ▼
             tool registry (allowlist, validation, audit)
                   │
                   ▼
             the same patient services the app's own routes use ──► database
```

1. **The model holds no authority.** It can only ask for a named tool. The backend decides.
2. **Allowlist.** Tools are registered in code. An unknown tool is refused. Staff tools cannot be
   registered for the patient assistant.
3. **Identity is never an argument.** No tool accepts a patient, user, role or authorizing hospital id. The
   registry passes the identity of the signed-in request. A hospital id may only filter a public search.
4. **Validation.** Each tool has a strict schema, checked on the server before it runs. Unknown fields,
   bad ids and oversized text are refused, never repaired. Results use the same field lists as the app's routes.
5. **Tools call services**, never a repository, SQL, an arbitrary URL or a staff service. A test enforces this.
6. **Bounded.** Limits on rounds, calls per round, time per tool and time per turn. Starting proposals
   are in [AI_SAFETY_AND_SECURITY.md](../multi-hospital/AI_SAFETY_AND_SECURITY.md) §7.
7. **Read tools first:** specialties, doctors, hospitals, published slots and the patient's own appointments.
   Tools that prepare an action come later, after section 10 is accepted.

The full tool contracts are in [AI_TOOLING_AND_BOOKING.md](../multi-hospital/AI_TOOLING_AND_BOOKING.md) and are not repeated here.

## 7. Provider abstraction

- Everything outside `shared/ai` uses `AI_GATEWAY` only. Provider types and errors stay in the adapter.
- The port is extended with optional tool calls, structured output, stop reasons (including refusal)
  and token usage (IC-01). Existing text generation is unchanged.
- The adapter must pass the conformance tests, extended for the new events, using recorded or invented data.
- The exact model version is pinned in configuration and recorded with each generation. "Flash" names a
  family, not a version. Changing the version repeats the evaluation gate.
- An unknown provider name stops the application at boot.
- Provider features that fetch pages, run code, store files or keep conversation state on the provider's
  side stay off unless separately approved.

## 8. Data minimization, consent and patient information

**What may be sent**

| Data | Rule |
|---|---|
| General health question | The message and the recent turns needed to answer it |
| The patient's own appointments, test status, insurance on file | Only the category asked for, with ADR-050's field list, and only under the consent rule that is accepted |
| Name, phone, email, address, national id, policy number, internal ids | Never added by the backend. Use a per-turn reference where the model must point at an item |
| Results, diagnoses, prescriptions, notes, records | Never for the patient assistant while ADR-031 is Proposed and ADR-061 item 28 stands |
| Clinician assistant | No patient name or `PT-` id. Any chart content needs its own approval |
| Free text typed by a person | It can contain anything, including other people's details. The screen must say so before the first message. Automatic removal of identifiers is an open question, not an assumed control |

**Consent (proposal; Privacy and the owner decide)**

- Before the first message, tell the person in English or Arabic that an outside company processes the
  text, what is sent, and how long it is kept.
- Record the choice on the server with its text version and time. Agreeing to the general terms is not
  treated as this consent.
- Consent to use one's own appointments, tests or insurance is separate from consent to general questions.
- Consent can be withdrawn at any time. The next message then sends nothing. Refusing never limits other parts of the app.
- Children, and people acting for someone else, are undecided. Until decided, do not release to them.

**Handling.** All AI threads are treated as health data, general ones included. Prompts, answers and tool
arguments never go to logs, metrics, error reports or analytics. Non-production environments use invented data only.
Rules for cross-hospital and emergency access are owned by #143 and are not relaxed here.

## 9. Questions for the provider contract

Nothing here states what the provider's terms are. They were not checked for this ADR. Privacy/Legal
answers each question from the signed contract and dated terms, for the exact product and plan bought.

| # | Question |
|---|---|
| P-1 | Which product is contracted (the Gemini API or Google Cloud's Vertex AI), and do the answers below differ between them or between free and paid use? |
| P-2 | Is a data-processing agreement available, and does it cover health data under the laws that apply to Medora's hospitals? |
| P-3 | Is any input or output used to train or improve models? Can that be excluded by contract? (ADR-061 item 5 requires that it is not used) |
| P-4 | How long are inputs, outputs and logs kept, including for abuse monitoring? Can this be set to zero? |
| P-5 | Can provider staff read content, when, and is Medora told? |
| P-6 | In which countries is data processed and stored, and can a region be fixed? |
| P-7 | Which sub-processors are used, and how are changes notified? |
| P-8 | How is data deleted on request, and what proof is given? |
| P-9 | Does any caching, grounding, tool or file feature store data under different terms? |
| P-10 | What are the breach-notice, availability, support and quota commitments? |
| P-11 | How long is a pinned model version supported, and what notice precedes retirement? |
| P-12 | Do the acceptable-use terms allow health-related use by patients, including minors? |

A missing answer to P-2, P-3, P-4 or P-6 blocks the provider gate.

## 10. Human confirmation

**Every booking, cancellation, reschedule or other consequential action needs the patient's own
confirmation in the app.** Text in the chat, such as "yes", is not a confirmation.

1. The assistant asks the backend to **prepare** an intent. The backend runs the same checks as a booking
   and stores what would happen. Nothing is booked.
2. The app shows a card built from database values, not from model text.
3. The patient taps **Confirm**. The app calls a route that is not a tool and that takes no parameters.
4. The backend checks owner, state and expiry again, then runs the ordinary booking service once.
5. The assistant may say "booked" only after reading a confirmed intent from the backend.

An intent is single use and expires after **10 minutes** (owner decision, 2026-12-10, #144). If the outcome is
unknown, the backend checks it and nobody is told it succeeded. This is the intent design in
[API_CONTRACT_CHANGES.md](../multi-hospital/API_CONTRACT_CHANGES.md) §10.2 (KD-2), which still needs acceptance.
The clinician assistant has no actions. Saving its text to a record stays a separate, doctor-approved step.

## 11. Clinical safety, injection and output checks

**Clinical boundaries**

- The assistant is not a clinician. It gives no diagnosis, likelihood of a condition, dose, or advice to
  start, stop or change a medicine.
- It never says that something is *not* an emergency.
- The emergency check runs before the model, on every deployment. The patient gets a fixed, reviewed answer
  and the model is not called. Categories and wording in both languages need clinical sign-off (ADR-061 item 32).
- It never explains results while ADR-031 is Proposed.
- General health answers wait for the scope decision (KD-11). A medical source library, if used, is approved by the clinical committee (ADR-061 item 17).

**Prompt injection.** Messages, names, biographies, reviews, stored free text and tool results are all
untrusted. Each is escaped and placed in a labelled data block, in both assistants. That lowers the risk but is not the
control. The control is structural: the model has no authority, no direct action and no identity argument.

**Before text is shown,** the backend checks it in short segments for false claims of a completed action,
diagnosis or dosing language, links and phone numbers that are not approved, and doctors, hospitals or times that
no tool returned. A failed check replaces the text with a fixed safe message and records a safety event without the text. These checks reduce harm; they do not prove an answer correct.

## 12. Audit, failure, limits and switches

**Audit ledger**, with no message text or argument values: generation started and ended (audience,
model version, prompt version, outcome, token counts), each tool call (name, outcome, duration), data categories read, consent
given or withdrawn, each intent change, safety events, and each switch change. Retention follows ADR-061 item 13.

**Failure**

| Case | Behaviour |
|---|---|
| Provider off, slow, failing or over quota | Fixed message in the reader's language. The rest of the app is unaffected. No invented answer |
| Failure after text has started | Stop, mark the answer incomplete, never join a second answer to it |
| Refusal by the model, or malformed output | Safe message. Not retried silently |
| Tool failure | The model gets an error code. It may not guess the data |
| Emergency check fails | Show the emergency guidance. Do not call the model |
| Fallback provider | None until one passes every gate. Never switched to silently |

**Limits before release.** Values are for the owner and Security to set.

- Sends per account, enforced in production whatever the general flag says (#269).
- One answer at a time and a daily limit per patient; a daily limit per clinician.
- Input and output token limits per turn, counted from provider usage.
- A daily and monthly cost ceiling, shared by all instances. Reaching it turns generation off, not the app.
- A bound on concurrent generations and database connections, so AI load cannot starve the clinical API.

**Switches.** One for all generation and one per audience, off by default, effective without a deployment.
Turning off needs one authorized person. Turning on needs every gate in section 13. Each change is audited.
If the switch state cannot be read, generation is off. Emergency guidance keeps working.

## 13. Release gates

All gates are required for each audience. A gate passed for one audience does not count for the other.

| Gate | Evidence | Approver | Status |
|---|---|---|---|
| G1 Architecture | This ADR accepted; KD-1 updated | Backend lead, AI engineer, owner | **Pending** (owner preference recorded) |
| G2 Tool identity | C-2 reading confirmed; boundary tests | Security Lead | **Pending** |
| G3 Provider evaluation | Dated report for the exact version, English and Arabic (#142) | AI engineer prepares; owner approves | **Not started** |
| G4 Contract and data processing | Section 9 answered; signed agreement | Privacy/Legal, owner | **Not started** |
| G5 Privacy | Impact assessment, consent text, retention and deletion rules | Privacy/Legal or DPO, owner | **Not started** |
| G6 Clinical safety | Signed emergency list and wording, scope, refusal rules, output checks | Named clinical owner (KD-9) | **Blocked**: nobody named |
| G7 Backend controls | Sections 6, 8, 10, 11 and 12 implemented and tested | Backend lead, Security Lead | **Partly built** (section 3) |
| G8 Isolation and injection tests | Two-patient, two-hospital and injection suites pass (#143, #145) | Security Lead | **Not complete** |
| G9 Quality thresholds | Agreed thresholds met; no false claim of a completed action | Clinical owner, AI engineer, owner | **Not started** |
| G10 Cost and limits | Budget, ceilings and alerts tested | Owner, Infrastructure lead | **Not started** |
| G11 Independent assessment | Report, with findings resolved | Independent assessor, Security Lead | **Not started** |
| G12 Operations | Switch drill, on-call owner, incident plan | Infrastructure lead, Backend lead | **Not started** |
| G13 Activation | G1 to G12 closed; limited first release approved | Owner | **Not authorized** |

## 14. Outstanding decisions

| # | Decision | Who decides |
|---|---|---|
| D1 | Accept Option A as the answer to KD-1 | Backend lead, AI engineer, owner |
| D2 | C-2: does the in-process tool context satisfy ADR-061 item 18? | Security Lead, owner |
| D3 | Approve Gemini Flash: exact product, version, budget, and whether the evaluation must come first | Owner, on the AI engineer's report |
| D4 | C-1: release with no fallback, or require a second approved provider | Owner |
| D5 | Provider contract answers P-1 to P-12, and processing region | Privacy/Legal, owner |
| D6 | **Conversation history:** kept or not, who may read it, whether earlier answers are sent again | Owner, Privacy/Legal, Database lead |
| D7 | **Deletion:** does a patient's delete erase the text, and when? Does unlinking erase whole `unified` threads? How does a legal hold apply? | Privacy/Legal, owner |
| D8 | **Retention** period for each audience and data category | Privacy/Legal, owner |
| D9 | **Consent:** legal basis, wording, separate consents, minors, people acting for others | Privacy/Legal, owner |
| D10 | Accept or reject the ADR-050 amendment for `unified`, including its use as the default (#358) | Owner, Patient App lead |
| D11 | Name the clinical owner (KD-9) | Owner |
| D12 | Emergency categories and wording, refusal rules, output checks | Clinical owner |
| D13 | First-release scope: navigation and appointments only, or general health questions too (KD-11) | Owner, clinical owner |
| D14 | Accept the appointment intent (KD-2) and its table | Backend, AI, Patient App and Database leads |
| D15 | Is the clinician assistant in the first release, and what may it send? | Owner, clinical owner, Privacy/Legal |
| D16 | Limits, conversation cap, cost ceiling, and who may use the switches (#269) | Owner, Security Lead |

**Recommendation for D13 and D15:** release the patient assistant first, for navigation and the patient's own
appointments. Leave general health answers and the clinician assistant off. This needs the least sensitive data and is the easiest to check.

## 15. Gap list

No record in this repository authorizes AI implementation: ADR-061 §7 withholds it, and #249 says neither option
proceeds until the decision is recorded. Group 1 therefore means *isolated and free of open decisions*. It still needs a go-ahead for that task.

**Group 1. Isolated: no provider, real data or schema change, and no open decision**

| Item | Where | Issue |
|---|---|---|
| Name the chosen provider's SDK packages in the containment test | `modules/ai/ai-containment.spec.ts` | #141 |
| Put stored text in the clinician prompt inside an escaped, labelled data block, as the patient prompt does | `modules/ai/services/ai-prompt.builder.ts` | #143 |
| Evaluation harness and invented English and Arabic scenarios, run against fakes only | tests | #142, #145 |
| Injection and two-hospital tests for what exists today | tests | #143, #145 |

**Group 2. Needs a decision first**

| Item | Waits for |
|---|---|
| Gateway extension, tool registry, read-only tools (IC-01, #141) | D1, D2 |
| Provider adapter, SDK dependency and key, boot check of the provider name, and a real AI status in `/health` | D3, D4, D5 |
| Appointment intent, its table and the app's card (#144) | D2, D14 |
| Consent storage and screens | D9 |
| History, erasure and retention jobs | D6, D7, D8 |
| Emergency list and wording; output checks | D11, D12, D13 |
| Send limits, conversation cap, usage counting, cost ceiling, switches (#269) | D16 |
| Patient name and id out of the clinician prompt; any clinician release | D15 |
| Any live call, or any use of real patient data | Every gate in section 13 |

## 16. Consequences

- If accepted, no separate AI service and no new credential type is built.
- The backend team owns the AI run-time and its load on the clinical API.
- Both assistants stay off until their gates pass. Threads, settings and emergency guidance keep working as they do now.
- Rejecting Gemini Flash later changes one adapter, not this architecture.
- On acceptance, the same change updates KD-1 and AI_ARCHITECTURE.md §3.3, and #243 D-18 is pointed here.

## 17. Owner decision, 2026-12-30

The owner accepted this ADR for their part, and asked that a provider be chosen only after the evaluation.

| # | Effect |
|---|---|
| D1 | The owner accepts Option A. The backend lead and the AI engineer must still accept it |
| D3 | The evaluation comes first. Gemini Flash stays a preference; no product, version or budget is approved |
| D16 | The rate limiter is required in production (#269). The other limits, the cost ceiling and the switches are still open |
| All others | Unchanged and open |

**Section 15, Group 1 is built** (2026-12-30), waiting for human review. Nothing in Group 2 is, except the rate limiter (D16). The gateway extension (#497) still waits for D1 and D2.

**What the evaluation can say** (2026-12-31). It runs scripted models only. It cannot establish clinical safety and cannot reliably
select a production provider, so D3 stays open: comparing real models needs the permission D3 asks for, a clinically reviewed
scenario set, and approved pass marks.

The banner at the top still applies: no provider account, live call or real patient data, and generation stays off.

**Implementation note on D16, 2026-12-31.** The row above is how the owner's approval of "production rate limiting" (2026-12-30) was
recorded; this note says how the code meets it and does not narrow it. In production, and in staging, the send routes and the thread create and delete routes of
both assistants are counted per account whatever `RATE_LIMIT_ENABLED` says, and answer 503 when nothing can count. Production and
staging also refuse to start when `AI_PROVIDER` is set and the flag is off, with or without `AI_API_KEY`. The rest of the API
follows the flag: production starts without it and logs a warning, because the per-address limit needs a verified proxy first
(#316). A patient message that describes an emergency gets the fixed answer even past the limit (section 12); Clinical and Security
have not reviewed that choice. The numbers are engineering guardrails until Security and the owner confirm them.
