# Service incident runbooks

> **DRAFT — not exercised; a non-production exercise is still required (#150).**
> Written 2026-12-30 from the code and documents on `main` (`c60ebbcc`). No step has been rehearsed
> against a deployed environment. Every placeholder in angle brackets (`<on-call engineer>`,
> `<api base URL>`) is for the operating team to fill in; no name, channel, host, severity or
> production value is chosen here.

**Scope.** The part of #150 that [`DATABASE_INCIDENTS.md`](DATABASE_INCIDENTS.md) leaves out: API or service
outage, queue backlog and dead letters, AI-provider outage, and a failed backup or restore.

## Read these instead of repeating them

| Need | Where |
|---|---|
| Any database cause (unreachable, pool, locks, migration, boot refusal, RLS, disk) | [`DATABASE_INCIDENTS.md`](DATABASE_INCIDENTS.md) |
| Suspected data exposure, leaked secret, evidence preservation, proposed severities | [`backend/docs/INCIDENT_RESPONSE.md`](../../backend/docs/INCIDENT_RESPONSE.md) §§1-4 |
| Rolling back an application release | [`backend/docs/ROLLBACK_PROCEDURE.md`](../../backend/docs/ROLLBACK_PROCEDURE.md) §§1-3 |
| Backup, PITR, restore, restore drill | [`docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`](../multi-hospital/BACKUP_RESTORE_RUNBOOK.md) §§2-6, 10 |
| Job topology, BullMQ behaviour, which jobs are safe to run twice | [`backend/docs/PRODUCTION_SETUP.md`](../../backend/docs/PRODUCTION_SETUP.md) §3 |
| Notification events that failed: guarantee, inspect, requeue | [`backend/docs/NOTIFICATION_OUTBOX.md`](../../backend/docs/NOTIFICATION_OUTBOX.md) |
| Rate limiting while Redis is down | [`backend/docs/RATE_LIMITING_RUNBOOK.md`](../../backend/docs/RATE_LIMITING_RUNBOOK.md) §3 |

## 0. Before you start

1. Name one incident lead and keep a written UTC timeline (`INCIDENT_RESPONSE.md` §1). Severity: `<owner to define>`.
2. Copy the logs to `<log store>` before restarting anything: the API writes them to standard output only.
3. In tickets and chat use the request id, job name and dead-letter id. Never paste patient data, message
   text, tokens or raw log dumps.

**No alert, dashboard or tracing is connected** (#150). Proposed alert rules are in [`ALERTS.md`](ALERTS.md). An incident is noticed by a user report,
a `/ready` probe, a manual read of `/metrics`, or the log.

The checks below use these commands. `/metrics` and the job counters describe **one instance**: query each one.

```bash
curl -sS -i "<api base URL>/api/v1/health"    # always 200; read data.status and data.services
curl -sS -i "<api base URL>/api/v1/ready"     # 200, or 503 whose `detail` names the failing services
curl -sS -H "Authorization: Bearer $METRICS_TOKEN" "<api base URL>/api/v1/metrics"   # 404 when METRICS_TOKEN is unset
curl -sS -H "Authorization: Bearer $ADMIN_TOKEN" "<api base URL>/api/v1/administration/jobs"
curl -sS -H "Authorization: Bearer $ADMIN_TOKEN" "<api base URL>/api/v1/administration/jobs/dead-letters"
```

`$ADMIN_TOKEN` is the access token of a signed-in platform administrator (role `admin`; a Hospital Admin gets 403).

---

## 1. API or service outage

**Symptom.** Clients cannot connect, most requests answer 5xx, or `/ready` answers 503.

**Checks (in order).**

1. **Does the process answer?** `/health` answers 200 even when a dependency is down. No answer means the process,
   the proxy or the network (`<hosting console>`).
2. **Is it a crash loop?** Look for these log lines:

   | Line | Meaning |
   |---|---|
   | `Invalid environment configuration:` followed by variable names | A setting is missing or refused. Fix it in the secret store. |
   | `Process crashed: the application failed to boot` | The cause is in the same line (`err`). Database safety checks: `DATABASE_INCIDENTS.md` runbook 5. |
   | `Process crashed: uncaughtException` / `Process crashed: unhandledRejection` | A defect stopped a running process. |
   | `Medora API listening on :<port>/api/v1 [<environment>]` | Boot finished. |

3. **Is a dependency down?** Read `detail` on `/ready`:

   | Service | Effect today | Log line |
   |---|---|---|
   | `db` | Nearly every request fails: `DATABASE_INCIDENTS.md` runbooks 1-2 | `Database health check failed` |
   | `redis` | Permission checks fall back to the database; rate limits fall back to memory; with `JOBS_DRIVER=bullmq` jobs stop (runbook 2) | `Redis unreachable from the health probe` (once per outage) |
   | `storage` | Uploads and downloads fail | `Object storage health check failed` |
   | `mail` | Verification, reset and notification emails do not leave | `Mail relay health check failed`, `Mail delivery failed` |

   **Any one of the four makes `/ready` 503 on every instance**, even if the rest of the API works, and the image's
   `HEALTHCHECK` calls `/ready`. So a mail outage can take healthy instances out of rotation. `storage` and `mail`
   results are cached for 15 s. The malware scanner is not in `/health`: when it fails, files stay undownloadable and
   the log says `Could not scan a stored file; it stays unscanned and undownloadable`.
4. **One route or all?** Compare `medora_http_requests_total{status_class="5xx"}` by `route`, and
   `medora_http_request_duration_seconds`. Take the `ref` from a failing 5xx body and find that request in the log
   (`req.id`; the error line is `Unhandled exception`).
5. **What changed?** The last release, migration, setting or certificate (`<change calendar>`).

**Safe actions.**
- Restore the failed dependency. The clients reconnect; the API does not need a restart.
- A bad release: roll the image back (`ROLLBACK_PROCEDURE.md` §3) after checking that its migrations allow it (§§1-2).
- One stuck instance: save its logs, then restart that instance only.

**Do not**
- restart every instance at once or in a loop; a restart does not fix a dependency;
- weaken a boot check, change `APP_ENV`, or use the database owner in `DATABASE_URL` to get the API up;
- flush Redis: with BullMQ it also holds the queue and its schedules;
- run `db:deploy` as part of an application rollback.

**Escalate.** `<on-call engineer>` at once when `/health` does not answer or `db` is down; `<hosting contact>` for the
platform, Redis, storage or mail relay; `<security owner>` if the cause may be an attack (`INCIDENT_RESPONSE.md`).

**Recovered when** `/ready` is 200 on every instance, the 5xx count stops rising, no new crash line appears, and a
sign-in and one ordinary read work with a test account. Then check runbook 2 for work that failed meanwhile.

---

## 2. Queue backlog and dead letters

There are two separate records. Check both.

- **Job dead letters:** a background job that used up its retries. Stored in PostgreSQL, the same on every instance.
- **Notification events:** rows in `domain_events` that failed five times. They are **not** in the job dead-letter
  list and have no API or screen (`NOTIFICATION_OUTBOX.md`).

**Symptom.** Notifications, scans or sweeps are late or missing; dead letters appear; or one of these log lines:
`Job attempt failed`, `Job exhausted its retry policy and was dead-lettered`,
`Job exhausted its retry policy but its dead letter could not be stored`, `The job broker reported an error`,
`The job broker did not answer at boot; the API continues without schedules until it does`,
`Notification event dead-lettered after its maximum attempts`, `Notification email given up after its maximum attempts`,
`CRITICAL notification event dead-lettered: a critical alert was NOT delivered`, or
`CRITICAL notification email given up after its maximum attempts`.

**The `CRITICAL` lines come first.** A critical alert did not reach its recipients, or only as a notice inside Medora.
Tell `<clinical contact>` straight away so that they are informed another way; do not wait for the technical fix. The
`alert` field is `notification-outbox-critical-dead-letter` or `notification-email-critical-given-up`.

**Checks.**

1. `GET /api/v1/administration/jobs`:
   - `enabled` and `scheduler.topology`: `disabled` means this instance fires nothing. Some instance must
     (`PRODUCTION_SETUP.md` §3.1).
   - `queue.status`:

     | Status | `reasons` | Meaning |
     |---|---|---|
     | `not_applicable` | none | Inline driver: there is no queue. Use the job counters. |
     | `unavailable` | `broker_unreachable` | Redis does not answer: runbook 1. |
     | `degraded` | `no_workers` | Nothing consumes the queue. |
     | `degraded` | `backlog` | The oldest waiting job is more than 5 minutes old. |
     | `degraded` | `counts_unavailable` | Redis answers but refuses the counts. |

   - `jobs[]`: `state`, `metrics.lastRunAt`, `metrics.lastError`, `metrics.deadLetterWriteFailures`. A `blocked` job never runs, by design.
2. `/metrics`: `medora_job_runs_total{job,result}` (`started`, `succeeded`, `failed_attempt`, `dead_lettered`) and
   `medora_job_last_duration_seconds{job}`. There is **no** metric for queue depth or notification events.
3. `GET /api/v1/administration/jobs/dead-letters` (newest 100; filter with `?job=<job name>`, add `includeReplayed=true`
   for history). `error` is only a class and code. Search the log for `correlationId` to find the cause.
4. Notification events: `lastOutcome` of `notifications.event-drain` (`deadLettered`, `criticalDeadLettered`), then the
   read-only query in `NOTIFICATION_OUTBOX.md` "Operator runbook".

**Safe actions.**
1. Fix the cause first (database, Redis, mail relay, scanner, or a defect). A scheduled job picks up remaining work on
   its next run, so many dead letters need no replay.
2. If you do not want to wait, run the job once, or replay **one** entry:

   ```bash
   curl -sS -X POST -H "Authorization: Bearer $ADMIN_TOKEN" "<api base URL>/api/v1/administration/jobs/<job name>/run"
   curl -sS -X POST -H "Authorization: Bearer $ADMIN_TOKEN" "<api base URL>/api/v1/administration/jobs/dead-letters/<dead-letter id>/replay"
   ```

   Both are audited. **202 means accepted, not done**: confirm with `medora_job_runs_total` or `lastRunAt`. 404 means
   unknown or already replayed; 409 `job_blocked` means the job cannot run.
3. Send these requests only to an instance with `enabled: true` and, for BullMQ, only while `queue.status` is not
   `unavailable`. With `JOBS_DRIVER=bullmq` and `JOBS_ENABLED=false` the instance answers 202, logs
   `Ignored an enqueue for a job that is not runnable`, runs nothing, and still marks a dead letter as replayed. The inline
   driver does the same if that job is already running (`Skipped a run because the previous one has not finished`).
4. Requeue a failed notification event only as `NOTIFICATION_OUTBOX.md` describes, one id at a time, by
   `<on-call DB owner>`.

**Do not**
- replay everything in a loop, or replay before the cause is fixed;
- requeue a `delivered` notification event: read the [outbox guide](../../backend/docs/NOTIFICATION_OUTBOX.md) first, an older one notifies everyone again;
- delete dead letters or queue keys by hand (dead letters expire after `DEAD_LETTER_RETENTION_DAYS`, default 30);
- set `JOBS_INLINE_SINGLE_INSTANCE=true` on several instances to get past the boot check.

**Escalate.** `<clinical contact>` and `<incident lead>` for a critical notification; `<application owner>` when one job keeps
failing (give the job name and correlation id); `<on-call DB owner>` for any statement on `domain_events`.

**Recovered when** `queue.status` is `ok` (or `not_applicable`), the affected job's `succeeded` count rises, and no new dead
letters appear over several of its intervals.

---

## 3. AI-provider outage

**Today no provider exists.** The only adapter bound is `UnconfiguredAiGateway`, so every generation is refused on every
deployment. Setting `AI_PROVIDER` and `AI_API_KEY` does **not** change that: an adapter must be written and approved first
(#73). `/health` always reports `ai: unconfigured`, which does not affect `/ready`.

| Assistant | What a send does today |
|---|---|
| Clinician, `POST /api/v1/ai/conversations/{id}/messages` | 200 event stream ending in `done` with `status: "error"` and `The AI assistant is not configured`. The question and the failed answer are stored. Counted in `medora_ai_gateway_requests_total{outcome="unconfigured"}`. |
| Patient, `POST /api/v1/me/ai/conversations/{id}/messages` | 503 `service_unavailable`; nothing is stored. It does not reach the gateway metrics, but it does count as a 5xx on that route. A message that matches the red-flag check still gets the fixed emergency answer. |

These answers are the expected state, **not an incident**. The rest of the API does not depend on AI.

**After a provider is connected** (this path has only been tested with a fake gateway):

**Symptom.** Answers fail or stop part-way, while the rest of the API works.

**Checks.**
1. `medora_ai_gateway_requests_total{outcome}`: `timeout`, `unavailable`, `rate_limited_upstream`, `invalid_response`,
   `circuit_open`. Also `medora_ai_gateway_retries_total{kind}`.
2. `medora_ai_gateway_circuit_state{state="open"}` is 1, or the log says `AI gateway circuit opened; failing fast for <n> ms`.
   The breaker is per instance.
3. Log entries with `event: ai.generation`: `outcome`, `errorCode` (`ai_timeout`, `ai_unavailable`, ...) and `durationMs`. They
   hold no message text.
4. `<provider status page>`, quota and key expiry.

**Safe actions.** Usually none: the breaker stops calls and tries again by itself after `AI_GATEWAY_BREAKER_COOLDOWN_MS`
(default 30 s). Tell users that the assistant is unavailable and that the rest of the system works. There is no
AI on/off switch; removing the provider needs a configuration change or a release by `<application owner>`.

**Do not**
- bind a fake or canned answer, or another provider, to restore service: provider use needs approval (#73);
- raise the timeouts or retries during an outage;
- copy prompts or answers into a ticket or send them to the provider's support: they can contain patient data.

**Escalate.** `<application owner>`; `<provider contact>` once one exists; `<security owner>` if a key may have leaked;
`<clinical contact>` and `<privacy owner>` if answers were wrong, unsafe or showed another person's data. That is not an
outage: follow `INCIDENT_RESPONSE.md`.

**Recovered when** `success` outcomes rise and the circuit state is `closed` on every instance.

---

## 4. Failed backup or restore

**Today the application takes no backup and no backup pipeline exists** (`ROLLBACK_PROCEDURE.md` §4).
`platform-settings.backup-run` is registered but `blocked`; `POST /api/v1/platform-settings/backups` and
`POST /api/v1/platform-settings/backups/{id}/restore` answer 501 `not_implemented`. **An empty or old list from
`GET /api/v1/platform-settings/backups` says nothing about real backups, and nothing in Medora reports a failed one.** Backups
are whatever `<backup owner>` has set up on `<database platform>`. If nobody can show one, treat it as "no backup".

### 4.1 A backup failed or is missing

**Symptom.** `pg_dump` exited non-zero, the platform reports a failed snapshot, the newest backup is older than
`<agreed interval>`, or WAL archiving fails.

**Checks.**
1. When was the last **good** backup, and has it ever been restored? Write both down: this is the current possible data loss.
2. The error text: disk space, credentials, TLS (`PRODUCTION_SETUP.md` §5), or a client older than the server.
3. Can the archive be read? `pg_restore -l <file>.dump` must list its contents. This does not prove that it restores.
4. For point-in-time recovery: the `pg_stat_archiver` query in `DATABASE_INCIDENTS.md` runbook 7.

**Safe actions.** Fix the cause and take a new logical backup (`BACKUP_RESTORE_RUNBOOK.md` §2). Hold migrations and
destructive data changes until a good one exists. Prove it with a restore into a disposable database (§10).

### 4.2 A restore failed

**Symptom.** `pg_restore` stopped with an error; `restore-drill.sh` exited non-zero (`FAIL: ...` or `DRILL FAILED` in
`drill.log`); or the restored copy fails verification.

**Checks.**
1. Read the first error: `pg_restore.err` in the drill's `OUT` directory. Common causes are a missing role (§4 of the
   backup runbook), an older client, or a session that is not UTC.
2. Fingerprints and `preflight.sql` (§6 of the backup runbook). `catalog-normalised.diff` and `rows.diff` show what
   differs, and `preflight.out` why a preflight failed. `catalog.diff` can list harmless formatting on a good restore.
3. Is `DATA_ENCRYPTION_KEY` for that backup available? Without it the encrypted columns cannot be read.

**Safe actions.** Drop the **new, incomplete** database and restore again into a new name, or try the previous backup. Switch
`DATABASE_URL` only after every check in §6 passes and `<incident lead>` has accepted the recovery point.

**Do not** (both cases)
- restore over the live database, or repair a partial restore in place;
- delete the last good backup, or old WAL, to free space;
- leave out `--exit-on-error`: a restore can otherwise lose a whole table with only a warning;
- insert a row into `backups` by hand: it would claim a recovery point that does not exist;
- put a dump on a laptop, in a ticket or in chat: it holds patient data and the tenant-context signing key.

**Escalate.** `<backup owner>` and `<on-call DB owner>` for any failed backup; `<incident lead>` and `<owner>` at once if the
live database is damaged and no backup restores; `<security owner>` if a backup file may have been exposed
(`INCIDENT_RESPONSE.md` §3.4).

**Recovered when** a new backup exists **and** has been restored and verified in a disposable database. Keep its `drill.log`.

---

## What was verified

Read on 2026-12-30 at `c60ebbcc`: every route, status, error code, metric, setting and log line above was checked against
`backend/src`, `backend/Dockerfile` and `backend/prisma/ops/restore-drill.sh`, and every linked file exists.

**Not verified:** nothing was run. No command was executed against a running API, no outage was simulated, and no backup or
restore was made for this document. The AI section after "a provider is connected" cannot be tested until one exists.
