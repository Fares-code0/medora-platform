# Database incident runbooks

> **DRAFT — not exercised; a non-production exercise is still required (#150).**
> Written 2026-12-09 from the code and documents on `main`. No step has been rehearsed against a
> deployed environment. Every placeholder in angle brackets (`<on-call DB owner>`, `<owner connection>`)
> is for the operating team to fill in; no name, channel, host or production value is chosen here.

**Scope.** The database part of #150: seven runbooks for a PostgreSQL problem that the application can
observe. Service-outage, queue, AI-provider and backup-failure runbooks are in
[`SERVICE_INCIDENTS.md`](SERVICE_INCIDENTS.md).

**Verified on PostgreSQL 19.0, 2026-12-09** (disposable database `r5_150`, runtime role `r5_150_rt`, built from
this tree's migrations). Every `sql` block below was executed there and ran without error; each block says
under which role. The `sql-mitigation` blocks change state and are not run as written (they carry a `<pid>`
placeholder); the two functions they call were exercised separately on throwaway sessions (see "What was
verified" at the end). Nothing was run against any shared or production database.

## Read these instead of repeating them

| Need | Where |
|---|---|
| Restore, PITR, restore drill, half-applied migration (`migrate resolve`), migration safety checklist, monitoring thresholds | [`docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`](../multi-hospital/BACKUP_RESTORE_RUNBOOK.md) §§2-9 (§7 and §9 below) |
| Roles, deployment order, pre-apply checks, signed tenant context | [`docs/multi-hospital/DATABASE_ROLES.md`](../multi-hospital/DATABASE_ROLES.md) §5 (step 7 = failed migration), §6 |
| Security incident (leaked key, exposed dump, misuse of patient data), evidence preservation | [`backend/docs/INCIDENT_RESPONSE.md`](../../backend/docs/INCIDENT_RESPONSE.md) |
| Rolling back a release versus rolling the schema forward | [`backend/docs/ROLLBACK_PROCEDURE.md`](../../backend/docs/ROLLBACK_PROCEDURE.md) |
| Pool settings, PgBouncer, the 503 `Retry-After` behaviour | [`docs/adr/ADR-057-connection-management-and-pgbouncer.md`](../adr/ADR-057-connection-management-and-pgbouncer.md) |
| UTC standard, staging boot checks | [`docs/adr/ADR-056-utc-standard-and-staging-boot-checks.md`](../adr/ADR-056-utc-standard-and-staging-boot-checks.md) |
| Audit partition deletion is paused; retention framework | [`docs/adr/ADR-058-retention-framework.md`](../adr/ADR-058-retention-framework.md) |
| Read-only operational SQL (`preflight.sql`, fingerprints) | [`backend/prisma/ops/README.md`](../../backend/prisma/ops/README.md) |

## 0. Rules for every database incident

1. One incident lead, a written UTC timeline of every action and who did it (as `INCIDENT_RESPONSE.md` §1).
2. Diagnose with **read-only** queries first. A statement that changes state is only in a block marked
   `sql-mitigation`, and only after the triage steps before it.
3. **Run the diagnostic SQL as the owner or an operations role, not as the application's runtime role.** The
   runtime role is bound by Row-Level Security: with no tenant context every tenant table shows 0 rows, so a
   "0 rows" answer from the runtime role means nothing. `pg_stat_activity`, `pg_locks` and `pg_class` are not
   tenant tables, but another role's query text needs `pg_read_all_stats` and `pg_cancel_backend` needs
   `pg_signal_backend` (or the owner of those sessions). Connect with `<owner connection>`.
4. Query text in `pg_stat_activity` can contain data the application inlined into SQL. The snippets truncate it
   (`left(query, 100)`); do not paste raw output into a ticket or chat. Use the **request id** instead (below).
5. Never edit an applied migration, never `DELETE` from `_prisma_migrations` by hand, never disable RLS to "get
   the service back".
6. A change to the database that is not a documented mitigation needs the owner's approval: `<owner / approver>`.

### The signals that exist today

| Signal | What it tells you |
|---|---|
| `GET /api/v1/health` (liveness, always 200) and `GET /api/v1/ready` (503 `service_unavailable` when a dependency is down; the body's `detail` names the keys). Body `services`: `db`, `redis`, `storage`, `mail`, `ai`, each `up` / `down` / `unconfigured`; `status` `ok` / `degraded`. Each indicator is cut off after 3 s. | `db: down` = `SELECT 1` through the application's pool failed **or did not return in 3 s**. It does not distinguish an unreachable server from an exhausted pool (runbook 2). |
| `GET /api/v1/metrics` (Prometheus text; **404 unless `METRICS_TOKEN` is set**, 401 on a wrong bearer token). Per application instance. | `medora_db_pool_max`, `medora_db_pool_connections`, `medora_db_pool_idle_connections`, `medora_db_pool_active_connections`, `medora_db_pool_waiting_requests`; `medora_http_requests_total{method,route,status_class}`; `medora_http_request_duration_seconds` (histogram); `medora_job_runs_total{job,result}` with `result` = `started`, `succeeded`, `failed_attempt`, `dead_lettered`; `medora_job_last_duration_seconds{job}`; `medora_process_*`. There is **no** metric of database server health, lock waits or replication: those come from PostgreSQL itself (queries below). |
| Log messages (structured; each request's lines carry `req.id`, the same value as the `ref` in every 5xx body and the `X-Correlation-Id` response header) | `Database connected`, `Database health check failed`, `Health indicator threw`, `Database busy: answering 503 (pool, lock wait or transaction timeout)`, `Database busy in a guard: answering 503` (the same, before the handler ran), `Database busy AFTER a committed write: not answering a retryable 503`, `Unhandled exception` (error level; has `correlationId`, `path`, `method`), `Job attempt failed`, `Job exhausted its retry policy and was dead-lettered`, `Signed tenant context enforced (key <id>)`, `Staging boot checks passed`. |
| The 503 body | A busy database is `503` with body `code: "service_unavailable"`, `detail: "The service is busy. Try again."`, header `Retry-After: 2` (`DatabaseBusyInterceptor`). **The code is `service_unavailable`, not `database_busy`.** A booking-specific variant is `schedule_busy`. A busy error after a write already committed stays a 500. |
| Preflight (`backend/prisma/ops/preflight.sql`) | The go/no-go gate after a deploy, restore or failover. |

**No alert reaches a person yet** (#150, #114). Proposed checks and rules with their limits are in [`ALERTS.md`](ALERTS.md);
`backend/prisma/ops/health-check.sql` can be run by hand at any time. Until a monitoring backend exists, detection is `/ready`, a scrape of `/api/v1/metrics`, and the log.

### Queries used by several runbooks (owner role; read-only)

Sessions by state and wait type for this database:

```sql
SELECT coalesce(state, 'none') AS state, coalesce(wait_event_type, '-') AS wait_event_type, count(*)
  FROM pg_stat_activity
 WHERE datname = current_database() AND backend_type = 'client backend'
 GROUP BY 1, 2 ORDER BY 3 DESC;
```

Connection headroom (server-wide; compare to the budget in ADR-057):

```sql
SELECT (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS client_backends,
       current_setting('max_connections')::int                AS max_connections,
       current_setting('superuser_reserved_connections')::int AS superuser_reserved;
```

Who holds the connections (the API labels its sessions `medora-api`, overridable by `DATABASE_APPLICATION_NAME`; the CLIs
`medora-audit-retention`, `medora-bootstrap-admin`, `medora-reencrypt`, `medora-encrypt-insurance`; seeds `medora-seed`; backfill `medora-backfill`):

```sql
SELECT application_name, usename, state, count(*) AS sessions,
       max(now() - state_change) AS longest_in_state
  FROM pg_stat_activity
 WHERE datname = current_database() AND backend_type = 'client backend'
 GROUP BY 1, 2, 3 ORDER BY sessions DESC;
```

---

## 1. Database unreachable / primary down

**Detection.** `/ready` is 503 with `detail: db` (and `/health` `status: degraded`, `services.db: down`). Log lines
`Database health check failed` (warn, with the driver error) repeating on every probe. 5xx on nearly every route:
`medora_http_requests_total{status_class="5xx"}` rising; `medora_db_pool_connections` falling to 0 while
`medora_db_pool_waiting_requests` rises. A process that **restarts** during the outage will not boot: it throws at
`onModuleInit` (in staging: `Staging boot checks failed: could not connect to the database (<code>)`).

**Triage (in order).**
1. Is it the server, the network, the credentials, or the pool? From a host that can reach the database:
   `psql "<owner connection>" -X -c "SELECT 1"` and the same with the **runtime** role's connection
   (`<runtime connection>`). Owner works, runtime fails: a credential or role change (runbooks 5, 6), not an outage.
   Both fail with "connection refused" / timeout: server or network. Both work but `/ready` is `down`: the
   application's pool is exhausted (runbook 2) or a pooler is in between.
2. Server side (`<platform / hosting console>`): is the instance running, out of disk (runbook 7), in crash recovery
   ("the database system is starting up"), or in a failover?
3. Is a restore, migration or maintenance running (`<change calendar>`)?
4. `FATAL: sorry, too many clients already` means `max_connections` is the cause: runbook 2.

**Mitigation.** Restore the server (`<on-call DB owner>`); the application reconnects by itself (the pool opens new
connections; no restart is needed once the server answers). **Do not restart the API in a loop**: each boot runs the
role and signing checks and, in staging/production, refuses to start rather than serve. If the primary is lost, follow
`BACKUP_RESTORE_RUNBOOK.md` §§4-6 (role provisioning order, restore, post-restore verification) or PITR (§3); the decision
to fail over or restore is `<DB owner / incident lead>`'s. After a restore the data is as old as the backup: tell the owner
the recovery point (the clinical and legal impact is theirs to judge).

**Escalation.** Page `<on-call DB owner>` at once (every request fails); inform `<incident lead>` and
`<hosting provider support>` if the instance itself is down. If a restore from backup is needed or data may be lost or
exposed, also `INCIDENT_RESPONSE.md` §1.

**Recovery.** When the server answers: `/ready` returns 200; on a restored or promoted server run `BACKUP_RESTORE_RUNBOOK.md`
§6 and `preflight.sql`; confirm the runtime role's settings survived (role-level timeouts; a role- or database-level
`TimeZone` override makes the application refuse to boot in staging, runbook 5).

**Verification.** `/ready` 200 and `services.db: up` on every instance; `medora_db_pool_connections` > 0 and
`medora_db_pool_waiting_requests` back to 0; the 5xx share back to baseline; a smoke request as a real user returns data (a
login and one patient read in one hospital; a cross-hospital read returns nothing); `Database connected` on any instance that
restarted. Jobs that ran during the outage failed: check `medora_job_runs_total{result="failed_attempt"}` and the dead-letter
query in runbook 7.

---

## 2. Connection-pool exhaustion / 503 storm

**Detection.** The warnings `Database busy: answering 503 (pool, lock wait or transaction timeout)` and, on signed-in routes,
`Database busy in a guard: answering 503`; 503s with
`service_unavailable` and `Retry-After: 2`; `/ready` flapping with `db: down` while `psql` as the owner works;
`medora_db_pool_waiting_requests` above 0 for more than a few seconds with `medora_db_pool_active_connections` equal to
`medora_db_pool_max`. The pool wait is bounded by `DATABASE_CONNECTION_TIMEOUT_MS` (default 5000); the driver's message is
`timeout exceeded when trying to connect`. Also possible: `FATAL: sorry, too many clients already` from the server (the sum of
all pools exceeded `max_connections`) or `too many connections for role "…"` (it exceeded the role's `CONNECTION LIMIT`).

**Triage.** The pool is a symptom; find what holds the connections.
1. Per instance: `medora_db_pool_connections` against `medora_db_pool_max`. One instance full and the others idle: a stuck
   request on that instance. All full: a slow query, a lock (runbook 3), or load.
2. Server side: the three common queries above, then:

```sql
-- Sessions holding a transaction open (the application sets idle_in_transaction_session_timeout = 60 s by default)
SELECT pid, usename, application_name, state,
       now() - xact_start    AS xact_age,
       now() - state_change  AS in_state_for,
       wait_event_type, wait_event, left(query, 100) AS query_start_text
  FROM pg_stat_activity
 WHERE datname = current_database()
   AND state IN ('idle in transaction', 'idle in transaction (aborted)')
 ORDER BY xact_start;
```

```sql
-- Longest-running active statements
SELECT pid, application_name, now() - query_start AS running_for,
       wait_event_type, wait_event, left(query, 100) AS query_start_text
  FROM pg_stat_activity
 WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()
 ORDER BY query_start LIMIT 20;
```

3. Is the wait on locks?

```sql
SELECT count(*) FILTER (WHERE wait_event_type = 'Lock') AS waiting_on_a_lock,
       count(*) AS total_sessions
  FROM pg_stat_activity
 WHERE datname = current_database() AND backend_type = 'client backend';
```

   Many sessions waiting on a lock: this is runbook 3, not a pool-size problem (ADR-057 measured that doubling the pool did
   not help under a hot-doctor lock).
4. Was a deploy or a settings change made (`DATABASE_POOL_MAX`, instance count, a new job schedule)? Jobs share the API pool
   (ADR-057), so a heavy job competes with requests: check `medora_job_last_duration_seconds` and `Job attempt failed` lines.
5. Is a pooler in the path (PgBouncer)? Its own limits apply; the application pool does not map one to one to server
   connections (ADR-057).

**Mitigation.** In order of preference:
- Remove the cause (runbook 3 for locks). Clients retry on `Retry-After: 2`; retrying is safe because the 503 is only returned
  when nothing was committed.
- Shed load. Scale **out** only if `max_connections` has room (formula in ADR-057: more instances multiply pools); scaling out
  against a lock makes it worse. Pause the heavy job or CLI if one is the cause.
- Cancel (not terminate) specific stuck statements using the guidance in runbook 3.
- Raising `DATABASE_POOL_MAX` or `max_connections` is a configuration change that needs a restart and an approved value
  (`<DB owner>`); the production numbers are not decided (ADR-057 "Blocked"). The total across instances, CLIs, migrations and
  backups must stay under `max_connections` minus the reserved superuser connections.
- Restarting an API instance releases its connections but loses its in-flight requests and, if the cause persists, reproduces
  the exhaustion within seconds. One instance at a time.

**Escalation.** `<on-call DB owner>` if the sessions are not application-owned, a lock cannot be traced to a request, or a
configuration change is needed; `<application owner>` for a slow query or a leaking code path (give the `req.id`, not query text).

**Recovery.** Waiting requests drain to 0 and the 503 rate returns to baseline. Keep the pool at its configured value; any
temporary change goes into the timeline and is reverted or approved.

**Verification.** `medora_db_pool_waiting_requests` 0 and `medora_db_pool_active_connections` below `medora_db_pool_max` for a
sustained period on every instance; no new `Database busy: ...` warnings; `/ready` 200; the idle-in-transaction query returns no
old rows. If `Database busy AFTER a committed write` was logged, tell `<application owner>`: that request was reported as a 500
although its write happened.

---

## 3. Lock contention and long-running queries

**Detection.** Sessions with `wait_event_type = 'Lock'` (`BACKUP_RESTORE_RUNBOOK.md` §9 proposes alerting above 30 s); the latency
histogram rising on write routes; SQLSTATE `55P03` (lock timeout) or `40P01` (deadlock) in the server log, surfaced to clients
as 503 (`DatabaseBusyInterceptor`, or `schedule_busy` for booking). Booking serialises on the doctor's schedule lock, so a hot doctor
is the typical case.

**Triage.** Find the blockers, then decide whether the blocker is a request, a job, a CLI, or a migration.

```sql
-- Blocked sessions and who blocks them
SELECT a.pid                          AS blocked_pid,
       pg_blocking_pids(a.pid)        AS blocked_by,
       a.wait_event_type, a.wait_event,
       now() - a.query_start          AS waiting_for,
       left(a.query, 100)             AS blocked_query_start
  FROM pg_stat_activity a
 WHERE a.datname = current_database() AND cardinality(pg_blocking_pids(a.pid)) > 0
 ORDER BY waiting_for DESC;
```

```sql
-- The blockers themselves: what they are, how old, whether they are doing something now
SELECT b.pid, b.usename, b.application_name, b.state,
       now() - b.xact_start   AS xact_age,
       now() - b.query_start  AS query_age,
       left(b.query, 100)     AS query_start_text
  FROM pg_stat_activity b
 WHERE b.pid IN (SELECT unnest(pg_blocking_pids(a.pid))
                   FROM pg_stat_activity a WHERE a.datname = current_database())
 ORDER BY b.xact_start;
```

```sql
-- Which relations are involved, and in which lock modes (ungranted locks are the waiters)
SELECT c.relname, l.mode, l.granted, count(*) AS sessions
  FROM pg_locks l JOIN pg_class c ON c.oid = l.relation
 WHERE l.locktype = 'relation' AND c.relnamespace = 'public'::regnamespace
 GROUP BY 1, 2, 3 ORDER BY granted, sessions DESC LIMIT 20;
```

```sql
-- Long transactions of any state (they keep locks and hold back vacuum)
SELECT pid, application_name, state, now() - xact_start AS xact_age, left(query, 100) AS query_start_text
  FROM pg_stat_activity
 WHERE datname = current_database() AND xact_start IS NOT NULL AND pid <> pg_backend_pid()
   AND now() - xact_start > interval '30 seconds'
 ORDER BY xact_start LIMIT 20;
```

```sql
-- Advisory locks: Prisma Migrate holds one for the whole run; the re-encryption CLI's lock client holds one by design
SELECT l.pid, a.application_name, a.usename, l.granted, now() - a.backend_start AS session_age
  FROM pg_locks l JOIN pg_stat_activity a USING (pid)
 WHERE l.locktype = 'advisory' AND a.datname = current_database();
```

Identify the blocker before touching it:
- `application_name` = `medora-api`: an application request or in-process job. Find the request in the log (`req.id`).
- `medora-audit-retention`: the audit partition job; it takes brief DDL locks (runbook 7).
- `medora-reencrypt` / `medora-reencrypt-lock...`: the re-encryption CLI (`medora-encrypt-insurance` takes the same lock). Its lock session is a **session advisory lock** by
  design. Do not kill it without the CLI's owner.
- Prisma Migrate or `psql` as the owner role, or the session holding the advisory lock above: a **migration**. Read step 4
  below and runbook 4. **Do not cancel or terminate it mid-DDL on your own.**

**Mitigation (state-changing; owner role; log each in the timeline).** Use the weakest tool that works:

1. **Wait** when the blocker is making progress and is short. Look again after one `lock_timeout` period.
2. **`pg_cancel_backend(pid)`** cancels the blocker's *current statement* and leaves the session and its transaction in
   place; for an `idle in transaction` blocker it does nothing (no statement is running). Safe for a read or a request
   statement: the application sees an error and rolls back.
3. **`pg_terminate_backend(pid)`** ends the session and rolls back its open transaction. Use it only for an
   `idle in transaction` session that will not recover (idle past the 60 s timeout and still blocking), or a cancelled
   statement that did not stop. The pool discards the connection and opens a new one; the request that owned it fails.
4. **Never cancel or terminate a migration session** (Prisma Migrate, the owner role running DDL, the holder of the
   advisory lock) without the half-applied procedure. A migration file without its own `BEGIN; … COMMIT;` leaves a **partial**
   schema and an unfinished `_prisma_migrations` row. Before stopping one, read `BACKUP_RESTORE_RUNBOOK.md` §7 and agree with
   `<DB owner>` how the before-state will be restored. A migration that is only *waiting* for a lock (no statement of its
   own has run yet) is the safe case: cancelling it leaves nothing behind.
5. Never terminate a re-encryption lock session or a `medora-reencrypt` process that is mid-run; follow the CLI's own recovery.

```sql-mitigation
-- Cancel the current statement of ONE session (replace <pid> with a pid from the blocker query)
SELECT pg_cancel_backend(<pid>);

-- Only if the session is idle in transaction past the timeout, or the cancel did not take effect
SELECT pg_terminate_backend(<pid>);
```

Do not kill sessions by pattern (`WHERE application_name = ...`) in an incident: one pid at a time, after reading its row. If a
DDL is the *victim* of a long transaction, retry it in a quieter moment with `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0'`
(`BACKUP_RESTORE_RUNBOOK.md` §8), not with a larger timeout.

**Escalation.** `<on-call DB owner>` when the blocker is not application-owned, is a migration, or when
`pg_terminate_backend` is on the table; `<application owner>` for a request or job pattern that keeps producing the lock (give
the `req.id`).

**Recovery.** The queue of waiters drains. Work that was cancelled or terminated is not silently lost: jobs retry through the job
runner and land in dead letters when exhausted (runbook 7 query); a request that failed is reported to the client as a 503/500
and the client may retry.

**Verification.** The blocked-sessions query returns no rows; no old rows in the long-transaction query; no new `Database busy`
warnings; booking and availability routes answer normally.

---

## 4. Failed or half-applied migration during a deploy

**Detection.** `prisma migrate deploy` exits non-zero (P3009 "migrate found failed migrations in the target database, new
migrations will not be applied"; P3018 "A migration failed to apply"). In **staging** the application refuses to boot with
`Staging boot checks failed: <n> migration(s) started and never finished — resolve with prisma migrate resolve`,
`... <n> migration(s) are marked rolled back and not re-applied`, or
`... no applied migrations were found (_prisma_migrations is missing or empty) — run prisma migrate deploy`. `preflight.sql`
FAILs. (Production's boot does not run the staging checks; the deploy pipeline's `migrate status` and preflight are the gate.)

**Triage.** Stop. Do **not** re-run `migrate deploy`, edit the migration file, or touch `_prisma_migrations` by hand
(`BACKUP_RESTORE_RUNBOOK.md` §7 step 1).

**The error Prisma prints may not be the cause (G-5).** Most migrations here carry their own `BEGIN; … COMMIT;`. When a
statement inside one fails, the connection is left in an aborted transaction block, and Prisma's next statement on it —
`UPDATE "_prisma_migrations" SET "logs" = …` — fails too. Prisma then prints **that** error:

```text
Error: ERROR: current transaction is aborted, commands ignored until end of transaction block
```

and `_prisma_migrations.logs` stays NULL for the failed row. The migration itself rolled back as a whole (nothing it creates
exists). The real cause is in the **PostgreSQL server log**: the `ERROR:` line immediately before
`STATEMENT:  UPDATE "_prisma_migrations" SET "logs" = $1 WHERE "id" = $2`, from the same backend pid, with the migration's
text as its `STATEMENT:` (the file's header comment names it). Example, reproduced on a disposable PostgreSQL 19 with a
competing `ACCESS EXCLUSIVE` lock:

```text
[32900] ERROR:  canceling statement due to lock timeout
[32900] CONTEXT:  waiting for AccessExclusiveLock on relation 761302 of database 767016
[32900] STATEMENT:  -- migration-risk: reviewed …            ← the migration file
[32900] ERROR:  current transaction is aborted, commands ignored until end of transaction block
[32900] STATEMENT:  UPDATE "_prisma_migrations" SET "logs" = $1 WHERE "id" = $2
```

On a managed service, read the same lines from its log stream (errors are logged at the default `log_min_error_statement`).
Do **not** remove the file's `BEGIN; … COMMIT;` to get a better message: without it Prisma runs the statements one by one,
reports the real error and records `logs`, but leaves every statement before the failure applied (measured: a table created
before a failing statement remained). The explicit transaction is what keeps a failed migration all-or-nothing.

```sql
-- Owner role: unfinished or rolled-back rows
SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count,
       left(logs, 200) AS logs_start
  FROM _prisma_migrations
 WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL
 ORDER BY started_at;
```

```sql
-- The latest applied migrations, to confirm what state the database is in
SELECT migration_name, finished_at
  FROM _prisma_migrations WHERE finished_at IS NOT NULL
 ORDER BY finished_at DESC LIMIT 5;
```

Then, in the linked documents (not repeated here):
1. Did the file carry its own `BEGIN; … COMMIT;`? If yes, nothing ran; verify one object it creates is absent. If no, compare
   the database with the file statement by statement (`BACKUP_RESTORE_RUNBOOK.md` §7 step 3). `DATABASE_ROLES.md` §5 step 7
   lists which migrations have their own transaction and which do not.
2. Was it a pre-apply check that should have stopped the deploy? The read-only scripts in `backend/prisma/roles/`
   (`r02-preapply-check.sql`, `pr68-preapply-check.sql`, `ghp-preapply-check.sql`, `rls-clinical-write-preapply-check.sql`,
   `patient-read-deny-preapply-check.sql`, `reschedule-request-guards-preapply-check.sql`) exist for named migrations; the order and
   the commands are in `DATABASE_ROLES.md` §5 (steps 6 and 6a). A check that fails means **stop**; never edit it to pass.
3. Is a session still running the migration (the advisory-lock query in runbook 3)? Wait for it, or decide with `<DB owner>` as
   in runbook 3 step 4.

**Mitigation.** `BACKUP_RESTORE_RUNBOOK.md` §7 steps 3-6: bring the database to exactly the before-state (or, only if every
statement is verifiably present, the after-state), then `npx prisma migrate resolve --rolled-back <migration_name>` or
`--applied <migration_name>`. To undo a deployed policy migration there are rollback files in `backend/prisma/rollbacks/` (runbook 6);
they are applied by the owner under approval and are not migrations. Rolling the *application* back without the schema:
`ROLLBACK_PROCEDURE.md` §3. Risk of data loss: restore (`BACKUP_RESTORE_RUNBOOK.md` §5).

**Escalation.** `<on-call DB owner>` for any migration that left a partial schema; `<release owner>` to freeze deploys.
Restoring from backup is `<DB owner / incident lead>`'s decision.

**Recovery.** After `migrate resolve`, fix the cause (usually data), then `npm run db:deploy` with the §8 checklist (lock timeout,
verified backup) and, where one exists, the pre-apply and post-apply checks.

**Verification.** The first query returns no rows; `npm --prefix backend run db:check` reports no difference (non-production
copy); `preflight.sql` passes (`backend/prisma/ops/README.md`); `/ready` 200 and the application boots; for policy migrations the
post-apply check named in `DATABASE_ROLES.md` §5 (e.g. `r02-postapply-check.sql`) and the runtime-role smoke test.

---

## 5. Application refuses to boot because of a database safety check

**Detection.** The process exits during start-up; the orchestrator shows a crash loop. The reason is in the first error line.
The messages below are quoted from `backend/src` and contain no secret values.

| Error (as thrown or logged) | Raised by | Meaning and next step |
|---|---|---|
| `Database role "<role>" bypasses Row-Level Security: it <reasons>. Connect as the provisioned runtime role (prisma/roles/provision-runtime-role.sql).` The reasons are `is a superuser`, `has BYPASSRLS`, `owns, or is a member of a role owning, <n> table(s)`, `is a member of a SUPERUSER or BYPASSRLS role` | `PrismaService.checkRuntimeRole`; **production and staging** (elsewhere a warning) | `DATABASE_URL` points at the owner or another privileged role. Fix the URL to the runtime role (`DATABASE_ROLES.md` §5 steps 2-3). **Never fix it by changing the check or by granting the runtime role `BYPASSRLS`.** |
| `Could not read the database role` | same | The role-facts query returned nothing: check the role exists and the connection is the one intended. |
| `Tenant context signing: the database the signed tenant context is not installed (migration 20261205190000_signed_tenant_context). See docs/multi-hospital/DATABASE_ROLES.md §6.` | `checkContextSigning`; production and staging, with `DATABASE_TENANT_CONTEXT` on | The migration is not applied on this database (for instance an old backup was restored). Apply migrations (runbook 4). |
| `... does not enforce signed tenant context: no key in app_rls_private.context_key (prisma/roles/provision-context-key.sql)` | same | No key installed. Install it as the owner (`DATABASE_ROLES.md` §6), then roll the application. |
| `... DATABASE_CONTEXT_KEY is not set, so the application sends its tenant context unsigned` | same | The application lacks the key: set it from the secret store. |
| `... rejected a tenant context this application signed (DATABASE_CONTEXT_KEY differs from the installed key, or the clocks differ by more than the signature lifetime)` | same | Wrong or retired key, or clock skew (the signature lives 300 s and is accepted up to 900 s ahead). Compare the key id in the application's boot log (`Signed tenant context enforced (key <id>)`) with the installed ids (query below) and compare clocks. A retired key never verifies again. |
| `Staging boot checks failed: could not connect to the database (<code>)` | `onModuleInit`; **staging** | Unreachable server or credentials (runbook 1). The driver message is withheld on purpose. |
| `Staging boot checks failed: could not read the server settings` | `checkStagingReadiness` | The settings query returned no row. |
| `Staging boot checks failed: PostgreSQL <n> is below the supported minimum (16)` | `databaseFindings`; staging | Wrong server. (Below 19 only warns: `Staging: PostgreSQL <n> is supported but below the staging target (19)`.) |
| `Staging boot checks failed: the application session TimeZone is "<zone>", not UTC — a role, database or pooler setting overrides the pinned startup option` | same (ADR-056); staging | The pool sends `-c TimeZone=UTC`; a role- or database-level `ALTER ... SET timezone`, or a pooler that does not pass startup parameters, overrides it. Query below. Remove the override; never relax the check. |
| `Staging boot checks failed: no applied migrations were found (_prisma_migrations is missing or empty) — run prisma migrate deploy` | `migrationFindings`; staging | An empty or wrong database. |
| `Staging boot checks failed: <n> migration(s) started and never finished — resolve with prisma migrate resolve` and `... <n> migration(s) are marked rolled back and not re-applied` | same | Runbook 4. |

Environment validation (`env.schema.ts`) fails before the database is reached: in production and staging `DATABASE_TENANT_CONTEXT`
"must be on", `DATABASE_CONTEXT_KEY` "is required ... (generate one with `openssl rand -base64 32`)" or "is still the example
placeholder", and in staging `DATABASE_URL` "carries a development placeholder password". These are configuration errors, fixed in
the secret store, not in the database.

**Triage.** Read the message, then run the matching read-only check as the **owner**.

```sql
-- Role facts: run as the role in DATABASE_URL, then as the owner for comparison
SELECT current_user::text AS role, r.rolsuper, r.rolbypassrls
  FROM pg_roles r WHERE r.rolname = current_user;
```

```sql
-- Tables in public owned by this role, or through a role it is a member of (must be 0 for the runtime role)
SELECT count(*)::int AS owned_tables
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
   AND pg_has_role(current_user, c.relowner, 'MEMBER');
```

```sql
-- Is signed tenant context installed, and is an unretired key installed? (owner: the key table has no runtime access)
SELECT to_regprocedure('app_rls.context_ok()') IS NOT NULL AS installed,
       (SELECT count(*) FROM app_rls_private.context_key WHERE retired_at IS NULL) AS active_keys;
```

```sql
-- Does the signature check still have its three length rules? (expected since 20261231090100: true, true, true)
SELECT position('octet_length(v_parts[2]) <> 16' in prosrc) > 0 AS key_id_16,
       position('octet_length(v_parts[3]) > 12' in prosrc) > 0 AS expiry_12,
       position('octet_length(v_parts[4]) <> 64' in prosrc) > 0 AS mac_64
  FROM pg_proc WHERE oid = to_regprocedure('app_rls.context_ok()');
```

```sql
-- Key ids installed (compare with the id in the application's boot log; the key itself is never printed)
SELECT key_id, installed_at, retired_at FROM app_rls_private.context_key ORDER BY installed_at;
```

```sql
-- Anything overriding the pinned UTC time zone: role- and database-level settings
SELECT coalesce(r.rolname, '(all roles)') AS role, coalesce(d.datname, '(all databases)') AS database, s.setconfig
  FROM pg_db_role_setting s
  LEFT JOIN pg_roles r ON r.oid = s.setrole
  LEFT JOIN pg_database d ON d.oid = s.setdatabase
 WHERE s.setconfig::text ILIKE '%timezone%';
```

**Mitigation.** Correct the configuration or the database object the message names. The refusals are the control: do not bypass
them (no `APP_ENV` change to "get it up", no owner role as `DATABASE_URL`, no key retirement to match). If the application release
itself is wrong, roll the image back (`ROLLBACK_PROCEDURE.md` §3), not the checks.

**Escalation.** `<on-call DB owner>` for role or key installation (owner-role steps); `<security owner>` if a key is suspected
leaked (`INCIDENT_RESPONSE.md`; rotation without downtime is in `DATABASE_ROLES.md` §6).

**Recovery.** The process boots.

**Verification.** The log shows `Database connected` and `Signed tenant context enforced (key <id>)` and, in staging,
`Staging boot checks passed`; `/ready` 200; `preflight.sql` passes; a smoke test as a real user.

---

## 6. RLS and tenant-context errors at runtime

**Detection.** After a deploy, a policy migration, a restore or a key change: a spike of 5xx whose `Unhandled exception` log
carries a database error naming SQLSTATE `42501`, "permission denied", or "new row violates row-level security policy"; or the
opposite, **empty results** where data exists (policies fail closed: an unsigned, forged, expired or mismatching context sees
nothing and its writes change no row). The application has no dedicated handler or metric for `42501`; it surfaces as a 500
with a `ref`. The signal is `medora_http_requests_total{status_class="5xx"}` on one route family, the application log, and the
database server log. A signing failure affects **every** request at once; a missing grant or a bad policy affects one table or route.

**Triage.**
1. Scope: one route or all? All routes with empty data: signing (key, clock) or `DATABASE_TENANT_CONTEXT` off. One route: a grant,
   a policy or an `app_rls.*` function changed by the last migration.
2. Take the `ref` from a failing response and read that request's log lines (`req.id`); the `err` is the database message.
3. Compare the catalog with what the release expects (owner role):

```sql
-- Tables with RLS enabled that do NOT carry the signed_tenant_context restrictive policy (expected: none)
SELECT c.relname
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity
   AND NOT c.relispartition
   AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'signed_tenant_context')
 ORDER BY 1;
```

```sql
-- Policy count per RLS table, lowest first: a table with too few policies had some dropped (a half-applied migration)
SELECT c.relname, count(p.oid) AS policies
  FROM pg_class c LEFT JOIN pg_policy p ON p.polrelid = c.oid
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND NOT c.relispartition
 GROUP BY 1 ORDER BY policies, 1 LIMIT 30;
```

```sql
-- Does the runtime role still hold what it needs? Run as the owner:
--   psql "<owner connection>" -v runtime_role=<runtime role> -f <this block saved as a file>
SELECT has_table_privilege(:'runtime_role', 'public.appointments', 'SELECT')   AS can_select_appointments,
       has_table_privilege(:'runtime_role', 'public.audit_events', 'INSERT')   AS can_insert_audit_events,
       has_function_privilege(:'runtime_role', 'app_rls.context_ok()', 'EXECUTE') AS can_verify_context;
```

4. Re-running `backend/prisma/roles/provision-runtime-role.sql` (owner role, tokens replaced; idempotent) restores missing grants
   after an append-only table or a new helper was added (`DATABASE_ROLES.md` §5 step 4). `preflight.sql -v runtime_role=<runtime role>`
   reports the same gaps.
5. Signing: compare the key id in the application's boot log with the installed ids (runbook 5), and the clocks of the application
   hosts with the database's.

**Mitigation.** Fix forward when a narrow fix exists: re-provision grants (step 4), install the missing key (runbook 5), correct
clocks. If a policy migration caused the incident and no forward fix is quick, the **rollback files** in
`backend/prisma/rollbacks/` undo one migration each (`*.down.sql`; applied as the owner with `psql -v ON_ERROR_STOP=1`; they are
**not** migrations; each header says what it removes and what it re-exposes). Read the file's `WARNING` first: the rollback of
`20261206101000_remaining_rls`, for example, returns eight tables to "no RLS". Applying one reduces tenant isolation, so it needs
`<DB owner>` **and** `<security owner>` approval, goes into the timeline, and is followed by a corrective forward migration
(`ROLLBACK_PROCEDURE.md` §5.2). **Never** disable RLS, add `BYPASSRLS`, or point the application at the owner role to restore
service (`DATABASE_ROLES.md` §5 step 5 describes that switch as the documented rollback of the role separation; during an incident it
is an owner decision, not a mitigation).

**Escalation.** `<on-call DB owner>` and `<security owner>` immediately if there is any sign that rows were visible across hospitals:
that is a data-exposure incident (`INCIDENT_RESPONSE.md` §3.4 and §3.8); preserve evidence first.

**Recovery.** The catalog queries return the expected shape; `preflight.sql` passes.

**Verification.** A signed-in user reads their hospital's rows and a cross-hospital read returns nothing; the 5xx rate on the
affected route is back to baseline; the migration's post-apply check, where one exists; the RLS specs for the migration pass on a
non-production copy (`DATABASE_ROLES.md` "Running the e2e suite as the runtime role").

---

## 7. Disk and storage growth

**Detection.** Disk above the proposed 80 % threshold (`<platform storage metric>`); `No space left on device` or
`could not extend file` in the database log (then runbook 1: the server may stop); fast growth of one partition or table. Nothing in
the application's `/health` or `/metrics` measures database size.

**Triage.**

```sql
-- Database size
SELECT pg_size_pretty(pg_database_size(current_database())) AS database_size;
```

```sql
-- The biggest relations (including TOAST and indexes)
SELECT c.relname, c.relkind, pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
       pg_total_relation_size(c.oid) AS bytes
  FROM pg_class c
 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
 ORDER BY bytes DESC LIMIT 15;
```

```sql
-- Audit partitions (monthly)
SELECT c.relname AS partition, pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size
  FROM pg_inherits i
  JOIN pg_class c ON c.oid = i.inhrelid
  JOIN pg_class p ON p.oid = i.inhparent
 WHERE p.relname = 'audit_events'
 ORDER BY c.relname;
```

```sql
-- The DEFAULT partition must stay empty: a row there means a month's partition was missing
SELECT count(*) AS rows_in_default_partition FROM public.audit_events_default;
```

```sql
-- Dead tuples (bloat) and autovacuum activity
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum, last_autoanalyze
  FROM pg_stat_user_tables ORDER BY n_dead_tup DESC LIMIT 10;
```

```sql
-- WAL held back by a replication slot (server-wide: a common cause of a full disk that is not about tables)
SELECT slot_name, slot_type, active, wal_status, pg_size_pretty(safe_wal_size) AS safe_wal_size
  FROM pg_replication_slots;
```

```sql
-- WAL archiving: failed_count rising means archiving is broken (a backup incident)
SELECT archived_count, failed_count, last_archived_time, last_failed_time FROM pg_stat_archiver;
```

```sql
-- Application tables with a documented purge (owner role: they are RLS tables and the runtime role sees 0 rows)
SELECT 'job_dead_letters' AS what, count(*) AS total_rows,
       count(*) FILTER (WHERE replayed_at IS NULL) AS open_rows,
       min(failed_at) AS oldest
  FROM public.job_dead_letters
UNION ALL
SELECT 'job_schedule_leases', count(*), count(*) FILTER (WHERE finished_at IS NULL), min(slot_start)
  FROM public.job_schedule_leases
UNION ALL
SELECT 'patient_account_link_codes', count(*), count(*) FILTER (WHERE used_at IS NULL), min(created_at)
  FROM public.patient_account_link_codes
UNION ALL
SELECT 'idempotency_records (expired)', count(*), NULL, min(expires_at)
  FROM public.idempotency_records WHERE expires_at <= now();
```

**What cleans what (existing jobs; none is to be changed during an incident).**
- Dead letters: `jobs.dead-letter-retention-sweep` deletes by `failed_at` after `DEAD_LETTER_RETENTION_DAYS` (default 30). Many rows
  mean a job is failing repeatedly (`Job exhausted its retry policy and was dead-lettered`;
  `medora_job_runs_total{result="dead_lettered"}`): that is the incident, not the purge.
- Schedule leases: `jobs.schedule-lease-retention-sweep` (7 days).
- Idempotency records: `idempotency.expiry-sweep` (expired rows).
- Link codes: `patients.link-code-purge` (hourly) removes expired unused codes; spent codes stay unless
  `LINK_CODE_SPENT_RETENTION_DAYS` is set, which is **deliberately unset** (owner/DPO decision).
- **Audit partitions: automatic dropping is PAUSED** (ADR-058). `audit.retention-sweep` still creates future partitions and reports
  `wouldHaveDropped`; it drops one only if `AUDIT_PARTITION_DROP_ENABLED` is exactly `true` **and** the database holds an approved
  `audit_logs` delete policy, and a legal hold refuses first. **Never enable it, drop a partition, or `DELETE`/`TRUNCATE` audit data
  during an incident to free space.** The audit ledger is evidence (`INCIDENT_RESPONSE.md` §4.3) and the deletion is irreversible.
  Free space elsewhere or add storage.

**Mitigation.**
- Add disk capacity first (`<platform / hosting console>`) when free space is critically low: reversible, touches no data.
- A replication slot retaining growing WAL: fix the consumer, or drop the slot only with `<on-call DB owner>`. A failing archiver is a
  backup incident (`BACKUP_RESTORE_RUNBOOK.md` §3, §9): page `<backup owner>`.
- Bloat: a manual `VACUUM (VERBOSE, ANALYZE)` of the one named table is safe online. A rewrite (`VACUUM FULL`, pg_repack) locks or
  needs extra space: not during the incident.
- A runaway table caused by a job: fix the job (`<application owner>`). Purging dead letters or link codes by hand is a data change
  outside this runbook and needs `<owner / approver>`, and a count first.

**Escalation.** `<on-call DB owner>`; `<platform / hosting contact>` for capacity; `<owner / approver>` before any delete.

**Recovery.** Free space back under the threshold with margin; autovacuum progressing; no inactive slot holding WAL.

**Verification.** The size queries show the expected shape; `rows_in_default_partition` is 0 (otherwise a partition is missing: see
the partition checks in `preflight.sql` and `BACKUP_RESTORE_RUNBOOK.md` §9); the next `audit.retention-sweep` outcome reports
`dropEnabled=false`; the disk alert clears.

---

## What was verified

Run on PostgreSQL 19.0, 2026-12-09, in database `r5_150` built from `backend/prisma/migrations` at this commit, owner role `medora`
and a restricted runtime role `r5_150_rt`, on a disposable cluster. The database held the migrated schema and no application data, so
the queries were checked for syntax, object names, privileges and result shape (usually zero rows), **not** for diagnostic value in a
real incident. Specifically:

- All 29 `sql` blocks ran to completion as the owner role (`ON_ERROR_STOP`), the `:'runtime_role'` block with `-v runtime_role=r5_150_rt`.
- The role-fact blocks of runbook 5 also ran as the restricted runtime role (`rolsuper` and `rolbypassrls` false, 0 owned tables). The two
  `app_rls_private.context_key` blocks are owner-only, as stated: the runtime role gets `permission denied for schema app_rls_private`.
- The lock blocks (runbook 3) were checked against a real conflict: one session holding `ACCESS EXCLUSIVE` on a scratch table and one waiting
  for it appeared in the blocked-sessions, blockers, relations and "waiting on a lock" queries; an advisory lock appeared in the
  advisory-lock query. `pg_cancel_backend` and `pg_terminate_backend` were run against those throwaway sessions only (both returned true and
  the sessions ended); the scratch table was dropped.
- The role-level time zone query lists role settings cluster-wide, so on the shared disposable cluster it showed other test roles; on a
  dedicated server it lists only that server's overrides.
- Not verified: any behaviour of the application, the metrics endpoint or the health endpoint (the names were taken from `backend/src`), the
  `sql-mitigation` block as written, PgBouncer, replication slots or archiving with real data (those views returned no rows on the
  disposable cluster), and every threshold or role named in angle brackets.
