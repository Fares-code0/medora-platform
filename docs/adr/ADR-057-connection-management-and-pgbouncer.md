# ADR-057 — Connection management and PgBouncer (transaction pooling)

Status: **Accepted for configurable design and testing. Production values PENDING (owner).**
Date: 2026-12-05. Decision: owner decision 6. Number allocated by the lead (not yet in `docs/DECISIONS.md`).
Inputs: `audit-reports/2026-11-29-database-completion/CONNECTION_SETTINGS_PROPOSAL.md`.

## Decision

1. Connection behaviour is **configurable by environment, with defaults equal to today's behaviour**. No production
   number is chosen here.
2. A busy database (pool wait timeout, lock wait that gave up, Prisma P2028) is a **retryable 503** everywhere,
   not only on booking.
3. PgBouncer in **transaction** pooling mode is a supported deployment shape **if and only if** the settings in
   "PgBouncer" below are used. The application needed no code change to run behind it; one required PgBouncer setting
   was found by test (startup parameters).
4. Migrations, the re-encryption CLI and any session-level work **bypass** the pooler.

## What existed (verified in this tree)

OPS-03 already made the pool configurable: `DATABASE_POOL_MAX` (10), `DATABASE_CONNECTION_TIMEOUT_MS` (5000, so
acquisition is already bounded; the proposal's "waits indefinitely" is out of date), `DATABASE_IDLE_TIMEOUT_MS`
(30000), `DATABASE_STATEMENT_TIMEOUT_MS` (0 = off), `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS` (60000)
(`src/config/env.schema.ts`, `pgPoolConfig` in `prisma.service.ts`). Transaction-local `lock_timeout` /
`statement_timeout` (docs/DATABASE_ARCHITECTURE.md decision) are untouched. Pool exhaustion was mapped to 503 only on
booking/availability (`isTransactionUnavailable`, `isPoolExhausted`); elsewhere it fell to the generic 500.

## What this ADR adds

| Item | Variable / code | Default (= today) |
|---|---|---|
| Max connection age | `DATABASE_POOL_MAX_LIFETIME_SECONDS` (0-86400) | 0 (never recycle) |
| TCP keepalive | `DATABASE_KEEPALIVE`, `DATABASE_KEEPALIVE_INITIAL_DELAY_MS` | false, 10000 |
| `application_name` | `DATABASE_APPLICATION_NAME` | `medora-api` (label only; no behavioural effect) |
| Global busy to 503 | `DatabaseBusyInterceptor` (`shared/database`, `APP_INTERCEPTOR` in `DatabaseModule`) | on; `Retry-After: 2` |
| Pool metrics | `/api/v1/metrics`: `medora_db_pool_{max,connections,idle_connections,active_connections,waiting_requests}` | on (needs `METRICS_TOKEN`) |

* The interceptor lives in `shared/database` because `common/` may not import the shared kernel (lint boundary).
  It maps `isDatabaseBusy(e)` = pool acquire timeout, `isLockNotGranted` (55P03/40P01/P2034) or P2028, only when
  no handler already threw an `HttpException` **and only while this request has committed no write**.
  Commit tracking (`commit-tracking.ts`, an outermost adapter proxy + per-request `AsyncLocalStorage` started by the
  interceptor) records a write that succeeded outside a transaction or committed inside one. After a committed write
  (e.g. a password reset that commits, then an audit write starved of a connection) the error is left unchanged (500),
  so a client is never told to retry something that already happened. Taking and giving back an `Idempotency-Key` is
  the request's own bookkeeping and does not count (`withoutCountingWrites`, used by `IdempotencyStore`); what the
  handler commits, the key's own marker included, does. Giving the key back is tried twice; if it still fails, the
  error is left unchanged (500) as well, because a retry with a key that is still taken is refused. Limits: a `SELECT` that calls a writing function
  is not detected (none exists; a new one must call `noteCommittedWrite()`); writes by an interceptor outside this one
  are not seen. Before any commit all three conditions mean the work was rolled back or never started, so a retry is safe. Any other database error stays a 500. 
* `PrismaService` now builds the `pg.Pool` itself (passed to the adapter with `disposeExternalPool`) so
  `totalCount/idleCount/waitingCount` can be read (`poolStats()`).
* `application_name` per process kind: API `medora-api`; CLIs `medora-audit-retention`, `medora-bootstrap-admin`,
  `medora-reencrypt` (the re-encryption lock session keeps its own `medora-reencrypt-lock[:run:mode]`) and, since #410,
  `medora-encrypt-insurance`; seeds
  `medora-seed`; ownership backfill `medora-backfill`.
* Not added (no authority): any change to the existing defaults, any role-level `statement_timeout` /
  `lock_timeout`, booking `lock_timeout` 5 s to 2 s.

## Every pool and connection (inventory)

| Process | Connection | Notes |
|---|---|---|
| API (`main.ts`) | one Prisma `pg.Pool` of `DATABASE_POOL_MAX` | HTTP **and** in-process jobs share it |
| Jobs (`JOBS_DRIVER` inline or bullmq) | the API pool; BullMQ state is in Redis, not PostgreSQL | there is **no separate worker process**, so API and workers trivially use the same limits |
| Job schedule lease, patient-open-appointment cap | `pg_advisory_xact_lock` (transaction scoped) | pooler-safe |
| Re-encryption CLI | Nest context (its own Prisma pool) **plus** one dedicated `pg.Client` holding a **session** advisory lock | lock client must be direct; code detects and refuses a transaction pooler (`ReencryptionPoolerDetectedError`) |
| audit-retention, bootstrap-admin CLIs | own Prisma pool (bootstrap boots `AppModule`) | may use the pooler |
| Seeds, `ownership-dry-run` | one pool / one `Client` | direct |
| `prisma migrate deploy|status` | Prisma Migrate session | **direct only** (session advisory lock) |

No `LISTEN/NOTIFY`, temp table, cursor, `PREPARE`, or session `SET` exists in `src` (grep). Statements are unnamed.

## Connection budget formula (no production numbers)

```
max_connections >= ( (N + S) * P          # API instances incl. rolling-deploy surge S, pool P each (jobs share it)
                   + (P + 1 + 3)          # re-encryption CLI when it runs: its pool + lock client + up to 3 probes
                   + C                    # other CLIs / seeds running concurrently
                   + M                    # migrations (about 2)
                   + B                    # backup (1 + pg_dump -j)
                   + A                    # monitoring and admin sessions
                   + R ) * H              # superuser_reserved_connections (R, default 3), then headroom H (e.g. 1.2)
```

Behind PgBouncer the left term for the API becomes `default_pool_size` (per user/database pair) plus
`reserve_pool_size`, **not** `(N+S)*P`; the application pools then only consume PgBouncer's `max_client_conn`.
Size `max_client_conn >= (N+S)*P + CLI clients`. Choose N, S, P, `max_connections`, `default_pool_size` per
deployment; none is decided here (see Blocked). Local measurement: pool 20 gave no gain over 10 under a hot-doctor
lock (WS-E), so the failure is lock serialisation, not pool size.

### Working out the budget (#57, 2026-12-28)

No value below is chosen here. Fill in the inputs, then derive the outputs in this order.

| Input | Source |
|---|---|
| `max_connections` | the provider and plan: `SHOW max_connections`. It can change with the plan |
| R | `superuser_reserved_connections` **plus** `reserved_connections` (PostgreSQL 16+), plus any the provider keeps for itself |
| N, S | instances, and the extra ones alive during a rolling deploy. One process per instance (no cluster mode, no separate worker) |
| C | CLIs that may run at the same time. **Each has its own pool**, up to its own `DATABASE_POOL_MAX`, not one connection |
| M, B, A | migrations, backup (`1 + pg_dump -j`), monitoring and administration |
| H | headroom, an owner decision |

1. **Left for the application:** `L = floor(max_connections / H) - R - M - B - A - (owner and maintenance CLIs)`.
2. **Pool per process:** `P = floor((L - runtime-role CLIs) / (N + S))`. If that is below what one process needs,
   change the topology, the plan or add a pooler; do not round up.
3. **Runtime role:** `ALTER ROLE <runtime> CONNECTION LIMIT <L>`. This is the only one of the three that the
   database enforces: a wrong N or P then costs the application connections, never migrations or administration.
4. **Check:** `(N + S) * P + runtime-role CLIs <= L`.

With a transaction pooler, step 3 bounds `default_pool_size + reserve_pool_size` instead (above).

What the code does about it, without choosing a number:

* The staging boot logs `DATABASE_POOL_MAX` next to the most connections the server allows this role. It warns when one
  pool alone exceeds that, and when the role has no `CONNECTION LIMIT`. Warnings, because a pooler makes the first legitimate.
* `preflight.sql` prints the role's limit and `max_connections`, and warns when there is no limit.
* A connection the server refuses (`53300`: role, database or server limit) is the same retryable 503 as an
  exhausted pool, in a handler and in the two guards that read the database first. Before 2026-12-28 it was a 500 (`test/database-connection-limit.e2e-spec.ts`,
  `test/guard-policy-read.e2e-spec.ts`).
* With the hospital-scope shadow on, `HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT` must be below `DATABASE_POOL_MAX`, or the
  application does not start. Command-line tools read the same settings: turn the shadow off for one that runs
  with a smaller pool.

`DATABASE_POOL_MAX` still defaults to 10 when unset, in production too. That is the former behaviour, not an approved value.

## PgBouncer: tested settings (PgBouncer 1.26.1, PostgreSQL 19, runtime role NOSUPERUSER NOBYPASSRLS)

```ini
[pgbouncer]
pool_mode = transaction
# REQUIRED: the pool sends these two as startup parameters (pgPoolConfig). Without tracking, PgBouncer closes
# the connection: "unsupported startup parameter: statement_timeout" (measured). Tracking applies the client's
# value to whichever server connection it is given, so behaviour matches a direct connection.
track_extra_parameters = IntervalStyle, statement_timeout, idle_in_transaction_session_timeout
# Not used by the app (unnamed statements) but harmless and needed by any client using named statements:
max_prepared_statements = 100
# DO NOT set ignore_startup_parameters for the two timeouts: it would silently drop the bound.
# DO NOT use pool_mode = statement. DO NOT use server_reset_query for correctness: transaction mode does not run it.
```

Measured through PgBouncer (`test/pgbouncer-context.e2e-spec.ts`, pool of 2 server connections, application
pool 10, runtime role, signing enforced):

* `-c TimeZone=UTC` startup `options`: accepted, session TimeZone UTC (server default Europe/Bucharest);
  `application_name` accepted; `statement_timeout` / `idle_in_transaction_session_timeout` accepted only with
  `track_extra_parameters`.
* Boot checks (runtime role facts, signed-context probe) pass through the pooler.
* 80 interleaved hospital-A / hospital-B interactive transactions shared at most 2 backends, at least one backend
  served both hospitals, and every transaction saw exactly its own hospital's rows and its own `app.scope` /
  `app.hospital_id`; 40 standalone context queries likewise; a context-less query afterwards sees 0 rows and no
  `app.scope`.
* A hand-set unsigned context through the pooler sees 0 rows (signature verified inside the same transaction); the
  signed statement sees the hospital's rows; the application's own guard still refuses `set_config('app.*')`.
* Named prepared statements work with `max_prepared_statements > 0`.
* Negative control: a **session**-level `set_config(..., false)` leaks to a later client on a shared backend,
  which is why application code must stay transaction-local (already enforced by `tenant-scope-callsites.spec`).
* `prisma migrate status/deploy` through the pooler reported "up to date" / "no pending migrations", but applying
  migrations through it was **not** tested and is not supported: use the direct connection.

Operational rules: the runtime role's own role-level settings still apply through PgBouncer. Do not point
`DATABASE_URL` of the re-encryption CLI, migrations, seeds or backups at the pooler. If a deployment cannot
set `track_extra_parameters`, set `DATABASE_STATEMENT_TIMEOUT_MS=0` and `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS=0`
(pg then sends neither) and configure the timeouts as role-level settings instead (owner decision, see proposal 7).

## Blocked: owner input needed

1. Production `DATABASE_POOL_MAX`, instance count N, rolling-deploy surge S, `max_connections`, and whether
   PgBouncer is used at all (a managed proxy is **unverified**: confirm it supports `track_extra_parameters`-like
   startup parameter handling and transaction-local settings).
2. Role-level `statement_timeout` / `lock_timeout` / `idle_in_transaction_session_timeout` on the runtime role
   (proposal options A/B).
3. Booking `lock_timeout` 5 s to 2 s (Appointments owner).
4. Whether `DATABASE_POOL_MAX_LIFETIME_SECONDS` / `DATABASE_KEEPALIVE` should be enabled in production.
5. Whether a dedicated worker process is wanted (none exists; jobs share the API pool).

## Verification

`test/pgbouncer-context.e2e-spec.ts` is opt-in: `PGBOUNCER_URL=postgresql://<runtime-role>:<pw>@host:6433/<db>`
(runtime role through PgBouncer), `DATABASE_URL` = direct owner URL, optional `PGBOUNCER_POOL_SIZE` (default 2, must be
below the application pool of 10 for the sharing proof). Skipped otherwise.

## Supported connection modes (follow-up, 2026-12-06)

| Mode | Supported | For |
|---|---|---|
| **Direct** to PostgreSQL (default) | yes | API, jobs, all CLIs, migrations, seeds, backups |
| **PgBouncer, `pool_mode = transaction`** | yes, tested (settings above) | API and `audit-retention` / `bootstrap-admin` CLIs only |
| PgBouncer, `pool_mode = session` | works (a session pooler is functionally a direct connection) but **not tested here**; it gives no multiplexing benefit for the API pool and is the mode for tools that need session state | re-encryption CLI lock client, `prisma migrate`, `pg_dump`, seeds, if a pooler must be in the path |
| PgBouncer, `pool_mode = statement` | **no** (transactions are impossible) | - |

Limitations behind a transaction pooler:

* **Tenant context is transaction-scoped.** The signed context is applied with `set_config(..., true)` (= `SET LOCAL`)
  inside the same transaction as the query, and verified by the database in that transaction. Nothing is session-level, so
  a backend shared by two requests carries no context between them. A session-level `set_config(..., false)`
  is refused by the adapter and leaks through a pooler (negative control in the spec).
* **No session state**: no session `SET`, temp tables, cursors `WITH HOLD`, `LISTEN/NOTIFY` (none in `src`), `DISCARD`/`server_reset_query`
  reliance. `TimeZone`, `statement_timeout`, `idle_in_transaction_session_timeout` and `application_name` are startup
  parameters, so PgBouncer must track them (`track_extra_parameters`).
* **Prepared statements**: the application uses unnamed statements; named ones need `max_prepared_statements > 0`
  (PgBouncer 1.21+).
* **Advisory locks**: only transaction-scoped (`pg_advisory_xact_lock`: job schedule lease, open-appointment cap) are safe. The
  re-encryption lock is a **session** advisory lock on a dedicated direct `pg.Client`; the CLI detects a transaction pooler and refuses
  (`ReencryptionPoolerDetectedError`). `prisma migrate` takes a session advisory lock: direct only.

Environment variables (all in `src/config/env.schema.ts`, defaults equal the former behaviour; none is a production value):
`DATABASE_URL`, `DATABASE_POOL_MAX` (10), `DATABASE_CONNECTION_TIMEOUT_MS` (5000), `DATABASE_IDLE_TIMEOUT_MS` (30000),
`DATABASE_STATEMENT_TIMEOUT_MS` (0), `DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS` (60000), `DATABASE_POOL_MAX_LIFETIME_SECONDS` (0),
`DATABASE_KEEPALIVE` (false), `DATABASE_KEEPALIVE_INITIAL_DELAY_MS` (10000), `DATABASE_APPLICATION_NAME` (`medora-api`),
`DATABASE_TENANT_CONTEXT` and `DATABASE_CONTEXT_KEY` (required in staging/production). Test-only: `PGBOUNCER_URL`,
`PGBOUNCER_POOL_SIZE`.

Fail-closed behaviour (verified by reading `tenant-context.adapter.ts`, `tenant-context.ts` and the spec): the adapter sets the
signed context inside each transaction; with no context it passes through and the database policies see no `app.scope`, so **every
tenant-scoped row is invisible and a write changes no row**. A context whose settings do not match its signature, an unsigned context, or an
expired one (signature carries an expiry) is treated the same by the database. Application SQL that tries to write `app.*` is refused.
A restricted runtime role is required at boot (refuse in staging/production).

## Code review: hard-coded pool values

None. Every pool bound reaches `new Pool` through `pgPoolConfig(config.env)` from the environment schema; the only literals are the
schema defaults above (= pre-existing behaviour) and `SESSION_OPTIONS` (`-c TimeZone=UTC`, a correctness setting, not a size).
`backend/.env.example` lists them as commented defaults. Reported, not changed: `backend/docker-compose.yml` is development-only.

## Security implications

* The pooler is outside the trust boundary only as a transport: RLS decisions use the signed, per-transaction context, so a mix-up of
  backends cannot widen access. A pooler or a managed proxy that rewrites startup parameters or resets sessions is **unverified**
  and must be tested with this spec before use.
* Ignoring the two timeout startup parameters (`ignore_startup_parameters`) would silently remove the bound: forbidden above.
* 503 `Retry-After` is only returned when no write has committed in the request, so a client is never told to retry done work.
* Pool metrics need `METRICS_TOKEN`.

## Implementation status

Merged (PR #190): configurable pool, `DatabaseBusyInterceptor`, pool metrics, documentation, opt-in PgBouncer spec. Follow-up (this
change): documented modes and limitations; two additional fail-closed cases in `test/pgbouncer-context.e2e-spec.ts` (a signed context
altered to name another hospital sees nothing; a context-less write changes no row). The spec skips unless `PGBOUNCER_URL` is set; it was
**not run against a PgBouncer** in this follow-up (none started), so the two new cases are verified only to compile and lint.

## Rationale

Configuration by environment with unchanged defaults keeps production behaviour identical until the owner chooses numbers; transaction
pooling is the only mode that multiplexes, and it is safe only because tenant context was already transaction-local.

## Scope

Backend connection handling only. No change to production configuration, compose files used by production or CI.

## Outstanding owner decisions

The "Blocked" list above (production pool/instance numbers, role-level timeouts, booking `lock_timeout`, max lifetime/keepalive,
dedicated worker, whether a pooler is used at all, whether a session-mode pooler is wanted for tooling).

## Production rollout pending

No production pooler or pool value has been chosen or deployed. Rollout needs: the owner's numbers, the spec run against the exact
PgBouncer version and settings (or managed proxy) on staging, then the budget formula checked against `max_connections`.

