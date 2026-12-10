# PHI log redaction — security-review evidence pack

| | |
| --- | --- |
| Issue | #55 (PHI withholding), item 4 "Request logging" |
| Decision | ADR-061 §3 item 11 — **B. Mask identifiers in logs (example: `PT-****45`); the exact redaction policy and tests require security review.** |
| Prior work | PR #255 (merged): `maskPatientIds` + `loggableUrl` for logged request paths |
| This change | branch `claude/backend-phi-log-redaction-55` (free-text masking, key additions, error-log e2e) |
| Status | **Awaiting security review. Not approved.** |
| Prepared | 2026-12-10, from `main` at `b836aa0` |

This document describes what the backend does today and what it does not
do. It is evidence for a reviewer. It approves nothing.

The repository has no `docs/security/` folder, so this pack sits beside the
other backend operational documents in `backend/docs/`.

---

## 1. The current masking rule (exact)

All code is in `backend/src/common/logging/redaction.ts`.

### 1.1 Public patient handles — `maskPatientIds`

- Pattern: `/(?<![A-Za-z0-9_])(pt)(-|%2d)([A-Za-z0-9_-]+)/gi`.
- A handle is `PT` or `pt`, in any case, followed by `-` or the encoded
  `%2D`/`%2d`, followed by the handle body (`[A-Za-z0-9_-]+`).
- The lookbehind leaves `APT-…` (appointment handles) untouched. A hyphen
  before `PT` is allowed on purpose, so `MR-PT-…` is still masked.
- Replacement: `PT-****` followed by the last **2** characters of the body,
  when the body is 4 or more characters long. Example: `PT-7K2M9Q45` →
  `PT-****45`.
- A body of 3 characters or fewer is masked whole: `PT-12` → `PT-****`.
- The prefix is always written as `PT-`, whatever case or encoding came in.

### 1.2 Logged URLs — `loggableUrl` (PR #255)

1. The query string is dropped entirely.
2. The path is `decodeURIComponent`-decoded. If the escape is malformed, the
   raw path is used.
3. `maskPatientIds` runs on the result.

This applies on **every** route, not only clinical ones.

### 1.3 Free text — `maskLoggedText` (this change)

1. Email addresses are replaced whole with `[email]`. Pattern:
   `/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g`.
   The TLD must be letters, so `pino@9.1.0` in a stack path is not treated
   as an address.
2. `maskPatientIds` then runs. Emails are masked first, so a local part
   shaped like a handle (`pt-1@…`) cannot leave its domain behind.

`maskLoggedText` does **not** mask:
- phone numbers;
- names;
- dates of birth;
- record handles (`MR-…`, `LAB-…`, `RX-…`);
- internal UUIDs.

See §6.

### 1.4 Key-based censoring — pino `redact` (pre-existing, extended)

- Each key in `SENSITIVE_KEYS` is censored to `[redacted]` in these places:
  - at the log-object root;
  - one level down (`*.key`);
  - under `req.body`, `req.query`, `err`, `user` and `data`.
- `req.headers.authorization`, `req.headers.cookie` and `set-cookie` are
  also censored.
- This change added these keys: `patientName`, `emergencyContacts`,
  `relationship`, `insurance`, `ipAddress`, `pushToken`, `chronicConditions`,
  `medicalNotes`, `allergen`, `reaction`, `condition`, `dosage`, `prompt`,
  `completion`.
- `message`, `content` and `title` were deliberately **not** added.
  `*.message` would censor `err.message`, the same collision that
  `error-description.ts` documents for `name` and `code`.

### 1.5 Error objects — `describeError` / `serializeLoggedError` (pre-existing, extended)

Source: `backend/src/common/logging/error-description.ts`.

**Fields logged.** Only `type` (the class), `message`, `errorCode` and
`stack`. No other enumerable property is ever copied: no `meta`, no
`response`, no `rejected[]`.

**Prisma errors** (class name starts with `Prisma`):
- The message is withheld.
- The stack is cut to frames only, because its first line repeats the
  message.

**Other errors** (this change):
- The message and the stack are passed through `maskLoggedText`.

**`err` given as a string** (this change). Some call sites log `{ err: messageOf(e) }`. That string is now passed through `maskLoggedText`.

### 1.6 Backstop for every logger — pino `hooks.logMethod` (this change)

Source: `logger.config.ts`, calling `maskLogArguments`.

Every log call in the process passes through `maskLoggedText` as follows:
- every string argument (the message, and format-string arguments);
- every string value of the merge object;
- every string value of the plain objects and arrays directly inside the
  merge object.

Limits:
- Nothing deeper than one level is touched.
- Nothing that is not a plain object or array is touched. `Error`, `req` and
  `res` keep their own serialisers.
- The caller's objects are copied, never mutated, and only the branch that
  changed is copied.
- **Fast path.** `maskLoggedText` returns its input untouched, with no regex
  replacement, unless the text contains `@` or `pt` in some case.
  `maskLogArguments` returns the caller's own argument array when nothing
  changed. It still walks the arguments one level deep, so there is a small
  per-call cost.
- **Measured cost** (`tsx`, 1,000,000 calls after warm-up, on the session
  container):
  - a typical clean job-log call (5-field object plus a message): about
    0.58 µs per call, returning the same array;
  - a call carrying a handle: about 0.93 µs.
  - This is indicative only, not a production benchmark.
- The hook never throws. On any failure it passes the arguments through
  unchanged.

Nest's `Logger` writes through nestjs-pino in production (`main.ts:34`,
`app.useLogger`), so the hook covers every `new Logger(...)` in `src/`.

### 1.7 What never reaches a log

Request and response bodies are never serialised. The `req` serialiser
emits only `id`, `method` and `url` (the `loggableUrl` form). The `res`
serialiser emits only `statusCode`.

---

## 2. Log sinks and what each carries after this change

| Sink | Where | Carries | PHI handling |
| --- | --- | --- | --- |
| Access log (pino-http, one line per request) | `logger.config.ts` serialisers | request id, method, URL, status, response time | URL per §1.2; no body, no query; hook §1.6 |
| Exception filter, 5xx only | `common/http/all-exceptions.filter.ts:80` | `err` (`describeError`), correlationId, path, method | §1.5 for `err`; path per §1.2; 4xx are not logged by the filter |
| Application loggers (`new Logger(...)` across `src/`) | see §3 | per call site | `{ err }` per §1.5; strings and top-level fields per §1.6; keys per §1.4 |
| Audit-write failure lines | `shared/audit/prisma-audit.writer.ts:86`, `transactional-audit.writer.ts:61` | `err`, action, entityId | `entityId` now `maskPatientIds`-masked (it is the `PT-…` handle for patient events, e.g. `patient.service.ts:317`) |
| AI transcript log | `shared/ai/ai-transcript.log.ts:103` | event, conversationId, userId, patientBound, contextMode, char counts, duration, outcome, errorCode | metadata only (ADR-050); fields picked by name, no prompt/completion text |
| Mail failure | `shared/mail/smtp.mailer.ts:121` | SMTP diagnostics (code/response code/command), recipient **domain**, subject | address never logged; subject is a fixed notification-rule title today (§3) |
| Process stdout/stderr outside pino | `main.ts` boot errors, `src/cli/*` | env validation messages; CLI operator output | not request-driven; see §3 |
| Metrics (`/metrics`) | `shared/metrics/metrics.registry.ts` | route **template** (`/api/v1/patients/:id`), method, status class, job/cache names | no ids in label values (`metrics.registry.ts:24` documents the rule) |

---

## 3. Inventory: every way PHI or patient identifiers can reach application logs

The inventory was built with `grep -rn "logger\.\(log\|warn\|error\|debug\|verbose\|info\|fatal\)(\|console\.\(log\|warn\|error\|info\)(" backend/src | grep -v spec`. That
returned 129 call sites in 58 files. Every site that logs an error, an id or
free text was read.

Status values:
- **masked** — the identifier is masked or withheld now.
- **not PHI** — the value carries no patient identifier.
- **gap** — still open.

### 3.1 Request and exception path

| # | Site | What could leak | Status |
| --- | --- | --- | --- |
| 1 | pino-http `req.url` (`logger.config.ts` `req` serialiser) | `PT-…` in path; names in `?q=` | **masked** (#255): path masked, query dropped |
| 2 | Exception filter `path` (`all-exceptions.filter.ts:85`) | same | **masked** (#255) |
| 3 | Exception filter `err.message` / `err.stack` for a 5xx non-Prisma error or `AppException` | a message interpolating a handle or email | **masked** (this change, §1.5). No `AppException`/`new Error` in `src/` currently interpolates a patient id. Checked by grepping `new AppException…\${` and `new Error(\`` |
| 4 | Exception filter for a Prisma error (P2002 unique / FK / CHECK) | `meta.driverAdapterError.cause.detail` = Postgres `DETAIL` (`Key (public_id)=(PT-…)`, `Failing row contains (…)`) | **masked** (pre-existing): message withheld, frames only, enumerables dropped. Now also proven against a real P2002 in e2e |
| 5 | Exception filter for a 4xx | — | **not logged** by the filter (by design). The access line carries status and masked path only |
| 6 | Response bodies | — | **unchanged** by this work. Asserted in e2e: an `AppException`'s client message is returned verbatim |

### 3.2 Error objects logged by services (`{ err: error }`, through the serialiser — §1.5)

| Site | Status |
| --- | --- |
| `auth/services/login-event.service.ts:60`, `password.service.ts:57` | masked (Prisma message withheld; others masked) |
| `notifications/services/notification-dispatch.service.ts:95` (`err`, topic, eventId) | masked via serialiser; topic and eventId not PHI |
| `files/services/orphan-sweep.service.ts:70`, `malware-scan.service.ts:132` (`err`, fileId uuid) | masked; fileId is an internal uuid |
| `shared/files/s3-file-storage.ts:195` (`err`, operation, key) | masked; `key` is `<kind>/<yyyy>/<mm>/<uuid><ext>` (`s3-file-storage.ts:206`). Not PHI |
| `shared/files/clamav-malware-scanner.ts:64`, `profile-photo-urls.ts:128` | masked |
| `shared/outbox/prisma-outbox.ts:60` (`err`, topic, dedupeKey) | masked via serialiser; dedupeKey string masked by the §1.6 hook |
| `shared/activity/prisma-activity.recorder.ts:55`, `shared/cache/cache.service.ts:180`, `shared/idempotency/idempotency.interceptor.ts:190`, `config/policy.service.ts:68`, `modules/health/**` | masked |
| `shared/audit/prisma-audit.writer.ts:86`, `transactional-audit.writer.ts:61`, `auth/services/successor-retention.service.ts:120` (`describeError`) | masked |
| `shared/jobs/job-runner.service.ts:145` and `bullmq-job-queue.ts:149,166` (`err: messageOf(error)`, a string) | **masked** (this change: string `err` goes through `maskLoggedText`) |

### 3.3 Free-text message strings built at the call site

| Site | Content | Status |
| --- | --- | --- |
| `shared/authz/permission-resolver.service.ts:188,197,206,220` (`asMessage(error)` as the message) | a Prisma error's raw message bypassed the Prisma withholding | **masked** (this change: `asMessage` goes through `describeError`; a Prisma error logs its class and code) |
| `shared/authz/redis-permission-cache.ts:89`, `shared/cache/redis-cache.backend.ts:39`, `shared/rate-limit/redis-rate-limiter.ts:85` (`${error.message}` of a Redis connection error) | connection errors | not PHI; also covered by the §1.6 hook |
| `appointments/services/hospital-timezone.ts:158` (`${reason}`) | hospital id/name and zone | not PHI; hook-covered. Not edited (appointments is owned elsewhere) |
| `shared/database/prisma.service.ts:196,221,256`, `shared/rate-limit/*`, `shared/jobs/jobs-bootstrap.service.ts` | boot/config text | not PHI |

### 3.4 Identifier fields in logged objects

| Site | Field | Status |
| --- | --- | --- |
| Audit writers (above) | `entityId` = `PT-…` for patient events | **masked** (explicit `maskPatientIds` + hook) |
| `shared/audit/logging-audit.dispatcher.ts:25` | `audit.entityId`, `audit.metadata` | not bound (`audit.module.ts:29` binds `PrismaAuditWriter`). If rebound, `audit.entityId` is hook-masked (one level), but `audit.metadata.*` is two levels deep and is **not** masked → latent gap |
| `shared/authz/permission-resolver.service.ts`, `shared/ai/ai-transcript.log.ts` | `userId` (internal uuid) | not a public patient handle. Whether a user uuid counts as an identifier is a review question (§6 Q6) |
| `auth/services/refresh.service.ts:238,271` | `sessionId` | not PHI |
| `files/services/malware-scan.service.ts:123`, `clamav-malware-scanner.ts:74,79`, `unconfigured-malware-scanner.ts:28` | `fileId` uuid, engine, clamd reply/signature | not PHI |
| `shared/authz/hospital-patient-scope.shadow.ts:221,223` | outcome, role, reason | not PHI (#55 noted that the *access* line carried the path; now masked) |
| `shared/mail/smtp.mailer.ts:121` | `subject` | not PHI **today**: the subject is `delivery.title` (`notification-delivery.service.ts:240`), and every title is a fixed string in `notification-rules.ts`. This depends on the titles staying fixed → residual risk R3 |
| `administration/services/jobs.service.ts:86,203` | job name, error class | not PHI |
| `auth/services/step-up.service.ts:234`, `patients/services/patient-account-link.service.ts:244` | error **class name** only | not PHI |

### 3.5 Request/response bodies and queries

- No serialiser emits a body or a query string (§1.7).
- `grep -rn "request.body\|req.body\|request.query" backend/src | grep -i log` finds no logging of either.
- `req.body.*` and `req.query.*` are on the redact list anyway, as defence in depth.

### 3.6 Outside the application log

These are not log sinks, but they came up during the audit. G1 and G2 were
fixed in a follow-up commit at the coordinator's request; the others are
reported only.

| Site | Observation |
| --- | --- |
| `shared/jobs/job-runner.service.ts:145` → `job-metrics.service.ts:79` `lastError` → `administration/services/jobs.service.ts:265` | **G1, fixed.** A failed job's error text (`messageOf`) is held in memory and returned by the admin jobs API. **Correction to the first version of this pack**, which called it "raw": `messageOf` already ran `describeFailure` → `sanitizeDeadLetterError` (`shared/jobs/dead-letter-redaction.ts:63-90`), which replaces `PT-`/`APT-` handles with `[redacted-id]`, emails with `[redacted-email]`, and Postgres row text (`DETAIL:`, `Failing row contains`, `invocation:`) with `[redacted]`. The one form it missed was the encoded `PT%2D…`. `messageOf` now also runs `maskLoggedText` (`job-runner.service.ts:341`), which closes that form. Nothing in `modules/administration/**` changed. |
| `notifications/repositories/domain-event.repository.ts:85` | **G2, fixed.** The outbox `lastError` column stored the raw fan-out error message, truncated to 2000 characters. It now stores `maskLoggedText(sanitizeDeadLetterError(error))`, the same redaction as a dead letter plus the encoded-handle mask. This changes the cap from 2000 to 1000 characters (`DEAD_LETTER_ERROR_MAX_CHARS`) and collapses whitespace. It is a database column, not a log; no schema change. |
| `src/cli/bootstrap-admin.command.ts:55,57` | Prints the invited **staff** administrator's email to the operator's terminal. This is operator-invoked, not a patient, and not the log store. |
| `main.ts:103` | `console.error(error.message)` for boot environment validation only. Not PHI. |

---

## 4. Test evidence

All of the following were run locally on this branch against PostgreSQL
`medora_test` and Redis.

| Spec | What it proves |
| --- | --- |
| `src/common/logging/redaction-url.spec.ts` (#255) | the URL mask, including the case, encoding, `APT-` exemption, malformed escape and query-drop cases |
| `src/common/logging/redaction-text.spec.ts` (new) | `maskLoggedText` cases (handle, email, handle-shaped local part, `APT-`/`MR-`/`LAB-` untouched, versioned stack path untouched); `maskLogArguments` (one level only, no mutation, `Error` left to its serialiser, never throws); `describeError` masks the message and stack; a string `err` is masked; the production logger masks `err`, the message string, a top-level field and format arguments; the new keys are censored; `err.message` is **not** censored |
| `src/common/logging/error-description.spec.ts` (pre-existing) | the Prisma message and `meta` are dropped; enumerable extras are dropped; `type`/`errorCode` escape key redaction |
| `src/common/http/all-exceptions.filter.spec.ts` (pre-existing) | 5xx logged with cause; Prisma message withheld; 4xx not logged; path drops the query |
| `test/request-log-patient-id-masking.e2e-spec.ts` (#255) | clinical routes (chart, profile, notes, vitals, allergies, lower-case, `%2D`, 404) write only `PT-****xx` to the access log |
| `test/error-log-phi-masking.e2e-spec.ts` (new) | With the production nestjs-pino logger installed and capture taken at pino's destination, a 5xx on `GET /patients/:id/profile` writes no clear handle or email. Three cases: (a) an `Error` whose message carries a handle and an email (the requesting doctor's, i.e. staff: the patient fixture has no email; the mask is shape-based, so this proves the mechanism); (b) a 503 `AppException` interpolating the handle, whose **response body stays verbatim**; (c) a **real** Prisma P2002 on `patients.public_id` carrying another chart's handle. Class, `errorCode`, frames, the masked path and the method remain. The spec also asserts that the patient's name and phone are absent, but those values are never injected into an error, so that is an **incidental-leak check only, not masking evidence**: name and phone are not masked in free text (R1, Q5) |
| `src/shared/jobs/job-runner-phi.spec.ts` (new, G1) | `messageOf` keeps no handle (plain, lower-case, `PT%2D`) or email; a job that throws an `Error` carrying `PT-7K2M9Q45` and an email leaves a metrics `lastError` (what the admin jobs API returns) with neither |
| `test/outbox-last-error-masking.e2e-spec.ts` (new, G2; no database) | `DomainEventRepository.recordFailure` writes a `lastError` with no handle, encoded handle, email, name or phone (the last two only inside a `Failing row contains` driver line); clean text is kept readable |

**Negative control.** `error-description.ts` and `logger.config.ts` were
reverted to `main` and the new e2e was run. Cases (a) and (b) **fail** and
case (c) passes, because the Prisma withholding pre-dates this change. With
the fix restored, all three pass.

**Results on this branch:**
- `npx vitest run src/common src/shared test/request-log-patient-id-masking.e2e-spec.ts test/error-log-phi-masking.e2e-spec.ts`: 84 files, **1180 passed**, 0 failed.
- Log-adjacent suites (`hospital-patient-scope`, `staging-boot-checks`, `auth-refresh`, `rls-runtime-role` e2e; `successor-retention`, `discovery.location-privacy` specs): 6 files, 178 passed, 1 skipped, 0 failed.
- `npx tsc --noEmit`: clean.
- `eslint` on the touched files: clean.

The full backend suite was not run.

**Test caveat.** The e2e harness (`test/support/auth-app.ts`) does not call
`app.useLogger`, so by default Nest's `Logger` writes through the console
logger in e2e, not through pino. A test that mocks `Logger.prototype`
records the raw, unmasked arguments, before any pino masking. The new e2e
installs the pino logger explicitly. Suites that do not install it are not
evidence about the `Logger` path.

---

## 5. Known residual risks

| ID | Risk | Notes |
| --- | --- | --- |
| R1 | Free text masks only `PT-` handles and email addresses | A patient's **name**, **phone**, **DOB** or a **record handle** inside an error message would be logged. No current call site does this (§3). The control is the convention in `error-description.ts` and MG §11.6, plus review. |
| R2 | The hook goes one level deep only | A string two levels down (e.g. `{ a: { b: { c: 'PT-…' } } }`, or `audit.metadata.*` if `LoggingAuditDispatcher` were rebound) is not masked. |
| R3 | The mail `subject` is logged | It is safe only while notification titles stay fixed strings. A templated title naming a patient would be logged. |
| R4 | Two characters of the handle are kept | With sequential handles (`PT-<sequence>`), the last two characters plus the time and route narrow the candidates to roughly 1 in 100 of the charts touched in that window. This is an owner/security trade-off (Q1). |
| R5 | Over-masking | Any `pt-…`/`PT-…` token not preceded by a word character is masked, including non-patient text such as a path segment `/pt-tools/`. This is accepted as harmless, but it can hide diagnostic text. |
| R6 | The audit-write failure line now logs a **masked** `entityId` | `prisma-audit.writer.ts` states that its failure line exists so that a lost audit row is "reconstructible from the log". With masking, the row is not reconstructible from the log alone; the action, correlation id and time remain. |
| R7 | Two masking vocabularies | Job and outbox error text use the dead-letter redactor (`[redacted-id]`: the handle is removed whole, `APT-` too), while logs keep `PT-****45`. Both withhold the handle, but the forms differ (see Q10). |
| R8 | Log retention, access control and shipping | These are not defined in this repository's code. Masking reduces content but does not govern who reads the log store, or for how long. |

---

## 6. Security review requested (ADR-061 §3 item 11) — not yet approved

Nothing in this document, in the code, or in the tests constitutes approval.
ADR-061 §3 item 11 makes the exact policy and its tests subject to security
review. The following questions are for the Security Lead (and the DPO,
where marked):

1. **Characters kept.** Keep the last 2 characters of the handle (`PT-****45`, the owner's example)? Keep fewer (0 → `PT-****`)? Or log a keyed hash so two lines about the same chart can be correlated without revealing it? Is the ≤3-character "mask whole" threshold right?
2. **Scope.** Mask handles on **all** routes and in all log text (the current behaviour), or only on clinical routes as issue #55 item 4 first proposed?
3. **Record handles.** Should `MR-…`, `LAB-…` and `RX-…` (and `APT-…`) be masked too? They are not patient identifiers by themselves, but each resolves to exactly one patient.
4. **Email.** Replace the whole address (current behaviour: `[email]`), or keep the domain (the mailer already logs the recipient domain for diagnosis)? Should staff emails be treated differently from patient emails?
5. **Phone, name and DOB in free text.** Is the current position acceptable: no pattern masking, with reliance on call-site discipline and the "never log bodies" rule? If not, which phone format(s) should be masked (E.164 `+…` only?), given that loose digit patterns damage durations, ports and line numbers?
6. **Internal UUIDs.** Are user and patient database UUIDs in logs (`userId`, `fileId`, `conversationId`) acceptable as pseudonymous operational ids under the logging policy?
7. **Audit-loss line.** Is a masked `entityId` acceptable on the audit-write failure line (R6)? Or should that one line keep the clear handle, on the grounds that the line is the only record of a lost audit row, under stricter log access?
8. **Depth of the backstop.** Is masking one level into logged objects sufficient (R2)? Or should it be a full deep walk, with the performance cost on every line?
9. **Retention and access (DPO).** What is the retention period of the application log store, and who may read it? Does this masking policy change the answer?
10. **Out-of-log surfaces.** The job `lastError` (admin API) and the outbox `lastError` column (G1, G2) now remove handles whole (`[redacted-id]`) instead of using `PT-****45`. Is the stricter form right there, and should the two vocabularies be unified?
11. **Acceptance test.** Is the combination of the two log-capture e2e suites in §4 sufficient evidence for issue #55's criterion "no `PT-` identifiers in logs"? Or is a production-log sample review also required?

| Field | Value |
| --- | --- |
| Reviewer | _unassigned_ |
| Outcome | _pending_ |
| Date | _—_ |
