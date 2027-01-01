# PHI log redaction — security-review evidence pack

| | |
| --- | --- |
| Issue | #55 (PHI withholding), item 4 "Request logging" |
| Decision | ADR-061 §3 item 11 — **B. Mask identifiers in logs (example: `PT-****45`); the exact redaction policy and tests require security review.** |
| Prior work | PR #255 (merged): `maskPatientIds` + `loggableUrl` for logged request paths (since 2027-01-01 `loggablePath`, §1.2) |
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

### 1.2 Logged paths — `loggablePath` (2027-01-01; replaces `loggableUrl`, PR #255)

A line is built from the **route that answered the request**, never from the
path that was sent. The route comes from `common/http/matched-route.ts`, which
the metrics labels use as well.

1. The query string is never part of it.
2. A route parameter is replaced by its value only when the **whole** value is
   an identifier of the platform's own making:
   - a uuid;
   - `APT-`, `MR-`, `LAB-` or `RX-` and a sequence number;
   - a `PT-…` handle, written as §1.1 masks it;
   - a platform API key, of which only the prefix is written (§1.3).
3. Every other value (a name, an email address, a phone or record number, text
   beside an identifier) is not written. The parameter stays as the route names
   it: `/api/v1/patients/:patientId`.
4. Without a route there is a fixed mark and nothing else: `<unmatched>` for a
   404, as in the metrics, and `<before routing>` for any other status (a
   middleware answered, or the client left first).

Express decodes the parameters, so an encoded value is judged as the router
sees it. This applies on **every** route, not only clinical ones.

**Where it stands.** One field, `path`, on two lines: the access line, which is
written when the response is finished, and the exception filter's line. A line
written while a request runs carries `req.id` and `req.method` and no address;
`req.url` no longer exists. To find a request, search `req.id`; to find the
requests of a route, search `path`.

### 1.3 Free text — `maskLoggedText` (this change)

1. Email addresses are replaced whole with `[email]`. Pattern:
   `/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g`.
   The TLD must be letters, so `pino@9.1.0` in a stack path is not treated
   as an address.
2. `maskPatientIds` then runs. Emails are masked first, so a local part
   shaped like a handle (`pt-1@…`) cannot leave its domain behind.

Since #411 (2026-12-31), `maskLoggedText` first cuts the secret
off a platform API key, and so does `loggablePath`: `mdra_live_0a1b2c.<secret>` → `mdra_live_0a1b2c.[redacted]`
(`maskApiKeys`). The prefix is shown in the key list and stays. The dot may be
percent-encoded, also more than once.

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
- #411 added `keyHash`, `key_hash` and `req.headers["x-api-key"]`.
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
emits only `id` and `method`. The `res` serialiser emits only `statusCode`.
The address a client sent is not written in any form; `path` is §1.2's.

---

## 2. Log sinks and what each carries after this change

| Sink | Where | Carries | PHI handling |
| --- | --- | --- | --- |
| Access log (pino-http, one line per request) | `logger.config.ts` serialisers | request id, method, `path`, status, response time | `path` per §1.2; no body, no query; hook §1.6 |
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
| 1 | pino-http access line, `path` (`logger.config.ts` `customSuccessObject`, `customErrorObject`) | `PT-…` in path; names, addresses and numbers in the path or in `?q=` | **masked** (#255; since 2027-01-01 by §1.2): the route, with known identifiers only |
| 2 | Exception filter `path` (`all-exceptions.filter.ts`) | same | **masked** (same function) |
| 3 | Exception filter `err.message` / `err.stack` for a 5xx non-Prisma error or `AppException` | a message interpolating a handle or email | **masked** (this change, §1.5). No `AppException`/`new Error` in `src/` currently interpolates a patient id. Checked by grepping `new AppException…\${` and `new Error(\`` |
| 4 | Exception filter for a Prisma error (P2002 unique / FK / CHECK) | `meta.driverAdapterError.cause.detail` = Postgres `DETAIL` (`Key (public_id)=(PT-…)`, `Failing row contains (…)`) | **masked** (pre-existing): message withheld, frames only, enumerables dropped. Now also proven against a real P2002 in e2e |
| 5 | Exception filter for a 4xx | — | **not logged** by the filter (by design). The access line carries status and the `path` of §1.2 only |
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
| `src/common/logging/redaction-url.spec.ts` (#255, 2027-01-01) | the logged path behind a real router: handles in every case and encoding, the identifiers that stay, names, addresses, phone and record numbers that do not, text beside an identifier, a malformed escape, no route, a request answered before routing, the query string |
| `src/common/logging/redaction-text.spec.ts` (new) | `maskLoggedText` cases (handle, email, handle-shaped local part, `APT-`/`MR-`/`LAB-` untouched, versioned stack path untouched); `maskLogArguments` (one level only, no mutation, `Error` left to its serialiser, never throws); `describeError` masks the message and stack; a string `err` is masked; the production logger masks `err`, the message string, a top-level field and format arguments; the new keys are censored; `err.message` is **not** censored |
| `src/common/logging/error-description.spec.ts` (pre-existing) | the Prisma message and `meta` are dropped; enumerable extras are dropped; `type`/`errorCode` escape key redaction |
| `src/common/http/all-exceptions.filter.spec.ts` (pre-existing) | 5xx logged with cause; Prisma message withheld; 4xx not logged; path drops the query |
| `test/request-log-patient-id-masking.e2e-spec.ts` (#255) | clinical routes (chart, profile, notes, vitals, allergies, lower-case, `%2D`, 404) write only `PT-****xx` to the access log. Since 2027-01-01 also: names, an email address, a phone number and record numbers in the path of existing and missing routes leave one line per request with the route, and none of the typed text in any line, also when the request is refused before routing (413, 415, broken JSON, a malformed escape) |
| `test/error-log-phi-masking.e2e-spec.ts` (new) | With the production nestjs-pino logger installed and capture taken at pino's destination, a 5xx on `GET /patients/:id/profile` writes no clear handle or email. Three cases: (a) an `Error` whose message carries a handle and an email (the requesting doctor's, i.e. staff: the patient fixture has no email; the mask is shape-based, so this proves the mechanism); (b) a 503 `AppException` interpolating the handle, whose **response body stays verbatim**; (c) a **real** Prisma P2002 on `patients.public_id` carrying another chart's handle. Class, `errorCode`, frames, the masked path and the method remain. Since 2027-01-01 also: a 5xx for a path with a typed name leaves the route on both lines and the name on none. The spec also asserts that the patient's name and phone are absent, but those values are never injected into an error, so that is an **incidental-leak check only, not masking evidence**: name and phone are not masked in free text (R1, Q5) |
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

---

## Engineering review answers (2026-12-11)

> **This section is engineering evidence. It is NOT the Security Lead / DPO
> sign-off that ADR-061 §3 item 11 requires.** It records what the code
> does, checked against the code and by tests, and it fixes only defects
> where the code failed the policy as written. It decides nothing about the
> policy. The review stays **open** until the Security Lead (and the DPO for
> Q6 and Q9) record an outcome in the table at the end of §6.

Prepared from `main` at `9db7b75`, on branch
`claude/phi-redaction-security-review`. Every value in the tests named here
is synthetic (`PT-7K2M9Q45`, addresses on `example.test`, "Synthetic Probe
Name").

### E.1 Defects found and fixed in this change

Each one wrote a patient handle to a log line in clear, which ADR-061 §3
item 11 ("Mask identifiers in logs") forbids as written. None needed a
policy change.

| ID | Defect | Fix | Regression test |
| --- | --- | --- | --- |
| D1 | `logger.error(error)`, or `logger.error({ err: error })` with no message string: pino copies the **raw** `error.message` into the line's `msg` (pino `lib/proto.js` `write()`), after the `logMethod` hook and past the `err` serialiser. A handle was written in clear, and a Prisma error's message, which `describeError` withholds under `err`, was written in full. No call site in `src/` uses this shape today (all pass a message), but §1.6's "every log call" claim did not hold. | `describeLoggedErrors` (`src/common/logging/error-description.ts:129`) runs first in the hook (`logger.config.ts:62-68`). An argument that is an `Error` becomes `{ err: <description> }`, so the `msg` pino derives is the masked message, or none for Prisma. | `redaction-bypass.spec.ts` › "defect fixed: an error logged without a message …" (4 tests) |
| D2 | An `Error` under any key other than `err` (`{ error }`, `{ cause }`, `{ data: { err } }`, `{ errors: [e] }`). Only `err` has a serialiser, so pino wrote every enumerable property, including a Prisma error's `meta.driverAdapterError.cause.originalMessage` (`invalid input syntax for type uuid: "PT-…"`, observed against Postgres). This contradicts §1.5 ("no `meta`"). No call site in `src/` uses such a key today. | The same function replaces each `Error` with `describeError`'s allow-listed description, at the hook's existing reach (an argument, and one level into the merge object). | `redaction-bypass.spec.ts` › "defect fixed: an error under a key other than `err`" (6 tests); `test/phi-log-prisma-errors.e2e-spec.ts` (3 real Prisma errors × 3 logging shapes) |
| D3 | The access log's `req.id` is the client's `X-Correlation-Id`. Its sanitiser (`correlation.ts:34`, `[A-Za-z0-9._:-]`) admits `PT-7K2M9Q45`. The id is a **child-logger binding** (pino-http `logger.js:145`), which the `logMethod` hook never sees, so it was written in clear on every line of that request. The exception filter's `correlationId` field was already masked by the hook, so the two lines disagreed. | The `req` serialiser masks the id (`logger.config.ts:77`). A generated or frontend uuid is hex and never contains `pt`, so it is unchanged and support references still resolve. | `redaction-bypass.spec.ts` › "defect fixed: the request id on the access log" |

**Negative control.** With `logger.config.ts` and `error-description.ts`
taken back to `main`, all 10 "defect fixed" tests in
`redaction-bypass.spec.ts` and all 3 tests in
`phi-log-prisma-errors.e2e-spec.ts` fail. With the fix, they pass.

### E.2 Bypass probes that hold today (verified, no change)

All are asserted in `redaction-bypass.spec.ts` › "verified: …" or in the
existing specs named.

| Probe | Result | Evidence |
| --- | --- | --- |
| `Error` with `cause` | `cause` is never written | `error-description.ts:54-79` (four-field allow-list); test "does not follow `cause`" |
| `AggregateError` | the inner errors are never written | same; test "does not write the errors inside an AggregateError" |
| Enumerable extras on an error (`detail`, `meta`, `response`) | dropped | same; test "writes an error's enumerable extras nowhere"; `error-description.spec.ts` |
| Real Prisma errors: P2002 (filter), P2010 raw query quoting the value, `PrismaClientValidationError` rendering the call's arguments (handle, name, email), P2025 | message withheld, frames only, class and `errorCode` kept | `error-description.ts:67,77`; `error-log-phi-masking.e2e-spec.ts` (P2002); `phi-log-prisma-errors.e2e-spec.ts` (the other three) |
| `Map`, `Set` | written as `{}` | test "writes a Map or a Set as `{}`" |
| Object format arguments (`%j`, `%o`) | masked: pino formats after the hook has masked the string values | test "masks a format argument that is an object" |
| Headers (`Authorization`, `Cookie`), request body, query string | never written: the `req` serialiser emits `id` and `method` only, and `path` has no query (§1.2) | `logger.config.ts`, `redaction.ts` `loggablePath`; test "writes id, method, masked path and status — no header, cookie, query or body" |
| Encoded handles in the path (`%2D`, `%50T-`, lower case) | masked: the router has decoded the parameter | `redaction.ts` `loggablePath`; `redaction-url.spec.ts` |
| Circular references | no throw; pino writes `[Circular]` | probe (the hook's walk is depth-bounded, `redaction.ts:270-290`) |
| The fast path (`redaction.ts:241`) | cannot skip a maskable string: both patterns need `@` or `pt` (case-insensitive), which is exactly what the fast path tests | reading `redaction.ts:148,212,215,241`; it also cannot skip anything the patterns would not match anyway |
| `console.*` in `src/` | only `main.ts:103` (env validation text at boot) and `src/cli/*` (operator terminal) | `grep -rn "console\." src` |
| Nest `Logger` | writes through nestjs-pino in production (`main.ts:34`), so the hook applies; nestjs-pino turns `logger.error(error)` into `{ err: error }` with no message, which is D1 | `node_modules/nestjs-pino/Logger.js` `call()` |

**Observability is preserved.** The access line still carries the request
id, method, masked path, status and `responseTime` (asserted in the access
test above). The exception filter's line carries `correlationId`, the
masked path, method, and `err.type` / `err.errorCode` / frames
(`all-exceptions.filter.ts:80-89`). Since 2027-01-01 the masked path is the
route template with the known identifiers filled in (§1.2), so a log line and
a metrics label can be matched. The
filter line does not carry the status; the access line for the same id
does.

### E.3 Findings outside the files this change may edit (reported, not fixed)

| ID | Finding | Evidence | Suggested owner and fix |
| --- | --- | --- | --- |
| X1 | **No `unhandledRejection` / `uncaughtException` handler.** Node's default prints `util.inspect(error)` to stderr, which includes enumerable properties: for a Prisma error, `meta` with the refused value. This bypasses pino entirely. Reproduced with Node 22: a rejected error carrying `meta.cause.detail = 'Key (public_id)=(PT-…)'` prints that line. | `main.ts:110` (`void bootstrap()`); `grep -rn unhandledRejection src` finds nothing | Backend (`main.ts`): register `process.on('unhandledRejection', …)` and `process.on('uncaughtException', …)` that log `{ err }` through the app's pino logger and then exit non-zero. Needs a decision on crash semantics, so not done here. |
| X2 | **Boot failures are written by Nest's console logger, not pino.** `NestFactory.create(…, { bufferLogs: true })` flushes buffered logs to the default `ConsoleLogger` if creation throws, and `ExceptionHandler` logs `exception.message` and `exception.stack` raw. A Prisma error during `onModuleInit` would print its message. Not request-driven. | `main.ts:32-34`; `@nestjs/core/errors/exception-handler.js:9` | Backend: as X1, or accept as boot-only. |
| X3 | **Nest's `error(message, stack)` contract loses the Prisma class.** nestjs-pino rebuilds it as `new Error(message)` with the original stack (`Logger.js` `isWrongExceptionsHandlerContract`), so `describeError` sees `Error`, not `Prisma…`, and keeps the message (handles and emails still masked, names not). Reached only through Nest's own exception handlers, which the `@Catch()` filter pre-empts on the HTTP path. | `error-description.ts:67` (class-name test) | Security question Q13 below; a possible hardening is also to treat a stack whose first line starts `Prisma…Error:` as Prisma. |
| X4 | **`idempotency_records` holds response bodies** (patient identity and note text since PR #279) as plain JSON for 24 hours, per user. Not a log, but a second copy of PHI outside the clinical tables. | `shared/idempotency/idempotency.store.ts:11,145,209,216` | DPO, with Q9/Q10. |

### E.4 Answers to the eleven questions

Status values: **Verified** (the code does what the pack says, proven by a
test); **Defect fixed in this PR**; **Needs Security-DPO decision**. Every
question that asks "is this acceptable" stays **Needs Security-DPO
decision**: engineering can only state the behaviour.

| Q | Engineering finding | Evidence | Status |
| --- | --- | --- | --- |
| 1. Characters kept | Code matches the owner's example: last 2 kept when the body is ≥4 characters, whole body masked at ≤3, prefix normalised to `PT-`, mask idempotent (`PT-****45` does not re-match). **New fact for the reviewer:** handles are `PT-<sequence>` and `patient_identity_seq` starts at **2000**, so today every handle has a 4-digit body: `PT-2417` logs as `PT-****17`, i.e. half its digits, and the leading digits are guessable from the sequence's current range. R4's "1 in 100" therefore overstates the protection while the sequence is below 10000. No keyed-hash option is implemented. | `redaction.ts:164-169`; `patient.service.ts:420-421`; `prisma/migrations/20260911100000_m10_patient_identity_sequence/migration.sql:45-47` (`START WITH 2000`); `redaction-url.spec.ts` | Verified (behaviour) · **Needs Security-DPO decision** (policy) |
| 2. Scope | Handles are masked on **every** route and in every log string the hook reaches, not only clinical routes. The path is written when the route is known (§1.2). | `redaction.ts` `loggablePath`; `logger.config.ts`; `request-log-patient-id-masking.e2e-spec.ts` | Verified · **Needs Security-DPO decision** |
| 3. Record handles | `MR-`, `LAB-`, `RX-`, `APT-` are **not** masked in logs; `MR-PT-…` is masked (hyphen before `PT` allowed). The dead-letter/outbox redactor removes `APT-` handles whole (R7), so the two surfaces differ. | `redaction.ts:148`; `redaction-text.spec.ts` ("APT-123456 confirmed", "MR-100429 and LAB-100429"); `dead-letter-redaction.ts:89` | Verified · **Needs Security-DPO decision** |
| 4. Email | Free text: replaced whole with `[email]`; the TLD must be letters. An address in a URL path is not written (§1.2, since 2027-01-01). **Not** masked: a percent-encoded `%40` address in free text, and IDN domains. Key `email` is censored by `redact`. | `redaction.ts` `maskLoggedText`, `loggablePath`; `redaction-url.spec.ts` | Verified · **Needs Security-DPO decision** |
| 5. Phone, name, DOB | Not pattern-masked anywhere in free text. Names do not leak through Prisma errors (message withheld; validation errors render argument values and are withheld too — proven against Postgres). Key censoring is **exact-match**: `full_name`, `FullName`, `date_of_birth` pass (see Q12). | `redaction.ts:237-243`; `phi-log-prisma-errors.e2e-spec.ts` ("PrismaClientValidationError …"); `redaction-bypass.spec.ts` "Q12: key censoring is exact-match" | Verified · **Needs Security-DPO decision** |
| 6. Internal UUIDs | Logged as-is (e.g. `userId` at `permission-resolver.service.ts:188,197,206`; `fileId`, `conversationId`). They are never masked (uuids are hex and never contain `pt`). | as cited | **Needs Security-DPO decision** (DPO) |
| 7. Audit-loss line | Both writers log `entityId: maskPatientIds(event.entityId)` with `describeError(error)` and the action; `metadata` is not logged. The lost row is not reconstructible from the log alone (R6). | `prisma-audit.writer.ts:86-89`; `transactional-audit.writer.ts:61-64` | Verified · **Needs Security-DPO decision** |
| 8. Depth of the backstop | Confirmed one level into the merge object. Strings deeper, **class instances** (not plain objects) and **child-logger bindings** are not masked; these are pinned as current behaviour. Errors are now described at the same reach (D1, D2). No `src/` call site uses `child()` or nestjs-pino `assign()`, and none logs a handle through these shapes today; pino-http's own `req` binding is covered by the serialiser (D3). | `redaction.ts:254-296`; `redaction-bypass.spec.ts` › "known limits …" (Q8 × 3) | Defect fixed in this PR (D1, D2, D3) · **Needs Security-DPO decision** (depth) |
| 9. Retention and access | Not defined anywhere in this repository's code; masking does not govern the log store. Also relevant: X4 (`idempotency_records`, 24 h, response bodies). | — | **Needs Security-DPO decision** (DPO) |
| 10. Out-of-log surfaces | Verified: job `lastError` (admin jobs API) is `maskLoggedText(describeFailure(error))`, capped at 300; outbox `lastError` is `maskLoggedText(sanitizeDeadLetterError(error))`. Both remove handles whole as `[redacted-id]` (and `APT-` too) before the log mask runs. Two vocabularies remain (R7). | `job-runner.service.ts:333-345`; `domain-event.repository.ts:85`; `job-runner-phi.spec.ts`; `outbox-last-error-masking.e2e-spec.ts` | Verified · **Needs Security-DPO decision** |
| 11. Acceptance test | The suites now cover: access log (`request-log-patient-id-masking.e2e-spec.ts`), 5xx filter line with a real P2002 (`error-log-phi-masking.e2e-spec.ts`), real P2010 / validation / P2025 errors in three logging shapes (`phi-log-prisma-errors.e2e-spec.ts`), and the bypass probes (`redaction-bypass.spec.ts`). They do **not** cover output outside pino (X1, X2, `src/cli/*`), and most e2e suites run without the pino logger installed (§4 "Test caveat"). | as cited | **Needs Security-DPO decision** |

### E.5 Additional questions raised by this review

12. **Key variants.** `redact` matches keys exactly. Should the key list
    also cover snake_case and other-case variants (`full_name`,
    `date_of_birth`, `FullName`), as it already does for one key
    (`passwordHash` / `password_hash`)? Each variant multiplies the
    `redact` path count by seven.
13. **Prisma withholding by shape (X3).** Should an error be treated as a
    Prisma error when only its stack says so (Nest's `error(message,
    stack)` contract)?
14. **Process-level handlers (X1, X2).** Is it required that unhandled
    rejections, uncaught exceptions and boot failures are written through
    the redacting logger rather than Node's or Nest's console output?

    **Engineering answer, 2026-12-12 (#301; not the Security sign-off).**
    Implemented without changing termination semantics:
    `common/logging/process-crash.ts`, installed by the side-effect import
    `common/logging/install-process-crash.ts` directly after
    `reflect-metadata` in `main.ts` and in the four database CLI commands
    (`audit-retention`, `bootstrap-admin`, `reencrypt-envelopes`,
    `retention-dry-run`).
    - One `uncaughtException` listener (idempotent). It writes one fatal
      line, `{ level: 60, origin, err, msg: "Process crashed: …" }`, where
      `err` is `describeError` (class, `errorCode`, masked message —
      withheld for Prisma — and masked stack, frames only for Prisma). It
      then exits **1**, the code Node used. No `unhandledRejection`
      listener is registered, because one would switch off Node's default
      `throw` mode and keep the process up. In that mode Node raises the
      rejection as an uncaught exception (`origin: "unhandledRejection"`),
      and the same listener reports it. Node's wrapper for a non-Error
      reason (`ERR_UNHANDLED_REJECTION`, whose message is
      `util.inspect(reason)`) keeps only its class and code.
    - Sink: the app's pino root (`PinoLogger.root`, registered after
      `listen`), so the `logMethod` hook and serialisers apply as well.
      Before that, or if pino throws, a synchronous `writeSync(2, …)` of
      the same pino-shaped line.
    - Boot (X2): `bootstrap().catch(…)` replaces `void bootstrap()` and
      reports the failure the same way, then exits 1.
      `NestFactory.create` now takes `abortOnError: false` (Nest rethrows
      instead of calling `process.exit(1)` itself) and
      `logger: createBootLogger()`. If the container fails before
      `useLogger(pino)`, Nest's buffered boot lines are written masked, and
      its `ExceptionHandler` line (raw `message` + `stack`) is reduced to a
      pointer to the crash report. A successful boot still flushes every
      buffered line to pino.
    - Tests: `test/process-crash.e2e-spec.ts`, child processes, 8 cases,
      covering exit code 1, one crash line with class, code and frames, the
      handle only masked, and no Prisma message or `meta`. Also
      `src/common/logging/process-crash.spec.ts` (unit).
    - **Still outside the redaction:** Node's own output under a
      non-default `--unhandled-rejections=warn|none` (nothing sets it:
      the image runs `node dist/main.js`, on Node 24, whose default is
      `throw`, as on Node 20 and 22). The CLI commands' own `catch` blocks, which
      print `error.message` raw. Nest's `ExceptionHandler` in the CLIs'
      `createApplicationContext`. `validateEnvironmentOrExit`'s
      `console.error` (variable names and validator messages). BullMQ's
      `console.error(err)` when the main `Queue` has no `error` listener.
      The policy question itself remains for Security.

### E.6 Commands run (this change)

All against a PostgreSQL 16 database (CI uses 19; nothing here is
version-sensitive beyond the Postgres error text quoted in the e2e
precondition) and Redis.

- `npx vitest run src/common src/shared/jobs/job-runner-phi.spec.ts test/request-log-patient-id-masking.e2e-spec.ts test/error-log-phi-masking.e2e-spec.ts test/outbox-last-error-masking.e2e-spec.ts test/phi-log-prisma-errors.e2e-spec.ts`: 19 files, 188 passed, 0 failed.
- `npx vitest run src/shared`: 71 files, 1036 passed, 0 failed.
- `npx vitest run src/modules/auth/services/login-event.service.spec.ts src/modules/doctors/discovery/discovery.location-privacy.spec.ts`: 2 files, 40 passed.
- `npx tsc --noEmit -p tsconfig.json`: clean. `eslint` on the changed files: clean.
- The full backend suite was not run on this branch.

## Engineering note (2026-12-12): the remaining raw output paths (#301, #55)

An engineering record, not a decision. Nothing here answers a question in
§6 or E.5; Q13, Q14 and the Security Lead / DPO sign-off stay open.

### N.1 Closed in this change

| Id | Writer | Change | Test (fails without the change — checked) |
| --- | --- | --- | --- |
| O1 | `bootstrap-admin`, `reencrypt-envelopes`, `retention-dry-run`: final `catch` printed `error.message` raw | `src/cli/cli-failure.ts` `finishCli` / `describeCliFailure`: class, driver code, message masked by `maskLoggedText` (withheld for Prisma); an invalid environment still lists its variables. Exit codes unchanged (1; a handled outcome keeps its own) | `test/cli-failure.e2e-spec.ts` (child processes, 5 cases) |
| O2 | The same commands' `createApplicationContext(…, { logger: ['error','warn'] })`: a DI failure printed Nest's `ExceptionHandler` line (`message` + `stack`) raw | `createCliContext`: the masked boot logger (`createBootLogger`, `log` dropped as before) and `abortOnError: false`, so the failure reaches `finishCli` | `test/cli-failure.e2e-spec.ts` `di-failure` |
| O3 | `BullmqJobQueue`: the producer `Queue` had no `error` listener, so BullMQ printed Redis errors with `console.error(err)` (`util.inspect`, every enumerable property) | The Worker's listener is shared with the Queue | `src/shared/jobs/bullmq-queue-error-listener.spec.ts` |

### N.2 Verified, no change

- **O4 — `main.ts` `validateEnvironmentOrExit`.** Every one of the 97 schema
  variables was given eight invalid shapes carrying a marker; only
  `TRUST_PROXY` quotes its value (the proxy entry it could not parse —
  operator network configuration). No secret, URL or key is echoed. Guard:
  `src/config/env-message-echo.spec.ts`.
- **Correlation id.** `X-Correlation-Id` is already reduced to
  `[A-Za-z0-9._:-]`, at most 128 characters, else a generated uuid
  (`correlation.spec.ts`: newline stripped, length cap, fallback); no
  `X-Request-Id` is read; a `PT-…` handle sent as the id is masked in the
  request serialiser (`redaction-bypass.spec.ts`). Residual: the charset
  admits digits, so a client can put a phone-number-shaped value in its own
  id; phone masking is open question 5 (§6, R1), not changed here.

### N.3 Still outside this change

- `audit-retention`: **closed 2026-12-30 (#301).** It had the same O1/O2
  exposure and was left until PR #325 merged. Its final `catch` is now
  `finishCli`, `openAuditRetention` uses `createCliContext`, and the
  "retention window could not be read" line uses `describeCliFailure`. The
  usage error keeps its wording and is masked. Exit codes are unchanged
  (0, 1, 2, 3, 4). Nest's warnings now go to stderr as masked JSON lines,
  as in the other commands, so stdout carries only the result; a warning
  logged fields-first keeps its text and its fields are withheld
  (`cliBootLogger`). Test: `test/cli-failure.e2e-spec.ts`, the real entry
  point in child processes.
- `openapi-generate` does not use the helper: a build tool that boots no
  application and reads no database or environment. No change.
- `audit-retention.ts` and `retention-dry-run.ts` call `loadEnv()` at module
  top level, so an invalid environment there goes to the crash handler
  (redacted, exit 1) rather than the variable list — safe, less helpful.
