# Database connection settings — proposal (owner review)

Date: 2026-11-30. Branch: `claude/db-security-perf-completion` (uncommitted work).

**Everything in this document marked PROPOSED is NOT APPLIED.** No code, environment variable, role,
server or Compose setting was changed. The only change is this file (and `D12_LEGACY_IMPORT_PLAN.md`).

What it is based on:

- reading the code paths cited as `file:line` below;
- library behaviour checked in `backend/node_modules` (`@prisma/adapter-pg` 7.10.1, `pg` 8.23.0,
  `pg-pool` 3.14.0);
- one `node` probe of `new pg.Pool(...)` defaults;
- `pg_settings` read from the disposable PostgreSQL 18 cluster (not production);
- WS-E's measurements (`impl-wse.md`, P-6).

Anything not checked is marked **unverified**.

---

## 1. How the application connects today (facts)

| # | Fact | Evidence |
|---|---|---|
| F1 | One `PrismaClient` per process, created by `PrismaService`, which is a global provider. Its transport is a `pg.Pool` built by the Prisma 7 driver adapter. | `backend/src/shared/database/prisma.service.ts:44,62,68`; `database.module.ts:13–14`; `node_modules/@prisma/adapter-pg/dist/index.js:812` (`new pg.Pool(this.config)`) |
| F2 | The pool config is only `{ connectionString, options: '-c TimeZone=UTC' }`. It sets no `max`, `connectionTimeoutMillis`, `idleTimeoutMillis`, `keepAlive`, `application_name` or `maxLifetimeSeconds`. | `prisma.service.ts:22,62` |
| F3 | Resulting pool defaults (`pg-pool` 3.14): `max = 10` (`pg-pool/index.js:89`), `idleTimeoutMillis = 10000` when unset (`:98–99`), `maxLifetimeSeconds = 0` (`:93`), `connectionTimeoutMillis` unset, so pool acquisition **waits indefinitely** (`:206`). Confirmed by a node probe: `{max:10, idle:10000, maxLifetime:0}`, no connect timeout. (WS-E's "default 10" agrees. `pg/lib/defaults.js:46` lists `idleTimeoutMillis: 30000`, but pg-pool's own 10 s default is the one applied.) | node probe, files cited |
| F4 | Statements are sent **unnamed**: no server-side prepared statements, because `statementNameGenerator` is not configured. | `adapter-pg/dist/index.js:682` |
| F5 | Every application session starts with `TimeZone=UTC` (startup option). The runtime role template also pins it. | `prisma.service.ts:22,56–62`; `backend/prisma/roles/provision-runtime-role.sql:111` |
| F6 | **Tenant context is transaction-local.** Each transaction opens with `set_config('app.*', …, true)` (signed, D-01). A standalone query with a context is wrapped in its own BEGIN/COMMIT. Application SQL that tries to set `app.*` is refused. | `backend/src/shared/database/tenant-context.ts:208–210`; `tenant-context.adapter.ts:53–59,105–128,142–156,77–79` |
| F7 | Prisma interactive-transaction defaults are `maxWait 2000 ms` (wait for a pooled connection) and `timeout 5000 ms`. About 79 `$transaction(` call sites exist in `src` (excluding specs and generated code); only these override the defaults: | `src/generated/prisma/internal/prismaNamespace.ts:14046–14048` |
| | – scheduling and booking: `maxWait 5000 / timeout 15000` | `appointments/repositories/appointment.repository.ts:82`; `patient-booking.repository.ts:453,780` |
| | – refresh-token rotation: `2000 / 5000` | `auth/services/session.service.ts:52–53,455` |
| | – hospital-scope shadow: `maxWait = timeout = 250 ms` and `2×` | `shared/authz/prisma-hospital-patient-scope.repository.ts:51,54`; `config/env.schema.ts:454` |
| F8 | **`lock_timeout` is transaction-local, in three places:** | |
| | – doctor schedule lock, 5000 ms | `appointment.repository.ts:73,254`; `patient-booking.repository.ts:394,715` |
| | – refresh, 4000 ms | `session.service.ts:54,338` |
| | – the re-encryption lock session, `10s` (session-level, on its own dedicated connection) | `shared/crypto/reencryption.lock.ts:61,288–295` |
| F9 | **`statement_timeout` is transaction-local in one place only:** the shadow comparison (250 ms default). The re-encryption lock session sets `25s` at session level on its own connection. | `prisma-hospital-patient-scope.repository.ts:51`; `reencryption.lock.ts:60,292` |
| F10 | No `statement_timeout`, `lock_timeout` or `idle_in_transaction_session_timeout` is set at server, database or role level by anything in the repository. The disposable cluster shows all three at 0. The Compose `postgres` service passes no `-c` settings, so it uses image defaults (`max_connections` 100). | `backend/docs/DATABASE_ARCHITECTURE.md:200–203`; `backend/docker-compose.yml:17–45`; WS-E P-6 |
| F11 | **Prisma's transaction `timeout` does not cancel a statement blocked on a lock.** A refresh behind a held lock did not return within 20 s. Only a PostgreSQL-side timeout cancels a stuck statement. | `session.service.ts:41–47` (comment, observed by the authors) |
| F12 | Pool exhaustion on the booking path is mapped. P2028 (transaction start timeout) and 55P03/40P01 (lock not granted) become a **retryable 503** for patient booking and doctor-side booking. **Elsewhere, P2028 is not mapped** and falls through to the generic error filter, which answers 500. | `appointments/services/patient-booking.service.ts:61–78,243`; `slot-conflict.checker.ts:90,147`; `shared/database/prisma-errors.ts:137–143`; `common/http/all-exceptions.filter.ts:151–163` (exact 500 path **unverified** for P2028) |
| F13 | The only session-level state in the app is the re-encryption CLI's **session advisory lock**, held on a dedicated `pg.Client` (not the Prisma pool), with keepalive, connect timeout 10 s and query timeout 30 s. Its `application_name` is `medora-reencrypt-lock` (later `medora-reencrypt:<runId>:<mode>`). It **detects and refuses transaction-mode poolers**. | `reencryption.lock.ts:10–47,57–65,254–264,323` |
| F14 | The only other advisory lock is `pg_advisory_xact_lock` (transaction-scoped) in the platform-admin invariant trigger. | `prisma/migrations/20261125092000_platform_admin_invariant/migration.sql:57` |
| F15 | No `LISTEN/NOTIFY`, `PREPARE`, `WITH HOLD` cursors or temp tables in `src` (grep, excluding specs and generated code). | grep |
| F16 | **Jobs run inside the API process and share its pool.** `JOBS_DRIVER` is `inline` by default (process timers) or `bullmq` (one queue, one `Worker` created without a `concurrency` option, so BullMQ's default of 1 applies; that default was **not checked in code**). Job timeouts range from 60 s to 10 min. Every instance also runs the refresh-successor sweep every 30 s. There is no separate worker entry point (`src/main.ts` is the only one). | `config/env.schema.ts:334,344,355`; `shared/jobs/bullmq-job-queue.ts:74–80`; `modules/audit/services/audit.jobs.ts:48`; `auth.jobs.ts:43`; `files.jobs.ts:55,75` |
| F17 | The runtime-role **preflight FAILS** if the runtime role has no role-level `idle_in_transaction_session_timeout`. It **FAILS** if there is no role-level `statement_timeout`, unless run with `-v allow_no_statement_timeout=1` (an owner decision). It only prints INFO for a missing role-level `lock_timeout`. | `backend/prisma/ops/preflight.sql:229–247`; `docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md:103–104,231–236` |
| F18 | **Recorded decision on statement_timeout:** use a transaction-local timeout for bounded work. A role-wide or database-wide one is "not recommended now" because the application, migrations and seeds shared one role. A session-level `SET` from the application is **unsafe** with a pool (it leaks to the next borrower; proven). With role separation, the runbook allows a generous role-level backstop on the runtime role as an **[OWNER]** decision. | `backend/docs/DATABASE_ARCHITECTURE.md:205–226`; `docs/multi-hospital/RLS_BACKEND_CONTRACT.md:63–72`; runbook `:231–236` |

### WS-E measurement (P-6)

64 parallel bookings went through the real `PatientBookingRepository` as a restricted role, with pool 10, on
one host (client and server shared the CPU, so the numbers are relative, not capacity).

| Scenario | Result |
|---|---|
| Same doctor, run 1 | 3.4 s wall, all 64 ok |
| Same doctor, repeat run | **36 ok, 28 P2028**. Waiters on the doctor's `FOR NO KEY UPDATE` lock each hold a pooled connection, the pool fills, and queued requests exceed `maxWait` 5 s. |
| 64 different doctors | 1.7 s, all ok |
| Pool 20 | **no faster** |

Conclusion: the failure mode is **one hot lock that holds pool slots**, not a pool that is too small.
Raising the pool size does not fix it.

---

## 2. Current vs PROPOSED values

"Per transaction" means `set_config(name, value, true)` inside the transaction, which F18 shows is safe
with a pool. "Role" means `ALTER ROLE <runtime role> SET …`, which affects every session of that role
only, not migrations run as the owner.

| Setting | Current | PROPOSED (NOT APPLIED) | Rationale and risk |
|---|---|---|---|
| Pool `max` per process | 10 (pg-pool default, F3) | **10 by default, made configurable**: `DATABASE_POOL_MAX` (1–100), per WS-E's diff | WS-E: pool 20 gave no gain. Size it from the capacity math in §4. |
| Connection-acquire timeout (`connectionTimeoutMillis`) | none, so waits indefinitely for queries outside an interactive transaction (F3) | **5000 ms**: `DATABASE_POOL_ACQUIRE_TIMEOUT_MS` | Bounds plain queries the way `maxWait` bounds transactions. Exceeding it gives a driver error, which would be a 500 unless mapped (§5). |
| Idle timeout (`idleTimeoutMillis`) | 10 000 ms (pg-pool default) | **30 000 ms** | Fewer reconnects after short lulls. Each connection costs a fork and authentication (SCRAM plus TLS). |
| `maxLifetimeSeconds` | 0 (never recycled) | **1800 s** (optional) | Rebalances connections after a failover or DNS change and caps per-backend memory growth. Low risk. |
| TCP `keepAlive` (main pool) | not set | **true**, initial delay 10 s (same as the re-encryption lock, `reencryption.lock.ts:57–62`) | Detects dead peers after a network partition or failover. |
| `application_name` | **not set** for the API pool. Set only for the re-encryption lock (F13). | **`medora-api`** (optionally `medora-api:<instance>`) for the API pool; `medora-seed`, `medora-backfill` and `medora-migrate` for scripts | Makes `pg_stat_activity`, logs and lock investigation legible. Cost: nothing. Can go in the pool config or as `?application_name=` in `DATABASE_URL`. |
| `TimeZone` | UTC: startup option (F5), plus a role setting in the template | **Keep.** Also `ALTER DATABASE … SET timezone='UTC'` (preflight already checks this, `preflight.sql:159–195`) | Already correct. |
| Prisma `maxWait` (default) | 2000 ms (F7) | **Keep** | Fails fast under exhaustion. |
| Prisma `timeout` (default) | 5000 ms (F7) | **Keep.** Long jobs and exports pass their own value explicitly. | |
| Booking and scheduling transaction | `maxWait 5000 / timeout 15000`, `lock_timeout 5000` per transaction (F7, F8) | **`lock_timeout` 2000 ms**, keep `maxWait` and `timeout` (WS-E suggestion; owner or Appointments decision) | A hot doctor's queue then gives up after 2 s instead of 5 s, freeing pool slots sooner. More 503 "try again" responses under a burst, which is the intended direction. **Unmeasured** at 2 s. |
| Refresh transaction | `2000 / 5000`, `lock_timeout 4000` | **Keep** | Already correct, by ADR-045 design. |
| `statement_timeout`: bounded work | per transaction, shadow only (250 ms) | **Keep per-transaction** (the recorded decision, F18). Add per-transaction values where a request has a known bound. | Respects the transaction-local decision. |
| `statement_timeout`: backstop | **none at any level** (F10). Preflight fails without one (F17). | **Owner option A (recommended): role-level `30s` on the runtime role only**, as a backstop. **Option B:** none, and run preflight with `allow_no_statement_timeout=1`. | F11: nothing else cancels a stuck statement. Role separation means migrations (run as owner) are unaffected. **Risk:** a legitimate long statement under the runtime role is cut with `57014`. Jobs run under the runtime pool with timeouts up to 10 min (F16), and reports and exports run there too. Any job or export statement that can exceed 30 s must `set_config('statement_timeout', '<n>', true)` in its own transaction. **No audit of statement durations per job was done (unverified).** Do **not** use WS-E's startup-option variant (`-c statement_timeout=…` in `options`). It works, but it is invisible to preflight and the DBA, and it duplicates a role setting. |
| `lock_timeout`: backstop | none at role level. Per transaction in 3 paths (F8). | **Role-level `10s` on the runtime role** (owner decision). Keep the per-transaction values, which override it. | Stops any unbounded row-lock wait holding a pool slot. Preflight treats it as optional (F17). |
| `idle_in_transaction_session_timeout` | **none** (F10). Preflight **fails** (F17). | **Role-level `60s` on the runtime role** (runbook value, `BACKUP_RESTORE_RUNBOOK.md:103,231`; WS-E proposed 30 s) | No code path idles in a transaction on purpose (`DATABASE_ARCHITECTURE.md:225–226`). The longest interactive transaction is bounded at 15 s by Prisma. A leaked transaction is ended with `25P03`, freeing its locks and slot. |
| `idle_session_timeout` | 0 | **Keep 0** for the runtime role | The pool manages idle connections; a server-side kill would surface as errors on borrow. |
| Re-encryption lock session | connect 10 s, query 30 s, `statement_timeout 25s`, `lock_timeout 10s`, keepalive (F13) | **Keep** | Purpose-built. Must use a **direct** connection (§3). |
| Migration session | runbook: `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0'` | **Keep.** Run as the owner, direct connection. | `BACKUP_RESTORE_RUNBOOK.md:205` |

How it would be applied (PROPOSED, not applied):

- **pool options** — a code change in `prisma.service.ts:62` plus new keys in `env.schema.ts`, following
  WS-E's diff but **without** the `-c statement_timeout` / `-c idle_in_transaction_session_timeout` startup
  options;
- **role settings** — `ALTER ROLE <runtime> SET idle_in_transaction_session_timeout='60s'`,
  `SET lock_timeout='10s'`, and, if option A, `SET statement_timeout='30s'`. These belong in the
  environment's provisioning, or as optional lines in `provision-runtime-role.sql` (owner decision).
  `pg_dump` does not carry them (runbook `:103`).

---

## 3. Pooling strategy

| Option | Description | Compatibility with this app |
|---|---|---|
| **1. Built-in `pg.Pool` per process (current)** | N instances × `max` server connections | Fully compatible. Simple. Connection count grows linearly with instances (§4). |
| **2. PgBouncer, transaction mode, in front of the API pools** | many client connections multiplexed onto a small server pool | **Compatible for the API:**<br>– tenant context is transaction-local and standalone context queries are wrapped in their own transaction (F6);<br>– statements are unnamed (F4), so prepared statements are not an issue;<br>– no LISTEN, temp tables, cursors or session `SET` in the API (F15);<br>– the only advisory lock in the API path is transaction-scoped (F14).<br>**Must bypass it (direct connection or a session-mode pool):**<br>– the re-encryption CLI (session advisory lock; it refuses transaction pooling itself, F13);<br>– `prisma migrate deploy` (Prisma's migrate takes a session-level advisory lock; this is general Prisma behaviour, **unverified for 7.10 here**);<br>– seeds and backfills (they work, but should be direct for clarity). |
| | **Open points (unverified):** | – whether the chosen PgBouncer version accepts the libpq `options` startup parameter (`-c TimeZone=UTC`, F5). Mitigation: `ignore_startup_parameters = options` plus the role- and database-level `timezone = UTC` that already exist or are checked (F5, preflight). TimeZone is a parameter PgBouncer tracks.<br>– `reencryption.lock.ts:285–286` says startup parameters "a session-mode PgBouncer would refuse", yet `createClient()` itself passes `options: '-c TimeZone=UTC'` (`:258`). Worth a check whichever option is chosen.<br>– role-level settings (§2) apply per server login role, so they still work through PgBouncer. |
| 3. Managed proxy (for example a cloud provider's proxy) | like option 2 | Same constraints as option 2. **Unverified**; it depends on the provider. |

**Recommendation (PROPOSED):** stay on option 1 while `instances × pool` fits the capacity budget in §4
(up to about 4–5 instances at pool 10 with the default `max_connections = 100`). Move to option 2 when the
instance count or autoscaling makes §4 exceed about 70% of `max_connections`. When that happens, keep
direct connections for the re-encryption CLI and migrations. PgBouncer does **not** fix the hot-doctor
P2028 issue (§1), because that is lock serialisation, not connection count.

---

## 4. Expected concurrency and `max_connections` capacity

### 4.1 Assumptions (no deployment manifest exists in the repository, so these are assumptions)

- `N` API instances. Each one serves HTTP **and** runs jobs in-process (F16), with one Prisma pool of `P`.
- Jobs: BullMQ concurrency 1 per instance, or inline timers. Jobs draw from the same pool, so they add no
  separate connections.
- **Rolling deploys temporarily run `N + surge` instances.** Size for the peak.
- Re-encryption CLI, when running: its own Prisma pool (assumed `P`, if it boots the Nest context —
  **unverified**), plus 1 lock connection, plus up to 3 transient affinity probes (`reencryption.lock.ts:64`).
- Migrations: about 2 connections. Backup: `pg_dump` with 1 connection, plus `j` with `-j`.
  Monitoring and admin psql: about 5.
- `superuser_reserved_connections = 3` (server default; verified on the disposable cluster).

### 4.2 Formula

```
max_connections ≥ (N + surge) × P          # API + in-process jobs
                + (P + 4)                  # re-encryption CLI, when it runs
                + 2                        # migrations
                + (1 + j)                  # pg_dump
                + 5                        # monitoring / admin
                + 3                        # superuser_reserved_connections
                then × 1.2 headroom
```

### 4.3 Worked examples (j = 2)

| N + surge | P | Sum | × 1.2 | Fits default 100? |
|---|---|---|---|---|
| 2 + 1 | 10 | 30 + 14 + 2 + 3 + 5 + 3 = 57 | **69** | yes |
| 4 + 1 | 10 | 50 + 27 = 77 | **93** | borderline; raise to 150 or use PgBouncer |
| 6 + 2 | 10 | 80 + 27 = 107 | **129** | no: `max_connections` 150–200, or PgBouncer |
| 4 + 1 | 20 | 100 + 37 = 137 | **165** | no; and WS-E found pool 20 gave no gain |

**PROPOSED:** keep `P = 10`. Set `max_connections` from the table above for the planned instance count, and
alert at 80% of `max_connections` in `pg_stat_activity`. The disposable cluster runs `max_connections = 300`
(WS-E's figure). The Compose and production values are 100 (image default) and **unknown** respectively.

### 4.4 Burst behaviour

Throughput is bounded per instance by `P`. Requests beyond it queue in the pool:

- interactive transactions wait up to `maxWait` (2 s or 5 s), then P2028;
- plain queries wait indefinitely today, and up to 5 s under the proposal.

---

## 5. Failure and recovery behaviour

| Event | Today | With the proposal |
|---|---|---|
| **Pool exhaustion** | Interactive transactions get P2028 after `maxWait`. That is a retryable 503 on patient and doctor booking (F12); elsewhere it is **unmapped, so 500**. Plain queries queue indefinitely. | Plain queries fail after 5 s. **PROPOSED (code, owner or Backend decision):** map P2028 and the pool-acquire timeout to a generic retryable 503 in the global filter, not only on booking. |
| **Hot lock** (one doctor) | Waiters hold pool slots for up to `lock_timeout` 5 s, then 55P03 → 503 (F8, F12) | 2 s if the booking lock is shortened |
| **Stuck statement** | **Unbounded.** Prisma's timeout does not cancel it (F11). The slot is held until the statement finishes. | Ended at 30 s by the role-level `statement_timeout` (option A) |
| **Leaked open transaction** | Unbounded | Ended at 60 s (`25P03`) |
| **DB restart** | Idle pooled clients emit `error`, which the adapter handles (`adapter-pg/dist/index.js:813–817`), so the process does not crash. In-flight queries fail (they surface as 500 unless mapped). New queries reconnect lazily. The health probe runs `SELECT 1` (`prisma.service.ts:150–152`). Boot-time `$connect` fails fast (`:78–83`). | Same, plus keepalive detection. Retry-safe requests can be retried by clients. |
| **Failover** (new primary) | Connections to the old primary break, and new ones follow `DATABASE_URL` (DNS or VIP; **unverified**, depends on hosting). A client still attached to a demoted node would get `25006 read_only_sql_transaction` (**unverified**, not mapped). | `maxLifetimeSeconds` plus keepalive shorten the time spent on stale connections. **PROPOSED:** confirm that the hosting endpoint always points to the primary. |
| **Re-encryption CLI vs failover** | The lock is lost with the session, and the run stops fail-closed (F13) | unchanged |

---

## 6. Performance and resource implications

- **Memory per connection.** Each server backend is a process. It has baseline private memory (typically a
  few MB, rising with catalog cache and RLS policy and plan caching; **unverified** for this schema), plus
  `work_mem` per sort or hash node: 4 MB default, and hash nodes may use `work_mem × hash_mem_multiplier`
  (2) = 8 MB. Each parallel worker gets its own (`max_parallel_workers_per_gather = 2` on the disposable
  cluster).
  - Rough worst case at 100 connections, each with 2 hash nodes: 100 × 2 × 8 MB = **1.6 GB**, on top of
    `shared_buffers`.
  - **PROPOSED:** keep `work_mem` at 4 MB globally. Raise it only per transaction
    (`set_config('work_mem','64MB',true)`) in report or export jobs that need it. Leave this to the DBA once
    `pg_stat_statements` (runbook §9) shows spills (`temp_blks_written`).
- **Connection churn.** A longer idle timeout (30 s) and `maxLifetimeSeconds` 1800 cut down on connection
  setup cost (SCRAM, TLS, RLS cache warm-up).
- **Tenant-context round trips.** Every context-bearing statement is BEGIN + `set_config` + query + COMMIT
  (F6). Under transaction pooling these are 4 round trips on the same server connection, which is
  compatible but no cheaper. WS-E measured 2–9 statements per endpoint for this reason.
- **Pool size versus CPU.** WS-E: pool 20 was not faster than 10 on one host. More connections than server
  cores mostly add contention.

---

## 7. Owner decisions required

1. **`statement_timeout` backstop.** Option A: role-level `30s` on the runtime role, with long jobs and
   exports setting their own per-transaction value. Option B: none, and preflight runs with
   `allow_no_statement_timeout=1`. Either way, the transaction-local pattern stays the primary mechanism
   (F18). Recommendation: A, after a review of job and export statement durations.
2. **`idle_in_transaction_session_timeout`** on the runtime role: 60 s (runbook) or 30 s (WS-E).
   Preflight requires one of them.
3. **Role-level `lock_timeout` backstop** (10 s proposed), or none.
4. **Pool settings**, made environment-configurable: max 10, acquire timeout 5 s, idle 30 s, max lifetime
   1800 s, keepalive on, `application_name = medora-api`. This needs a code change in `prisma.service.ts`
   and `env.schema.ts`.
5. **Booking `lock_timeout`** 5 s → 2 s (Appointments owner).
6. **Global P2028 / pool-timeout mapping to 503** (Backend).
7. **Deployment shape.** Planned instance count, autoscaling ceiling and rolling-deploy surge; production
   `max_connections`; whether a dedicated worker process (no HTTP) is wanted. All of these feed §4.
8. **Pooler.** Stay on the built-in pool, or introduce PgBouncer in transaction mode, with direct
   connections for migrations and the re-encryption CLI and a check of `options` startup-parameter handling.
9. **`work_mem` policy** (global default unchanged; per-transaction raises in reports).

## 8. What was verified, and what was not

**Verified by reading code or library source, or by a local probe:**

- facts F1–F18;
- pg-pool defaults;
- unnamed statements;
- absence of LISTEN, PREPARE and session `SET` in `src`;
- disposable-cluster settings (`max_connections` 300, `work_mem` 4 MB, `hash_mem_multiplier` 2, all
  timeouts 0, `superuser_reserved_connections` 3).

**Not verified:**

- production server settings and deployment shape;
- PgBouncer `options` handling;
- Prisma migrate's lock mode in 7.10;
- BullMQ default concurrency;
- the re-encryption CLI's own pool size;
- per-backend memory for this schema;
- the exact 500 path for an unmapped P2028;
- failover endpoint behaviour.

**Not done:** no proposed value was applied or load-tested. The WS-E numbers are quoted, not re-measured.
