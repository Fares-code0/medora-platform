# Rate limiting and the trusted proxy

> **Operators:** the production runbook is [`RATE_LIMITING_RUNBOOK.md`](RATE_LIMITING_RUNBOOK.md)
> (endpoint matrix, required variables, `TRUST_PROXY` choice, Redis outage options, startup log
> events, metrics, rollback, post-deployment checklist). Nothing in this repository proves the
> production settings are active.

**Status: implemented and tested in the API; production IP-based behaviour is PENDING
deployment-proxy verification.** The per-client (address) limit ships **disabled**
(`RATE_LIMIT_ENABLED=false`) and the API trusts **no** forwarded header (`TRUST_PROXY` empty)
until someone who knows the production network sets both. **In production the per-user
*protected* buckets (below) are enforced whatever the flag says**, so "disabled" applies to the
address-keyed credential routes only. The assistants' buckets are enforced that way in staging too. A production boot with the flag
off logs a `warn` (`event=rate_limit_general_disabled`). RM M37.2 ("rate-limit bypass"), M31.1 ("unified rate-limit
counters").

## What exists

| Control | Keyed on | Store | Always on? |
|---|---|---|---|
| Login lockout (`SECURITY_LOGIN_ATTEMPT_LIMIT`, `SECURITY_LOCKOUT_MINUTES`) | the account | PostgreSQL | Yes |
| OTP attempt cap and resend cooldown | the challenge / the account | PostgreSQL | Yes |
| Reset-password and verification mail cooldowns (sent nothing, still 202) | the address | PostgreSQL | Yes |
| **Per-client limit** (this document) | `req.ip` | Redis | **No — `RATE_LIMIT_ENABLED`** |
| **Per-user protected buckets**: `patient_booking_create`, `patient_booking_cancel`, `patient_reschedule_request`, `patient_reschedule_withdraw`, `account_link`, `patient_directory_search`, `patient_message` | the signed-in account | Redis, per-instance memory behind it | **In production, yes** (flag ignored); elsewhere `RATE_LIMIT_ENABLED` |
| **The assistants' buckets** (`AI_BUCKETS`, also per-user and protected): `patient_ai`, `patient_ai_thread`, `ai_doctor`, `ai_doctor_thread` | the signed-in account | Redis, per-instance memory behind it | **In production and staging, yes** (flag ignored); elsewhere `RATE_LIMIT_ENABLED` |
| **Per-user protected bucket** `two_factor_reenroll`, with a fixed limit | the signed-in account | Redis, per-instance memory behind it | **In production, yes** (flag ignored); elsewhere `RATE_LIMIT_ENABLED` |

The per-account controls stop one account being guessed. The per-client limit is what stops
one client trying **many** accounts (credential stuffing), spamming registration, or cycling
OTP codes across challenges. It covers, as one shared allowance per client address:

`POST /auth/register`, `/auth/login`, `/auth/otp/verify`, `/auth/otp/recovery`, `/auth/otp/resend`, `/auth/2fa/setup`, `/auth/2fa/enable`,
`/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`,
`/auth/verification/resend`, `/auth/admin-invitations/accept`, `/auth/admin-invitations/activate`,
and (authenticated, but still counted per address, before authentication) `POST /me/patient-link/code`.

Not covered by the address limit, deliberately: `/auth/refresh` (bound to a token the client already
holds, and called routinely by the web client). Authenticated routes are limited only where a
per-user bucket is declared (the next sections); every other authenticated route, including the
password, export, upload, search and messaging routes and every two-factor route but
`POST /me/2fa/reenroll`, has **no rate limiter**. The
full list, with the test that pins it, is in the runbook's endpoint matrix
(`src/shared/rate-limit/rate-limit-route-inventory.spec.ts`).

Past the limit the API answers **429 `rate_limited`** with `Retry-After` (seconds until the
window resets), in the API §0.3 envelope. A fixed window per client: the first request starts
it and further traffic cannot extend it (`INCR` + `EXPIRE … NX`).

If Redis is unreachable the limiter counts in this instance's memory instead (same max and
window, so the limit stays finite). Only when **no** store can count does an address-keyed bucket
(`auth`) **let the request through**, so a counter failure cannot become a sign-in
outage; the per-account controls above do not depend on Redis. A *protected* bucket never does
that: it answers 503 (next section).

## What production gets when `RATE_LIMIT_ENABLED` is missing (#78)

The schema default is `false` and nothing refuses boot without it, so a deployment that never
set it runs with:

| Route group | Bucket | Enforced with the flag unset in `APP_ENV=production`? | No counter can answer |
|---|---|---|---|
| Credential routes (login, OTP, register, recovery, ...) | `auth` (per address) | **No** | n/a (not counted) |
| Patient assistant send | `patient_ai` (per account) | **Yes**, in staging too | 503 `rate_limit_unavailable`; an emergency message still gets the fixed answer |
| Clinician assistant send | `ai_doctor` (per account) | **Yes**, in staging too | 503 `rate_limit_unavailable` |
| Clinician assistant thread create / delete | `ai_doctor_thread` (per account) | **Yes**, in staging too | 503 `rate_limit_unavailable` |
| Patient book / cancel / reschedule-request / withdraw | `patient_booking_create`, `patient_booking_cancel`, `patient_reschedule_request`, `patient_reschedule_withdraw` (one counter per route, per account) | **Yes** | 503 `rate_limit_unavailable` |
| Desk account-link | `auth` + `account_link` | `account_link` **yes**; `auth` no | 503 `rate_limit_unavailable` |
| Patient assistant thread create / delete | `patient_ai_thread` (per account) | **Yes**, in staging too | 503 `rate_limit_unavailable` |
| Patient directory search (every role but doctor) | `patient_directory_search` (per account) | **Yes** | 503 `rate_limit_unavailable` |
| Patient message to the care team | `patient_message` (per account) | **Yes** | 503 `rate_limit_unavailable` |
| Two-factor re-enrollment, step 1 | `two_factor_reenroll` (per account) | **Yes** | 503 `rate_limit_unavailable` |

Missing configuration therefore leaves the credential routes unprotected, with only a boot warning. Nothing in this repository (compose is a development stack, `frontend/vercel.json`
proxies nothing) puts a gateway limit in front of them. **The deployment must set
`RATE_LIMIT_ENABLED=true`** after the `TRUST_PROXY` checklist below; the boot `warn` exists so
the omission is visible in the logs. One case is refused outright: with an AI provider named
(`AI_PROVIDER` set, with or without `AI_API_KEY`, because some providers sign in without a key),
production and staging do not start without `RATE_LIMIT_ENABLED=true` (owner decision on #269). The
assistants' own limits do not wait for that: see the end of this document.

## The per-user buckets (#78, #98, #100, #153, #269)

Counted by `PrincipalRateLimitGuard`, which runs **after** authentication and authorization, so
a request refused with 401/403 spends nothing. Keyed on the signed-in user id, so a shared
egress address does not throttle unrelated users and one account cannot spread across addresses.

| Bucket | Routes | Default | Variables |
|---|---|---|---|
| `patient_booking_create` | `POST /me/appointments` (book) | 5 / 60 s | `RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX`, `..._WINDOW_SECONDS` |
| `patient_booking_cancel` | `POST /me/appointments/:id/cancel` | 10 / 60 s | `RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX`, `..._WINDOW_SECONDS` |
| `patient_reschedule_request` | `POST /me/appointments/:id/reschedule-requests` | 5 / 60 s | `RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX`, `..._WINDOW_SECONDS` |
| `patient_reschedule_withdraw` | `POST /me/reschedule-requests/:id/withdraw` | 10 / 60 s | `RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX`, `..._WINDOW_SECONDS` |
| `account_link` | `POST /patients/:id/account-link` (also in `auth`) | 10 / 60 s | `RATE_LIMIT_ACCOUNT_LINK_MAX`, `..._WINDOW_SECONDS` |
| `patient_ai_thread` | `POST /me/ai/conversations`, `DELETE /me/ai/conversations/:id` (one shared allowance; sends are not charged here) | 10 / 60 s | `RATE_LIMIT_PATIENT_AI_THREAD_MAX`, `..._WINDOW_SECONDS` |
| `patient_ai` | `POST /me/ai/conversations/:id/messages` | 20 / 60 s | `RATE_LIMIT_PATIENT_AI_MAX`, `..._WINDOW_SECONDS` |
| `ai_doctor` | `POST /ai/conversations/:id/messages` | 20 / 60 s | `RATE_LIMIT_AI_DOCTOR_MAX`, `..._WINDOW_SECONDS` |
| `ai_doctor_thread` | `POST /ai/conversations`, `DELETE /ai/conversations/:id` (one shared allowance) | 20 / 60 s | `RATE_LIMIT_AI_DOCTOR_THREAD_MAX`, `..._WINDOW_SECONDS` |
| `patient_directory_search` | `GET /patients` and `GET /patients/export` with `q`, for every role but doctor (one shared allowance; a request without `q` is not charged) | 100 / 3600 s | `RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX`, `..._WINDOW_SECONDS` |
| `patient_message` | `POST /me/conversations`, `POST /me/conversations/:id/messages` (one shared allowance, #203) | 20 / 60 s | `RATE_LIMIT_PATIENT_MESSAGE_MAX`, `..._WINDOW_SECONDS` |
| `two_factor_reenroll` | `POST /me/2fa/reenroll` (every request, accepted or not; `/reenroll/confirm` is not charged) | 5 / 900 s | none: `TWO_FACTOR_REENROLL_LIMIT` in `rate-limit.types.ts` |

The four booking defaults are the owner's 2026-12-10 per-route values on #78. Each route has its
own counter per account, so five bookings in a minute do not block a cancellation. They are
separate from the cap on open bookings per patient, which is unchanged. The `patient_ai_thread`,
`patient_directory_search` and `patient_message` values are **pending Security/owner confirmation**.

`two_factor_reenroll` sits beside the account's guess budget, not in place of it. A wrong password
or code on that route spends from the budget sign-in uses, which the route clears only when both
are accepted; the bucket bounds the route itself, independently of that budget. Its numbers are the sign-in
lockout's defaults, **pending Security confirmation**, and are fixed in code: they have no
environment variables, so the boot check on `RATE_LIMIT_MAX_INSTANCES` does not cover them. With
more than 5 instances each still admits one request per window while Redis is down.

**Retired shared variables.** `RATE_LIMIT_PATIENT_BOOKING_MAX` and `RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS`
once set one counter shared by all four routes. They are still accepted, so an existing deployment
boots, but they no longer govern any route: the per-route defaults above apply. If either is set,
boot logs a warning (`event=rate_limit_retired_variable`) naming the variables that replace them.
An operator who had tightened the old pair must set the per-route variables to keep a limit below
the new defaults; nothing is inferred from the old values.

**Redis failure, in order** (`ResilientRateLimiter`, `rate-limit.guard.ts`):

1. Redis answers: the count is shared by every instance.
2. Redis cannot: this instance's memory counts the same key with the same window. Protected
   buckets use their own memory pool, so an anonymous flood on address-keyed routes cannot fill
   it. Per-instance counters mean N instances admit up to N x the limit, unless
   `RATE_LIMIT_MAX_INSTANCES` is set: each instance then admits `floor(max / N)` per window.
   `RATE_LIMIT_PROTECTED_FALLBACK=refuse` instead answers 503 for every request counted from
   memory (fail closed). Not required in production; if `RATE_LIMIT_MAX_INSTANCES` is unset in
   production a boot `warn` says the bound is per instance.
3. Memory cannot count either (key cap full, or it threw): a protected bucket answers
   **503 `rate_limit_unavailable`** with `Retry-After: 5`; never unlimited.

Past the limit: **429 `rate_limited`** with `Retry-After`. Both bodies use the API section 0.3
envelope (`code`, `message`); the wait is only in the header. The web and patient clients read
`Retry-After`, which CORS exposes. A request retried with the same `Idempotency-Key` is charged
again (the limiter runs before the idempotency replay).

Monitoring (`GET /api/v1/metrics`): `medora_rate_limit_fallback_total{bucket}`,
`medora_rate_limit_unavailable_total{bucket}`, `medora_rate_limit_refused_total{bucket,source}`,
`medora_rate_limit_backend{state}`, `medora_rate_limit_max_instances`. A state change of a pool is
logged once, with the bucket name only.

## The doctor assistant: `ai_doctor` and the concurrency guard (M-8)

`POST /ai/conversations/:conversationId/messages` (the clinician assistant's streamed send,
API §11.3) carries `@RateLimited('ai_doctor')`. Every send can reach a paid model provider once
one is approved, so two bounds apply:

| Control | Keyed on | Store | On when |
|---|---|---|---|
| `ai_doctor` bucket: `RATE_LIMIT_AI_DOCTOR_MAX` sends per `RATE_LIMIT_AI_DOCTOR_WINDOW_SECONDS` | the **signed-in account** (`PRINCIPAL_KEYED_BUCKETS`; doctors of one hospital share an egress address) | Redis, per-instance memory fallback | Always in production and staging; elsewhere `RATE_LIMIT_ENABLED=true` |
| Concurrent streams per account: `AI_DOCTOR_MAX_CONCURRENT_GENERATIONS` | the signed-in account | this instance's memory (`AiGenerationSlots`) | Always |

Both refuse with **429 `rate_limited` + `Retry-After`** before anything is written (no question
stored, no provider call), as an ordinary HTTP status rather than an SSE error frame. The
bucket is counted after authentication and authorization, so a 401/403 spends nothing.

`ai_doctor` is a protected bucket since 2026-12-31 (#269): a Redis outage leaves the per-instance
memory share, and when nothing can count the send is 503 `rate_limit_unavailable`, never unlimited.
The concurrency guard is per instance — with N instances one account can hold up to N x the limit
at once; the bucket is the cross-instance bound. Neither needs a schema change.

## The patient assistant: `patient_ai`

The patient send is counted per patient **account**, not per address: patients of one mobile
network share addresses, and one account must not pass the limit from many. It has its own numbers
(`RATE_LIMIT_PATIENT_AI_*`), so it no longer follows `RATE_LIMIT_AUTH_*`. The per-turn in-flight
guard (one placeholder row per turn) is unchanged.

**An emergency is answered past the limit.** The limiter runs before the handler, so a plain
refusal would also refuse a message that describes an emergency. This route therefore hands the
refusal to the service (`@DeferRateLimitRefusal`): any other message is refused before anything is
read, and a message the red-flag check matches gets the fixed emergency answer, with nothing stored
(`done.messageId` is `null`) and no model call. The inventory spec pins that only this route does so.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `TRUST_PROXY` | *(empty)* — trust nothing | Which hops' `X-Forwarded-For` to believe. See below. `true` is **refused at boot** |
| `RATE_LIMIT_ENABLED` | `false` | Turns the per-client limit on |
| `RATE_LIMIT_AUTH_MAX` | `20` | Requests per window per client address, across the routes above |
| `RATE_LIMIT_AUTH_WINDOW_SECONDS` | `60` | Window length |
| `RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX` / `_WINDOW_SECONDS` | `5` / `60` | `patient_booking_create`, per patient account |
| `RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX` / `_WINDOW_SECONDS` | `10` / `60` | `patient_booking_cancel`, per patient account |
| `RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX` / `_WINDOW_SECONDS` | `5` / `60` | `patient_reschedule_request`, per patient account |
| `RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX` / `_WINDOW_SECONDS` | `10` / `60` | `patient_reschedule_withdraw`, per patient account |
| `RATE_LIMIT_PATIENT_BOOKING_MAX` / `_WINDOW_SECONDS` | *(unset)* | **Retired**: accepted, ignored, boot warning if set |
| `RATE_LIMIT_ACCOUNT_LINK_MAX` / `_WINDOW_SECONDS` | `10` / `60` | `account_link`, per staff account |
| `RATE_LIMIT_PATIENT_AI_THREAD_MAX` / `_WINDOW_SECONDS` | `10` / `60` | `patient_ai_thread`, per patient account (pending Security/owner confirmation) |
| `RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX` / `_WINDOW_SECONDS` | `100` / `3600` | `patient_directory_search`, per staff account (pending owner/Security confirmation) |
| `RATE_LIMIT_PATIENT_MESSAGE_MAX` / `_WINDOW_SECONDS` | `20` / `60` | `patient_message`, per patient account (pending Security confirmation) |
| `RATE_LIMIT_MAX_INSTANCES` | *(unset = 1)* | 1..64. Per-instance share `floor(max / N)` of every protected bucket while Redis is down; must be `<=` each protected `*_MAX` or boot fails (so at most 5 with the default maxima) |
| `RATE_LIMIT_PROTECTED_FALLBACK` | `partition` | `refuse` = fail closed: protected buckets answer 503 while only memory can count |
| `RATE_LIMIT_PATIENT_AI_MAX` / `_WINDOW_SECONDS` | `20` / `60` | `patient_ai`, sends per patient account (pending Security/owner confirmation) |
| `RATE_LIMIT_AI_DOCTOR_MAX` / `_WINDOW_SECONDS` | `20` / `60` | `ai_doctor`, sends per clinician account (pending Security/owner confirmation) |
| `RATE_LIMIT_AI_DOCTOR_THREAD_MAX` / `_WINDOW_SECONDS` | `20` / `60` | `ai_doctor_thread`, per clinician account (pending Security/owner confirmation) |
| `AI_DOCTOR_MAX_CONCURRENT_GENERATIONS` | `2` | Doctor assistant streams one account may hold open at once, per instance |

Only `APP_ENV=production` forces the protected buckets on. `APP_ENV=staging` runs the production
configuration rules but not this one: with the flag unset a staging deployment counts nothing and
opens no Redis connection, so a rate-limit or Redis-outage drill in staging needs
`RATE_LIMIT_ENABLED=true`.

The numbers are **guardrails, not product rules** — no document states them, the same footing
as the upload limits in `file-policy.ts`. Twenty a minute is well above what one person signing
in, verifying and recovering needs (a handful of requests) and far below a stuffing run.

## `TRUST_PROXY` — what the deployment must establish

`req.ip` feeds the audit rows' `ip_address`, `login_events`, and this limit. Express derives
it from `X-Forwarded-For` **only for hops `TRUST_PROXY` names**; otherwise it is the TCP peer.
The header is written by whoever sends the request, so trusting it from an untrusted hop lets
a client choose its own address — a forged audit trail, and a limit bypassed by rotating one
header.

| Value | Use when | Effect |
|---|---|---|
| empty / `false` | Clients connect to the API directly | `req.ip` = the client. Forwarded headers ignored |
| `1` (a hop count) | Exactly one proxy, which **always overwrites or appends** to `X-Forwarded-For`, and the API is **not reachable except through it** | The right-most entry is the client |
| `10.0.0.0/8`, `loopback`, … (a list) | The proxies' addresses are known | Each trusted hop is peeled off; the first untrusted one is the client. Safest when it can be stated |

**Before enabling the limit in production, verify — on the real deployment — and record:**

1. What sits in front of the API (load balancer, ingress, CDN), how many hops, and their
   source addresses or ranges.
2. That the edge proxy **overwrites or appends** `X-Forwarded-For` rather than passing a
   client's value through untouched.
3. That the API's port is **not reachable around the proxy** (security group, network
   policy). If it is, a hop count is spoofable — use the address list form.
4. Then set `TRUST_PROXY`, deploy, and confirm from outside: a request's audit row shows the
   real client address, and two clients behind the same proxy are counted separately.
5. Only then set `RATE_LIMIT_ENABLED=true`. At boot the API logs the limit, and **warns** if
   it is on while `TRUST_PROXY` is unset (correct only with no proxy in front). That proxy
   warning is emitted **only while the flag is on**: with the flag off and `TRUST_PROXY` unset
   behind a load balancer nothing warns, and audit rows record the balancer's address. In
   production the API also **warns** if the flag is off (`event=rate_limit_general_disabled`).
   Production boot never refuses for a missing flag, proxy setting or instance bound.
6. Set `RATE_LIMIT_MAX_INSTANCES` to an upper bound on the processes that can serve one user in
   one window (pods plus rolling-deploy surge), or `RATE_LIMIT_PROTECTED_FALLBACK=refuse`;
   the production values are an owner decision (#100).

With the limit on and `TRUST_PROXY` unset behind a load balancer, every client is the load
balancer: one shared allowance of twenty requests a minute for the whole clinic. That is the
failure the disabled default prevents.

## Verification

| What | How | Result |
|---|---|---|
| `TRUST_PROXY` parsing, `true` refused | `src/config/trust-proxy.spec.ts` | Passing |
| Guard: no bucket / disabled / under / over / counter down | `src/shared/rate-limit/rate-limit.guard.spec.ts` (fake counter) | Passing |
| Counter: shared across instances, window not extended, expiry, unreachable Redis answers at once | `src/shared/rate-limit/redis-rate-limiter.spec.ts` — **needs Redis** (`REDIS_URL`; CI runs `redis:7-alpine`) | Passing |
| Over HTTP: 429 + `Retry-After`; one allowance across routes; **forged `X-Forwarded-For` ignored by default**; `/health` and `/auth/refresh` not limited; with a trusted proxy, clients counted separately and a forged left-hand entry changes nothing | `test/rate-limit.e2e-spec.ts` — needs PostgreSQL and Redis | Passing |
| The four assistant buckets: per user, own max/window, 429 past it, 503 when no store counts, counted in production and staging with the flag off, not in development or test | `src/shared/rate-limit/rate-limit.guard.spec.ts` (fake counter) | Passing |
| `ai_doctor` over HTTP: 429 + `Retry-After` before generating, another doctor from the same address unaffected, 401 not charged; a second concurrent stream 429 with nothing written, slot freed on disconnect | `test/ai-doctor-limits.e2e-spec.ts` — needs PostgreSQL and Redis; fake AI gateway | Passing |
| Which routes carry which bucket, and that the listed sensitive routes carry none | `src/shared/rate-limit/rate-limit-route-inventory.spec.ts` (decorator metadata, no database) | Passing |
| Boot notices: production with the flag off warns, other environments only log, TRUST_PROXY warning kept, no secret in the text | `src/shared/rate-limit/rate-limit-boot.spec.ts`, `src/config/env.spec.ts` | Passing |
| `two_factor_reenroll`: per user, own window, protected (production, 503) | `src/shared/rate-limit/rate-limit.guard.spec.ts` | Passing |
| `two_factor_reenroll` over HTTP: 429 + `Retry-After`, per-user isolation | `test/rate-limit-two-factor-reenroll.e2e-spec.ts` — needs PostgreSQL and Redis | Passing |
| `patient_ai_thread`: per user, own window, protected (production, 503), not charged to `patient_ai` | `src/shared/rate-limit/rate-limit.guard.spec.ts` | Passing |
| `patient_ai_thread` over HTTP: create and delete 429 + `Retry-After`, per-user isolation, 401 not charged, send bucket not spent | `test/rate-limit-patient-ai.e2e-spec.ts` — needs PostgreSQL and Redis | Passing |
| `account_link` over HTTP: 429 + `Retry-After` past the limit, still 429 from another address, another staff account at the same address unaffected | `test/rate-limit-account-link.e2e-spec.ts` — needs PostgreSQL and Redis | Passing |
| The limiter's 429 documented in `docs/openapi.json` on every `@RateLimited` route, and its 503 where a bucket is protected | `test/openapi-contract.e2e-spec.ts` | Passing |
| Both assistants over HTTP with `RATE_LIMIT_ENABLED` off, as production and as staging: send 429 + `Retry-After` before the model, 503 with no counter, thread create/delete, per-account patient sends, the emergency answer past the limit | `test/rate-limit-ai-enforced.e2e-spec.ts` — needs PostgreSQL; scripted counter outage, fake AI gateway | Passing |
| **The production proxy's real `X-Forwarded-For` behaviour** | Only on the deployment, per the checklist above | **NOT VERIFIED — pending** |

## AI send buckets (#269, #249)

> **Current state, 2026-12-31.** The owner's decision is "The rate limiter is required in production"
> ([record](../../docs/DECISIONS.md#owner-decision-record--approval-of-2026-12-30)). It is met for the
> assistants by building **both** options below: the start-up check (A), and per-account protected
> buckets (B), which are counted in production and staging whatever the flag, the provider or its
> sign-in method. The table is kept as it was decided on and describes the state before.

Once a model provider is configured (#73), every send is a billable call, and `patient_ai` and
`ai_doctor` are enforced only while `RATE_LIMIT_ENABLED=true`. Two ways to close it:

| Option | Effect | Cost |
|---|---|---|
| A. Require `RATE_LIMIT_ENABLED=true` in production (DevOps checklist, boot `warn` already added) | No code change; also turns on the per-address `auth` limit | Depends on a verified `TRUST_PROXY` |
| B. Make `ai_doctor` protected, and make `patient_ai` per-account and protected | Enforced with the flag unset; 503 when no counter can answer | Changes two existing, intentionally fail-open contracts and their specs (`rate-limit.guard.spec.ts` "is not protected", `memory-rate-limiter.spec.ts`); `patient_ai` is address-keyed today, and forcing an address-keyed bucket behind an unverified proxy would throttle everyone together |

Open: the numbers (Security/owner), the per-patient conversation cap, daily and cost ceilings and who
may switch the assistants off (ADR-064 D16). The Redis-outage fallback mode (`partition` or
`refuse`, runbook section 3.1) is still open.
