# Alerts: what is watched, the limits and what to do

> **PROPOSED, not connected to anything.** Medora has no monitoring backend, no dashboard and no route to a person (#114, #150).
> This page and the files it names are ready to be used by one. Limits marked **agree** need a decision.

| File | What it does |
|---|---|
| [`backend/prisma/ops/health-check.sql`](../../backend/prisma/ops/health-check.sql) | Read-only check of the database server, for a schedule. Exits 3 on an alert |
| [`alerts/medora.rules.yml`](alerts/medora.rules.yml) | Prometheus rules for the metrics that the API already has |
| [`alerts/medora.rules.test.yml`](alerts/medora.rules.test.yml) | Their synthetic tests |

## 1. What exists, and who sees what

One source per signal, so nothing is collected twice.

| Service | Signal that exists today | Alert here |
|---|---|---|
| API | `/api/v1/health`, `/api/v1/ready`; `up`, `medora_process_*`, `medora_http_*` | Down, missing, restarting. Error rate and latency: **agree** |
| Database, from the API | `medora_db_pool_*`; `db` in `/ready` | Pool exhausted |
| Database server | `health-check.sql` | Section 2 |
| Redis | `redis` in `/ready`; `medora_rate_limit_backend` | Rate-limit fallback |
| Background jobs | `medora_job_runs_total`, `medora_job_last_duration_seconds`; `GET /administration/jobs` | Dead letter. **No metric for queue length** |
| Notifications | Log events only (`SERVICE_INCIDENTS.md` runbook 2) | None: watch the log for `notification-outbox-critical-dead-letter` and `notification-email-critical-given-up` |
| File storage, mail | `storage` and `mail` in `/ready` | None of their own: they make `/ready` answer 503 |
| Virus scanner | One log line | None |
| AI | `medora_ai_gateway_*` | Circuit open. Silent while no provider is connected |
| Backup | `pg_stat_archiver`; on the staging server the age of the newest file (`staging.sh health`) | Section 2 |
| Web and patient apps | None in this repository | None |

Metrics hold route names, job names and counts. They hold no patient, user, address or free text. `health-check.sql` prints counts, ages, sizes,
process ids and migration names, and never query text; a test proves this for a session that holds text.

## 2. Database alerts (`health-check.sql`)

Run it every five minutes as the owner, with `pg_monitor` granted to that role. The limits come from
[`BACKUP_RESTORE_RUNBOOK.md`](../multi-hospital/BACKUP_RESTORE_RUNBOOK.md) section 9 and can be changed with `-v`.

| Name | Alerts when | Why | What to do |
|---|---|---|---|
| `connections` | Over 80% of the connections that ordinary roles may use | New requests are refused at 100% | [Database runbook 2](DATABASE_INCIDENTS.md#2-connection-pool-exhaustion--503-storm) |
| `idle_in_transaction` | A session is idle in a transaction for over 60 s | It keeps its locks and stops cleaning. The API's role is cut off at 60 s, so this is a person or another tool | [Runbook 3](DATABASE_INCIDENTS.md#3-lock-contention-and-long-running-queries) |
| `lock_wait` | A session waits for a lock for over 30 s | Requests give up long before that; a migration may be blocking | [Runbook 3](DATABASE_INCIDENTS.md#3-lock-contention-and-long-running-queries) |
| `xid_age` | Over 1.5 billion | The server stops accepting writes near 2.1 billion | Database lead at once: find what stops the freeze, usually an old transaction or replication slot |
| `wal_archive` | The last archive attempt failed | Point-in-time recovery stops there, and the disk fills | [Runbook 7](DATABASE_INCIDENTS.md#7-disk-and-storage-growth), [Service runbook 4](SERVICE_INCIDENTS.md#4-failed-backup-or-restore) |
| `audit_partition` | This month or the next has no partition | Audit rows would go into the default partition | Read the last run of `audit.retention-sweep`; then `SELECT public.create_audit_events_partition('<first day of the month>')` as the owner, in UTC |
| `audit_default_partition` | It holds a row | A partition was missing when it was written. Such a month cannot be created until the rows are moved | Database lead |
| `migration` | One started over 15 minutes ago and did not finish | The schema can be half changed | [Runbook 4](DATABASE_INCIDENTS.md#4-failed-or-half-applied-migration-during-a-deploy) |

`WARN` lines do not change the exit status, but somebody must look: `sessions` (the role lacks `pg_monitor`) and `wal_archive` (the archive is on
and has never stored a file: normal only on a new or idle server; run `SELECT pg_switch_wal()` as a superuser and check again).

`INFO` lines (size, deadlocks, cache hits, replicas, oldest transaction) have no limit. Keep them, and compare over time.
Disk space, processor and memory cannot be read with SQL: they come from the host or the provider.

## 3. API alerts (`medora.rules.yml`)

Scrape **each instance**, with `METRICS_TOKEN`, as job `medora-api`. Prometheus renames our own `job` label to `exported_job`.

| Alert | Level | When |
|---|---|---|
| `MedoraApiDown` | urgent | An instance has not answered for 2 minutes |
| `MedoraApiMissing` | urgent | No instance has been scraped for 5 minutes. Without it, silence would look healthy |
| `MedoraApiRestarting` | urgent | Three restarts in 15 minutes. A deployment restarts once |
| `MedoraDatabasePoolExhausted` | urgent | Requests wait and no connection is free, for 2 minutes |
| `MedoraRateLimitUnavailable` | urgent | Nothing can count requests: protected routes answer 503 |
| `MedoraRateLimitFallback` | check | Limits have been counted in memory for 5 minutes |
| `MedoraJobDeadLettered` | check | A job used up its retries |
| `MedoraAiCircuitOpen` | check | AI calls have been failing fast for 5 minutes |

`urgent` means that users are affected now; `check` means that someone should look the same day. These are not the severities of an incident:
the owner has not defined those yet.

```bash
cd docs/runbooks/alerts
docker run --rm -v "$PWD:/r:ro" -w /r --entrypoint promtool prom/prometheus test rules medora.rules.test.yml
```

## 4. Still to decide or build

| What | Who |
|---|---|
| The monitoring system, its region and its cost | Owner, DevOps |
| Who receives an `urgent` alert, and at night | Owner |
| An owner for each service in section 1 | Owner |
| Limits for error rate and latency, after a week of real staging traffic | DevOps, Backend |
| How long logs and metrics are kept, and who may read them | Privacy owner, Security |
| Dashboards | DevOps, once the system is chosen |
| One exercise in staging: stop Redis, hold a lock, fail a backup; note when a person knew | DevOps |
