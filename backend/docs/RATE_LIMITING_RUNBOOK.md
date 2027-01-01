# Rate limiting: production operator runbook

**Read this first.** Nothing in this repository proves that any of the settings below is active
in production. The repository contains code, defaults, tests and documents; it does not contain
the production environment, the production proxy topology or the production Redis. Every
statement of the form "production does X" in this runbook is a statement about what the code
does **given** the settings listed here. Whether the real deployment has those settings is
**unverified** until an operator completes section 7 and records the result (tracked in #316;
related #78, #269, #100, #73).

Baseline: `main` at `241914d` (after #314, which replaced the shared `patient_booking` bucket
with four per-route buckets). Behaviour reference: [`RATE_LIMITING.md`](RATE_LIMITING.md).
Setup order: [`PRODUCTION_SETUP.md`](PRODUCTION_SETUP.md) section 4.

Status vocabulary used below: **verified in code and tests** (a file and a test are cited),
**documented only**, **unverified in production**, **decision pending**.

---

## 0. Endpoint matrix (verified from decorators, guards and tests)

Method: the route list comes from the `@RateLimited(...)` decorators and the global/principal
guards, cross-checked against `test/authz-route-matrix.snapshot.txt` (which lists the routes but
has **no** rate-limit column). The decorator-to-route mapping is pinned by a new spec,
`src/shared/rate-limit/rate-limit-route-inventory.spec.ts`: it fails if a `@RateLimited` is added,
removed or moved, and it asserts that the "no limiter" rows below really carry none.

How to read the enforcement columns, for `APP_ENV=production` (`isEnforced`,
`src/shared/rate-limit/rate-limit.guard.ts:87-90`): a bucket is counted when
`RATE_LIMIT_ENABLED` is on, **or** when the bucket is protected (`PROTECTED_BUCKETS`,
`rate-limit.types.ts:80-84`). `RATE_LIMIT_ENABLED` accepts only `true`, `false`, `1`, `0`
(`config/env.schema.ts:33-35`); anything else (`TRUE`, `yes`) fails boot.

Redis-down behaviour, in order (`resilient-rate-limiter.ts:97-120`, `rate-limit.guard.ts:164-210`):
**memory** = counted in this instance's memory (same max and window, or `floor(max/N)` for a
protected bucket in `partition` mode, or 503 in `refuse` mode); **503** = `503
rate_limit_unavailable` with `Retry-After: 5`; **pass** = the request is let through.

### 0.1 Routes that have a limiter

| Route | Bucket | Key | Counted | Flag unset / `false` / `true` (production) | Redis down, memory works | No counter can answer | Default | Test that proves it |
|---|---|---|---|---|---|---|---|---|
| `POST /auth/register`, `/auth/login`, `/auth/otp/verify`, `/auth/otp/recovery`, `/auth/otp/resend`, `/auth/2fa/setup`, `/auth/2fa/enable`, `/auth/forgot-password`, `/auth/reset-password`, `/auth/verify-email`, `/auth/verification/resend`, `/auth/admin-invitations/accept`, `/auth/admin-invitations/activate` (public) | `auth` | client address (`req.ip`), one shared counter for all of them | before auth (global guard, `rate-limit.module.ts:58`) | **not counted** / **not counted** / counted | memory, full max per instance (no partition for this bucket) | pass | 20 / 60 s (`RATE_LIMIT_AUTH_*`) | decorator: `rate-limit-route-inventory.spec.ts` (all 13). HTTP 429 + `Retry-After`, shared allowance, forged `X-Forwarded-For` ignored: `test/rate-limit.e2e-spec.ts` (exercises `login` and `otp/verify` only) |
| `POST /me/patient-link/code` (authenticated patient) | `auth` | client address | before auth | same as above: **not counted** unless the flag is on | memory | pass | 20 / 60 s, shared with the credential routes | decorator: `rate-limit-route-inventory.spec.ts`. No HTTP test of this route's limit. One live code per account is enforced separately (not rate limiting) |
| `POST /patients/:patientId/account-link` (admin, `patients.manageAccounts`) | `auth` **and** `account_link` | address, **and** staff account | `auth` before auth; `account_link` after authn, authz and maintenance guards (`auth.module.ts:136-140`) | `auth`: not counted / not counted / counted. `account_link`: **counted in all three** | `account_link`: memory, `floor(max/N)`; `refuse`: 503 | `account_link`: 503. `auth`: pass | `account_link` 10 / 60 s (`RATE_LIMIT_ACCOUNT_LINK_*`) | unit: `rate-limit.guard.spec.ts` (protected, 503, partition). Decorator: inventory spec. **No HTTP e2e for `account_link`** |
| `POST /me/appointments` | `patient_booking_create` | patient account | after auth | **counted in all three** | memory, `floor(max/N)`; `refuse`: 503 | 503 | 5 / 60 s (`RATE_LIMIT_PATIENT_BOOKING_CREATE_*`) | `test/rate-limit-patient-booking.e2e-spec.ts` (429 + `Retry-After`, per-user isolation, 401 not charged, Redis-down memory fallback) and `rate-limit.guard.spec.ts` |
| `POST /me/appointments/:appointmentId/cancel` | `patient_booking_cancel` | patient account | after auth | counted in all three | as above | 503 | 10 / 60 s (`..._CANCEL_*`) | same e2e and guard spec |
| `POST /me/appointments/:appointmentId/reschedule-requests` | `patient_reschedule_request` | patient account | after auth | counted in all three | as above | 503 | 5 / 60 s (`RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_*`) | same e2e and guard spec |
| `POST /me/reschedule-requests/:requestId/withdraw` | `patient_reschedule_withdraw` | patient account | after auth | counted in all three | as above | 503 | 10 / 60 s (`RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_*`) | same e2e and guard spec |
| `POST /me/ai/conversations` and `DELETE /me/ai/conversations/:conversationId` (patient AI thread create / delete) | `patient_ai_thread` (one shared allowance for both) | patient account | after auth | counted in all three | as above | 503 | 10 / 60 s (`RATE_LIMIT_PATIENT_AI_THREAD_*`; values **pending Security confirmation**) | `test/rate-limit-patient-ai.e2e-spec.ts`, `rate-limit.guard.spec.ts` |
| `GET /patients` and `GET /patients/export` with `q` (every role but doctor) | `patient_directory_search` (one shared allowance for both) | staff account | after auth | counted in all three | as above | 503 | 100 / 3600 s (`RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_*`; values **pending owner/Security confirmation**) | guard spec; `test/rate-limit-patient-directory.e2e-spec.ts` |
| `POST /me/conversations` and `POST /me/conversations/:conversationId/messages` (patient message, #203) | `patient_message` (one shared allowance for both) | patient account | after auth | counted in all three | as above | 503 | 20 / 60 s (`RATE_LIMIT_PATIENT_MESSAGE_*`; values **pending Security confirmation**) | guard spec; `test/patient-conversations.e2e-spec.ts` |
| `POST /me/ai/conversations/:conversationId/messages` (patient AI send) | `patient_ai` | patient account | after auth | counted in all three, **and in staging** | memory, `floor(max/N)`; `refuse`: 503 | 503. An emergency message still gets the fixed answer, stored nowhere | 20 / 60 s (`RATE_LIMIT_PATIENT_AI_*`; values **pending Security confirmation**) | `test/rate-limit-ai-enforced.e2e-spec.ts`, guard spec |
| `POST /ai/conversations/:conversationId/messages` (clinician AI send) | `ai_doctor` | clinician account | after auth | counted in all three, **and in staging** | as above | 503 | 20 / 60 s (`RATE_LIMIT_AI_DOCTOR_*`; values **pending Security confirmation**) | `test/ai-doctor-limits.e2e-spec.ts`, `test/rate-limit-ai-enforced.e2e-spec.ts`, guard spec |
| `POST /ai/conversations` and `DELETE /ai/conversations/:conversationId` (clinician AI thread create / delete) | `ai_doctor_thread` (one shared allowance for both) | clinician account | after auth | counted in all three, **and in staging** | as above | 503 | 20 / 60 s (`RATE_LIMIT_AI_DOCTOR_THREAD_*`; values **pending Security confirmation**) | same |
| `POST /me/2fa/reenroll` (two-factor re-enrollment, step 1) | `two_factor_reenroll` | account, every role | after auth | counted in all three | as above | 503 | 5 / 900 s (fixed in `rate-limit.types.ts`, no variables; values **pending Security confirmation**) | guard spec; `test/rate-limit-two-factor-reenroll.e2e-spec.ts` |

Notes that apply to every row:

- A 401/403 on a per-account bucket is **not** charged (the principal guard runs after authentication
  and authorization). On an address bucket, every request from the address is charged, whatever the
  outcome (it runs before authentication).
- `Idempotency-Key` retries **are** charged again (the limiter runs before the idempotency replay).
- The open-booking cap (5 open future appointments per patient) is a separate, database-side rule
  and does not depend on the limiter.
- A new route with `@RateLimited` and no bucket in `PROTECTED_BUCKETS` is **not** enforced in
  production with the flag unset. Check `PROTECTED_BUCKETS` whenever a bucket is added.

### 0.2 Sensitive routes with NO rate limiter

These carry no `@RateLimited` (asserted by `rate-limit-route-inventory.spec.ts`). "Other
control" lists only what was found and cited; absence of an entry means none was assessed here.

| Route | Why it matters | Other control (cited) |
|---|---|---|
| `POST /auth/refresh` | Session continuation | Bound to a token the client already holds; deliberately not limited, asserted not-429 in `test/rate-limit.e2e-spec.ts` |
| `POST /auth/logout` | Session end | Authenticated |
| `POST /auth/admin-invitations` | Issues an administrator invitation | Needs `roles.manage` |
| `POST /me/password`, `POST /me/password/verify`, `POST /me/2fa/disable`, `POST /me/2fa/setup`, `/me/2fa/enable`, `/me/2fa/reenroll/confirm` | Profile password change, MFA management | A wrong current password spends the account's single guess budget in PostgreSQL (`services/password-guess-budget.spec.ts`, `reauthentication.service.ts`); not an address or request-rate limit |
| `POST /me/data-export` | Personal data export | None found |
| `POST /files`, `PUT /me/profile/photo`, `POST /me/verification-documents`, `POST /patients/:patientId/documents` | Uploads | Size and type policy (`file-policy.ts`); no rate limit |
| `GET /search`, `GET /messages/search`, `GET /patient/discovery/search` | Search | None found |
| `POST /conversations`, `POST /conversations/:conversationId/messages` | Staff messaging | None found |
| `GET /medical-records/export`, `GET /medical-records/:recordId/export`, `GET /prescriptions/export`, `GET /lab-orders/export`, `POST /reports/export`, `POST /audit-events/export` | Bulk exports | Permission-gated; no rate limit |

Whether any of the unlimited routes **should** be limited is a product/Security decision. This
runbook records the fact; it does not recommend adding limiters.

### 0.3 What "unlimited" means operationally

There is no gateway, WAF or ingress limit in this repository (the compose file is a development
stack and `frontend/vercel.json` proxies nothing). Any edge limit that exists in production is
outside the repository and **unverified**.

---

## 1. Required environment variables

All are read once at boot; changing one needs a restart (or redeploy) of every instance.

| Variable | Production value | Safe range / rule | Boot behaviour if wrong | Status |
|---|---|---|---|---|
| `APP_ENV` | `production` | one of `development`, `test`, `staging`, `production` | Invalid value refuses boot, and so does a missing one with `NODE_ENV=production` (#398). **`production` forces the protected buckets on; `staging` forces only the four assistant buckets** (see 7.1) | verified in code |
| `REDIS_URL` | the **one** Redis every API instance shares | valid URL (required for all environments, `env.schema.ts:109`) | missing/invalid refuses boot. Unreachable Redis does **not** refuse boot: it triggers the fallback | verified in code |
| `TRUST_PROXY` | from the topology (section 2); empty only if clients connect to the API directly | empty/`false`/`0` = none; positive integer = hop count; comma list of addresses/CIDRs/`loopback`/`linklocal`/`uniquelocal`; **`true` is refused** | invalid value or `true` refuses boot (`config/trust-proxy.ts:36-61`, `env.schema.ts:454-463`) | verified in code; **production value unverified** |
| `RATE_LIMIT_ENABLED` | `true`, after `TRUST_PROXY` is verified | `true`/`false`/`1`/`0` only | other strings refuse boot. **Unset = `false`**; that refuses boot only in production and staging with `AI_PROVIDER` set (section 8) | verified in code; **production value unverified** |
| `RATE_LIMIT_AUTH_MAX` / `_WINDOW_SECONDS` | keep `20` / `60` unless Security decides otherwise | positive integers | n/a | engineering guardrail, not a product rule |
| `RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX` / `_WINDOW_SECONDS` | `5` / `60` | positive integers | n/a | owner decision 2026-12-10 (#78) |
| `RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX` / `_WINDOW_SECONDS` | `10` / `60` | | | owner decision 2026-12-10 |
| `RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX` / `_WINDOW_SECONDS` | `5` / `60` | | | owner decision 2026-12-10 |
| `RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX` / `_WINDOW_SECONDS` | `10` / `60` | | | owner decision 2026-12-10 |
| `RATE_LIMIT_ACCOUNT_LINK_MAX` / `_WINDOW_SECONDS` | `10` / `60` | | | engineering guardrail; owner to confirm |
| `RATE_LIMIT_PATIENT_AI_THREAD_MAX` / `_WINDOW_SECONDS` | `10` / `60` | | | **pending Security confirmation** |
| `RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX` / `_WINDOW_SECONDS` | `100` / `3600` | | | **pending owner/Security confirmation** |
| `RATE_LIMIT_PATIENT_MESSAGE_MAX` / `_WINDOW_SECONDS` | `20` / `60` | | | **pending Security confirmation** |
| `RATE_LIMIT_AI_DOCTOR_MAX` / `_WINDOW_SECONDS` | `20` / `60` | | | engineering guardrail |
| `RATE_LIMIT_MAX_INSTANCES` | an upper bound on the processes that can serve one user within one window (pods **plus** rolling-deploy surge **plus** restarts), **or** leave unset and use `RATE_LIMIT_PROTECTED_FALLBACK=refuse` | integer 1..64, **and not greater than any protected `*_MAX`** (`crossRules`, `env.schema.ts:974-992`). With the defaults the smallest protected maximum is 5, so **the ceiling is 5** unless the relevant `*_MAX` is raised | invalid value refuses boot. Unset in production with `partition` logs a warning (section 4) | **value is an owner/Security decision (#100)**; instance count is DevOps' to state |
| `RATE_LIMIT_PROTECTED_FALLBACK` | `partition` or `refuse` | `partition` (default) or `refuse`; empty = unset | other values refuse boot | **owner/Security decision pending (section 3)** |
| `METRICS_TOKEN` | a secret of 32+ characters | unset = `/api/v1/metrics` answers 404 | n/a | needed for section 5 |

Retired, accepted but ignored: `RATE_LIMIT_PATIENT_BOOKING_MAX`,
`RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS`. If your deployment set them before #314, move any
value you chose to the per-route variables; nothing is inferred from the old values. Boot logs
`event=rate_limit_retired_variable` (section 4).

**Do not infer enforcement from the absence of an error.** The boot contract is deliberately
permissive: with `RATE_LIMIT_ENABLED`, `TRUST_PROXY` and `RATE_LIMIT_MAX_INSTANCES` all unset,
production boots normally. `productionRules` (`env.schema.ts:696` onward) contains no rate-limit or
proxy rule. The only signals are log warnings (section 4).

---

## 2. `TRUST_PROXY`: requirements and how to choose the value

The per-address bucket (`auth`) keys on `req.ip`. Express derives `req.ip` from
`X-Forwarded-For` only for hops `TRUST_PROXY` names (`common/http/trust-proxy.ts`, applied in
`main.ts:54`); otherwise it is the TCP peer. The same `req.ip` feeds audit rows and `login_events`.

| Situation | Effect |
|---|---|
| `TRUST_PROXY` unset **behind a load balancer**, flag on | Every client appears as the balancer: **one shared 20-per-minute allowance for all sign-ins**. Boot warns (`TRUST_PROXY is unset`). Self-inflicted outage of sign-in |
| `TRUST_PROXY` unset behind a load balancer, flag off | No throttling effect, but audit rows and login history record the balancer's address, and **no boot warning says so** (the proxy warning is emitted only when the flag is on, `rate-limit-boot.ts:79-86`) |
| Set too wide (more hops than really exist) or the API reachable around the proxy | A client can choose its own address with a header, bypassing the per-address buckets and forging audit addresses |
| `true` | Refused at boot |

Determine the value from the topology. Record the answers (no secrets) in the production checklist (#149):

1. What is in front of the API, in order (CDN, WAF, load balancer, ingress, sidecar)? How many of
   them append to `X-Forwarded-For`?
2. Do the edge proxies **overwrite or append** `X-Forwarded-For`, or pass a client's value through?
   Only overwrite/append is acceptable.
3. Are the proxies' source addresses stable and known?
4. Is the API port reachable by anything other than the proxies (security group, network policy,
   direct service exposure)?

| Answers | Value |
|---|---|
| No proxy; clients connect to the API | empty |
| Proxy addresses or ranges are stable and known | the address/CIDR list covering **every** trusted hop (preferred) |
| Ranges unstable (managed load balancer), the API is reachable **only** through the proxies, and the number of appending proxies is fixed | the hop count (for example `1`) |
| The API is reachable around the proxy, or the number of hops varies per request | do **not** use a hop count; use the list form, or fix the network first |

Verify before turning the flag on (sections 7.2 and 7.3): the audit/login address shows the real
client, and two clients behind the same proxy are counted separately. If the second client is
refused at once, `TRUST_PROXY` is wrong (too narrow).

---

## 3. Redis dependency and outage behaviour

Production counts in Redis (`RedisRateLimiter`: a fixed window per key, `INCR` + `EXPIRE NX`,
command timeout 250 ms, no offline queue, no retries). In production the Redis connection is
opened even when the flag is off, because the protected buckets are always counted. Keys use the
prefix `medora:ratelimit:` and expire after one window; there is nothing to clean up.

Order on a Redis failure, per request (`resilient-rate-limiter.ts`):

1. Redis answers: shared count, all instances agree.
2. Redis cannot answer: this instance's memory counts the same key. Protected buckets use their own
   memory pool, so address-keyed traffic cannot fill it.
3. Memory cannot count (50 000-key cap full of live counters, or an exception): `unavailable`.
   Protected bucket: **503**. `auth`: **let through**.

Counters are **not** copied back to Redis on recovery; a restart or a new instance starts with an
empty memory counter. A state change is logged once per pool (section 4) and reported on the
`medora_rate_limit_backend` gauge.

### 3.1 DECISION PENDING (owner / Security): what a protected bucket does while only memory can count

Owner decision already recorded (#78, 2026-12-10): the policy for Redis failure on the patient
write routes is **fail-closed**. What is **not** decided is which mode implements it in
production. The repository does not pick one. Both are implemented and tested; the default is
`partition`.

| | A. `partition` (default; set `RATE_LIMIT_MAX_INSTANCES=N`) | B. `refuse` (`RATE_LIMIT_PROTECTED_FALLBACK=refuse`) |
|---|---|---|
| While Redis is down and memory works | Each instance admits `floor(max / N)` per window from memory; requests over that get 429 | Every protected-bucket request is answered **503 `rate_limit_unavailable`**, `Retry-After: 5` |
| Booking, cancel, reschedule, withdraw, account link, both assistants' sends and thread create/delete | **Stay available**, within the reduced per-instance budget | **Unavailable for the whole outage** |
| Is it fail-closed? | Only when **no** counter can answer. With memory working it admits requests that Redis never verified | Yes, fully |
| Bound on abuse during the outage | At most `max` per window **if** N is a true upper bound of distinct serving processes. Exceeded if more processes serve the user (rolling deploy surge, restarts, scale-out): tested limitation in `multi-instance.spec.ts` ("KNOWN LIMITATION"). Fixed-window edges allow roughly 2x `max` over a sliding window | Zero admitted without Redis |
| Needs a value | `RATE_LIMIT_MAX_INSTANCES` (1..64, at most the smallest protected `*_MAX`, so 5 with defaults). Unset in production = N of 1 = **each instance admits the full max** (boot warns) | None |
| Availability dependency | Booking survives a Redis outage | **Redis availability becomes booking availability.** A Redis flap is a patient-visible outage of those routes |
| Unaffected in both modes | Sign-in (`auth` is address-keyed and fails open on a total outage), reads, every route without a protected bucket, the database-side open-booking cap, per-account lockout and guess budgets (PostgreSQL) | same |
| Client behaviour | Clients read `Retry-After` from 429 and 503 (patient app, web) | same |

The metric `medora_rate_limit_fallback_total{bucket}` increments in both modes while Redis is
down. In `refuse` mode the 503s are **not** in `medora_rate_limit_refused_total` (documented in its
HELP text); use the fallback counter.

**What the owner/Security need to state:** which mode (A or B); for A, the value of N and who owns
keeping it correct when replicas or the deploy strategy change; and the accepted risk.

---

## 4. Startup verification: log events to look for

Logger context `RateLimit` (and `RedisRateLimiter` for the connection). Emitted in
`onModuleInit` of `RateLimitKernelModule` (`rate-limit.module.ts:68-95`) and
`rateLimitBootNotices` (`rate-limit-boot.ts`). No message carries a secret, an address or a value
beyond the limit numbers (`rate-limit-boot.spec.ts`, last case).

| Level | Text contains | Meaning | Expected in a correct production deployment |
|---|---|---|---|
| warn | `event=rate_limit_general_disabled` | `RATE_LIMIT_ENABLED` is off in production: `auth` is **not limited** (`rate-limit-boot.ts:58`) | **Absent.** Present = deployment defect (#316) |
| log | `Credential routes limited to 20 requests per 60 s per client address.` | The flag is on | Present |
| warn | `TRUST_PROXY is unset: the limit keys on the TCP peer.` | Flag on, no trusted proxy (`rate-limit-boot.ts:83`) | Absent unless the API is directly exposed on purpose. (Also printed for `TRUST_PROXY=0`/`false`) |
| warn | `event=rate_limit_retired_variable` | `RATE_LIMIT_PATIENT_BOOKING_MAX` and/or `_WINDOW_SECONDS` still set (`rate-limit-boot.ts:43`) | Absent. Remove the variables and set the per-route ones |
| log | `Protected-bucket fallback while Redis is down: RATE_LIMIT_MAX_INSTANCES=<N>, mode=partition, per-instance budget ...` | Partition mode and the resulting per-instance budgets (`rate-limit.module.ts:86`) | Present if mode A. Check N and every budget (each at least 1) |
| log | `RATE_LIMIT_PROTECTED_FALLBACK=refuse: ...` | Refuse mode (`rate-limit.module.ts:82`) | Present if mode B |
| warn | `RATE_LIMIT_MAX_INSTANCES is not set: the Redis-outage fallback limits ... are per instance` | Production, `partition`, N unset: each instance admits the full max (`rate-limit.module.ts:91`) | Absent (mode A with N set, or mode B) |

Runtime events (not boot): `Redis rate-limit counter unavailable: counting in memory` (warn),
`Rate-limit counter recovered: counting in Redis again.` (log), `No rate-limit counter can enforce:
protected routes answer 503 rate_limit_unavailable.` (error), and from the Redis client
`Rate-limit counter unreachable; counting in memory per instance until it returns (...)` (warn,
once per outage, `redis-rate-limiter.ts:87`). Structured field: `rateLimit: 'backend-changed'` with
`from`, `to`, `bucket` (bucket name only).

**Not signalled anywhere:** that `TRUST_PROXY` is correct. Only the checks in sections 2 and 7
can show that.

---

## 5. Metrics and alert checks

`GET /api/v1/metrics` (Prometheus text format; `Authorization: Bearer <METRICS_TOKEN>`; 404 when
`METRICS_TOKEN` is unset, 401 for a wrong token). **Per instance**: every number is that process's
own, so scrape every instance and aggregate in the monitoring system. Series with labels appear
only after the first observation.

| Metric (exact name) | Labels | Meaning | Steady state | Suggested alert (to be created; none exists in the repo) |
|---|---|---|---|---|
| `medora_rate_limit_backend` | `state` = `redis` / `memory` / `unavailable`; value 1 on the current state | Worst state across the protected and address pools | `state="redis"` is 1 | `state="memory"` for more than a few minutes (Redis outage, fallback in force); `state="unavailable"` immediately |
| `medora_rate_limit_fallback_total` | `bucket` | Requests counted in memory because Redis could not | no series, or flat | any increase |
| `medora_rate_limit_unavailable_total` | `bucket` | Requests no store could count (protected: 503; `auth`: let through) | no series, or flat | any increase |
| `medora_rate_limit_refused_total` | `bucket`, `source` = `redis` / `memory` | 429s over the limit. Refuse-mode 503s are not counted here | a low trickle | a sudden step on one bucket (abuse or a client bug), or on `auth` right after enabling the flag (wrong `TRUST_PROXY`) |
| `medora_rate_limit_max_instances` | none | The configured `RATE_LIMIT_MAX_INSTANCES` | equals the configured value on **every** pod | any pod that differs (a mixed rollout breaks the bound) |

Bucket label values (exact, after #314): `auth`, `patient_ai`, `ai_doctor`, `ai_doctor_thread`,
`patient_booking_create`, `patient_booking_cancel`, `patient_reschedule_request`,
`patient_reschedule_withdraw`, `account_link`, `patient_ai_thread`, `patient_directory_search`, `patient_message`, `two_factor_reenroll`. The retired label
`bucket="patient_booking"` no longer exists: **any dashboard or alert that filters on it must be
updated** (repo audit result: none exists in this repository; the check of external monitoring
configuration is unverified). The monitoring backend itself is not configured in the repository
(`docs/EXTERNAL_INTEGRATIONS.md`).

---

## 6. Rollback procedure

There are no feature flags that switch the protected buckets off in production, and no runtime
switch: all settings are environment variables read at boot.

| Symptom | Action | Notes |
|---|---|---|
| Sign-in answers 429 for everyone shortly after enabling the flag (wrong `TRUST_PROXY`, balancer address shared) | Set `RATE_LIMIT_ENABLED=false` and restart every instance; **or** correct `TRUST_PROXY` per section 2 and restart. Block abusive sources at the edge in the meantime (`INCIDENT_RESPONSE.md` section 3.5) | Returning to `false` restores the state before the change: credential routes **unlimited**; the protected buckets remain on. Record that this is the unprotected state |
| Protected routes answer 503 `rate_limit_unavailable` | Check Redis first (`medora_rate_limit_backend`, `/ready`). If it is the deliberate `refuse` mode, restore Redis, or switch to `RATE_LIMIT_PROTECTED_FALLBACK=partition` with `RATE_LIMIT_MAX_INSTANCES` set (owner approval: this lowers the guarantee) and restart | A change of mode needs the owner/Security decision recorded (section 3.1) |
| Boot refused after changing `RATE_LIMIT_MAX_INSTANCES` | The value exceeded a protected `*_MAX` (the error names it). Lower the value, or raise the named `*_MAX` | Boot fails before the instance serves traffic |
| A limit is too tight for real users | Raise the specific `*_MAX` (owner/Security approval for the booking values; they are recorded owner decisions), restart | Redis windows already open keep their TTL; nothing to flush |
| Need to return to the pre-#314 revision | Redeploy the previous image. The retired variables govern one shared `patient_booking` bucket again there | Metric labels change back; update alerts that were changed |
| Redis must be replaced | Point `REDIS_URL` at the new Redis and restart. Counters restart empty: one extra window of allowance, no data loss (counters are not data) | The fallback covers the gap |

Never "fix" a limit problem by setting `TRUST_PROXY=true` (refused at boot) or by widening the
trusted hops beyond the real topology.

---

## 7. Post-deployment verification checklist (synthetic accounts only)

Use accounts created for this purpose, throw-away credentials for unauthenticated checks, and a
dedicated test client address. Do not use real patient or staff accounts. Run the address-bucket
checks from a host that is not shared with real users: they spend that address's allowance for one
window. Record each result (pass/fail, date, revision, who) in the production checklist (#149)
and post a summary on #78, #269 and #316.

### 7.1 Environment

- [ ] `APP_ENV=production` on every instance (the protected buckets are forced on **only** in
      production; a `staging` environment with the flag unset counts only the four assistant buckets, so a Redis drill in staging needs `RATE_LIMIT_ENABLED=true`).
- [ ] Values of section 1 recorded (no secrets), including the topology answers of section 2.
- [ ] `METRICS_TOKEN` set; the scraper can read `/api/v1/metrics` from every instance.

### 7.2 Startup log of the deployed revision (section 4)

- [ ] No `event=rate_limit_general_disabled`.
- [ ] No `TRUST_PROXY is unset` unless direct exposure is intended and documented.
- [ ] No `event=rate_limit_retired_variable`.
- [ ] No `RATE_LIMIT_MAX_INSTANCES is not set` (or `refuse` mode confirmed).
- [ ] The partition or refuse line shows the intended mode and N.

### 7.3 Proxy and address handling

- [ ] A login attempt with throw-away credentials from the test client creates a `login_events`
      row whose address is the real client address, not the proxy's.
- [ ] Two test clients behind the same proxy are counted separately: after the first has spent its
      allowance (documented limit plus one request to one credential route with throw-away
      credentials), the second client's request to the same route is still answered normally.
- [ ] The refused response is `429`, code `rate_limited`, with a `Retry-After` header in seconds.

### 7.4 Per-account buckets

- [ ] With one synthetic patient account, send the documented limit plus one request to one
      booking route (use a route that fails validation or does nothing harmful on a synthetic
      record): the last answer is `429` with `Retry-After`.
- [ ] A second synthetic patient from the same address is not throttled.
- [ ] A request with no or an invalid token is `401` and does not reduce the first account's
      remaining allowance.
- [ ] Repeat for one `patient_ai_thread` route (create).

### 7.5 Metrics

- [ ] `medora_rate_limit_backend{state="redis"}` is 1 on every instance.
- [ ] `medora_rate_limit_fallback_total` and `medora_rate_limit_unavailable_total` have no series
      or are flat.
- [ ] `medora_rate_limit_max_instances` equals the configured value on every instance.
- [ ] The synthetic 429s appear in `medora_rate_limit_refused_total` with the exact bucket label.
- [ ] Alerts on the backend gauge and the two counters exist and were seen to fire in a drill.

### 7.6 Redis outage drill (staging, flag on)

- [ ] Make Redis unreachable for a short window. Backend gauge turns `memory`; fallback counter
      rises; a protected route keeps a finite limit (mode A) or answers 503
      `rate_limit_unavailable` with `Retry-After` (mode B); sign-in still works.
- [ ] Restore Redis. Gauge returns to `redis`; the recovery log line appears.

### 7.7 Not provable from the application

- [ ] Edge/WAF limits, if any, are documented by DevOps (none are in this repository).
- [ ] The API port is not reachable around the proxy (network evidence).

---

## 8. AI send routes (#269, #249, #73)

> **Current state, 2026-12-31.** The owner's decision: "The rate limiter is required in production".
> For the assistants it no longer depends on configuration. `patient_ai`, `patient_ai_thread`,
> `ai_doctor` and `ai_doctor_thread` are counted per account in production and staging whatever
> `RATE_LIMIT_ENABLED` says, and answer 503 when no counter can answer (option B below). Production and
> staging also refuse to start when `AI_PROVIDER` is set and `RATE_LIMIT_ENABLED` is not `true`, with
> or without `AI_API_KEY` (option A). With no provider named nothing is refused, so a deployment whose
> `TRUST_PROXY` is not verified yet (#316) still starts. In production a patient message that describes
> an emergency still gets the fixed emergency answer past the limit.
>
> **Consequence for operations:** if Redis is down, the assistants work from the per-instance share
> (`partition`) or answer 503 (`refuse`), like booking (section 3.1).
>
> The options and the recommendation below are the record of what was compared and describe the state
> before this change.

Before the change `patient_ai` (per client address) and `ai_doctor` (per account) were not protected
buckets: they were counted only while `RATE_LIMIT_ENABLED` was on, and let a send through when no
counter could answer. Once a model provider is enabled (#73) each send is a billable call.

| Option | Effect | Cost / risk |
|---|---|---|
| **A. Require `RATE_LIMIT_ENABLED=true` in production** (DevOps release gate; the boot warning exists) | No code change. AI sends are limited when the flag is on. Also turns on the per-address `auth` limit | Depends on a verified `TRUST_PROXY`. `patient_ai` stays per address: behind a shared NAT or a mis-set proxy all patients share 20 per minute. Still fails open if no counter can answer. Not enforced if someone unsets the flag |
| **B. Make the AI send buckets protected** (code change): `ai_doctor` protected; `patient_ai` made per-account **and** protected | Enforced in production regardless of the flag; 503 when no counter can answer | Changes two intentionally fail-open contracts and the specs asserting them (`rate-limit.guard.spec.ts`, `memory-rate-limiter.spec.ts`). Protecting an address-keyed `patient_ai` before it is per-account would throttle everyone behind an unverified proxy. Redis availability then gates AI sends |

**Recommendation (not a decision):** adopt A now as a hard release gate for enabling any provider
(it needs no code and rests on work #316 already requires), verify it on the real deployment
(section 7), and treat B as a follow-up: first make `patient_ai` per-account, then decide whether
the AI sends should be protected. Whether sends should fail closed on a Redis outage is the owner
and Security's call, because it ties AI availability to Redis.

Still open under #269 (values, not mechanism): the per-patient conversation cap (hard 409 at N live threads,
auto-archive, or none), of which nothing is implemented, and confirmation of the values of the four
assistant buckets, owner Product/Security.

---

## 9. What is verified, and what is not

| Claim | Status |
|---|---|
| Per-route buckets, keys, defaults, protected set, fallback order, 429/503 bodies | Verified in code and tests (this document's cited files) |
| Route-to-bucket mapping and the "no limiter" list | Verified, pinned by `rate-limit-route-inventory.spec.ts` |
| Over HTTP: auth 429, booking 429, patient AI thread 429, `ai_doctor` 429, isolation, 401 not charged | Verified by the e2e specs named above (PostgreSQL + Redis) |
| `account_link` limit over HTTP: 429, `Retry-After`, isolation between staff accounts | Verified by `test/rate-limit-account-link.e2e-spec.ts` (PostgreSQL + Redis) |
| Both assistants' limits over HTTP with the flag off, as production and staging: 429, 503, emergency answer | Verified by `test/rate-limit-ai-enforced.e2e-spec.ts` |
| Production flag, `TRUST_PROXY`, `RATE_LIMIT_MAX_INSTANCES`, fallback mode, Redis topology | **Unverified**: not in the repository |
| Behaviour of the real production proxy's `X-Forwarded-For` | **Unverified** |
| Alerts and dashboards for the five metrics | **Do not exist in the repository**; external state unverified |
| Fallback mode, the values of the four assistant buckets, conversation cap | **Decisions pending** |
