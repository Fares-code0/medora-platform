# #235: production readiness, staging assessment, deployment and rollback plan, decisions (2026-12-12)

> **Nothing here was run against staging or production, and no infrastructure was changed.** All findings in §1
> come from the repository and the GitHub API, read-only. Local evidence is in
> `audit-reports/issue-235-runs/02-local-rehearsal.md` and `02b-local-rehearsal-latest-main.md`.

## 1. Production database configuration: what can be determined (read-only)

| Item | Finding | Source |
|---|---|---|
| Does a production database exist? | **No evidence that one exists.** | See the rows below |
| Backend hosting | **None configured.** There is a `backend/Dockerfile` (`node:20-alpine`, `CMD node dist/main.js`), but no host, provider, IaC, compose or platform file for a deployed backend | repository tree |
| Repository deployment configuration | **None.** 0 GitHub environments, 0 deployments, 0 secrets, 0 variables. The workflows are `ci.yml` and `perf-nightly.yml` only | GitHub API |
| The only live deployment | The **frontend demo on Vercel**: `buildCommand: npm run build:demo` and `VITE_ENABLE_MOCKS=true`. It "runs entirely on the in-browser mock backend and calls no API at all" | `frontend/vercel.json`, `frontend/DEPLOYMENT.md` |
| Production procedure status | "Running it in production needs the owner's authorization and a production environment, **neither of which this repository has**" | `backend/docs/PRODUCTION_SETUP.md` |
| Staging | "No staging environment exists" (#149 open) | `backend/docs/ROLLBACK_PROCEDURE.md` |
| PostgreSQL version | **Undetermined for production.** The code is proven on **19** (CI backend job, pinned by digest; local rehearsal) and **16** (CI runtime-role and image jobs). `docker-compose.yml` uses 19 | `.github/workflows/ci.yml`, records 01 and 02 |
| Owner role | **Undetermined.** The convention is `medora` (the owner and migration role) | `docs/multi-hospital/DATABASE_ROLES.md` §1 |
| Runtime role | **Undetermined.** The convention is `medora_app`, provisioned by `provision-runtime-role.sql`: `NOSUPERUSER NOBYPASSRLS NOINHERIT` | `DATABASE_ROLES.md` §1 |

**Conclusion.** As far as the repository and its GitHub configuration show, there is **no deployed backend and no
production database**. Only you can confirm that (decision **D1**). The two possible answers lead to different
plans:

- **A. No production database exists yet.** The first production database will be created by `db:deploy` on an
  empty database. That is exactly the **fresh deploy CI runs and verifies on every push** (record 01, on 19 and 16).
  The upgrade-specific risks of #84, #85 and #86 do not arise:
  - forged pre-existing rows;
  - lab orders without a hospital;
  - lock time on large tables;
  - a partial upgrade.

  A restored-copy rehearsal is **impossible**, because there is no data to restore, and also **unnecessary**. What
  remains for #235 is the **go-live verification**: run the runner `post` and the smoke test on the new database,
  then fill in record 05.
- **B. A production database exists.** Records 03 and 05 apply in full (§3 and §4).

## 2. Staging: is it necessary for #235?

| Option | What it proves | What it misses | Cost and risk |
|---|---|---|---|
| **S1. Create staging (#149) and run record 04 there** | The full stack with real configuration: boot checks with `APP_ENV=staging`, secrets, Redis, S3, ClamAV, SMTP, the network, and the migrations on staging data | Real data volumes and real data shapes, unless staging is loaded from a restored copy | New infrastructure to build, secure and pay for. Staging data must not be real PHI unless it has production-grade controls |
| **S2. Rely on the restored-copy rehearsal (record 03), with a decision recorded in record 04** | The migrations, pre-apply checks, post-apply checks and timing on **real** data, inside the production boundary | Application infrastructure configuration. The smoke test on the copy needs the app pointed at it, which is still inside the boundary | No new long-lived environment. The copy is destroyed after the run |
| S3. Neither | Only CI and the local rehearsal | Real data and real configuration | Not recommended for an upgrade of a database that holds data |

**Recommendation.** For **#235's database scope**:
- **Case B** (a production database exists): **S2 is sufficient**. Record the decision in record 04.
- **Case A** (none exists): S2 is impossible and unnecessary, because the deploy is a fresh one. Record that in record 04 instead.

**Staging is still recommended before go-live (#149)**, but for reasons outside #235: the infrastructure and configuration items in the S1 row. It should not block #235.

## 3. Restored-production-copy rehearsal (record 03): exact execution checklist

Only for case B. The operator works **inside the production boundary**: same account, network and access controls.
Every command is copy-paste ready. Replace `<…>` placeholders only.

```bash
# 0. Variables (inside the boundary; never paste these into a ticket)
export COPY_URL='postgresql://<owner>@<isolated-copy-host>:5432/<db>'   # owner on the COPY, never production
export RUNTIME_ROLE='<runtime role name>' OWNER_ROLE='<owner role name>'
git -C medora-platform checkout <release commit, >= 86f20930> && cd medora-platform/backend && npm ci

# 1. Restore the latest backup into the isolated instance (runbook section 5), then post-restore checks (section 6)
pg_restore --no-owner --role="$OWNER_ROLE" -d "$COPY_URL" <backup.dump>      # or provider snapshot restore
# 2. Runtime role as production has it
sed -e "s/__RUNTIME_ROLE__/$RUNTIME_ROLE/g" -e "s/__OWNER_ROLE__/$OWNER_ROLE/g" prisma/roles/provision-runtime-role.sql \
  | psql "$COPY_URL" -v ON_ERROR_STOP=1
# 3. Ledger + pre-apply checks (read-only)
OWNER_URL="$COPY_URL" bash prisma/roles/verify-patient-scope-deploy.sh pre | tee copy-pre.txt
DATABASE_URL="$COPY_URL" npx prisma migrate status | tee copy-status-before.txt
# 4. Timed deploy (this is the measurement for the window)
time (PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' DATABASE_URL="$COPY_URL" npm run db:deploy) 2>&1 | tee copy-deploy.txt
psql "$COPY_URL" -XAt -c "select migration_name, round(extract(epoch from finished_at-started_at)*1000) as ms
  from _prisma_migrations where started_at > now() - interval '1 day' order by ms desc limit 10" | tee copy-timings.txt
# 5. Re-provision the runtime role, then the post-apply checks (read-only)
sed -e "s/__RUNTIME_ROLE__/$RUNTIME_ROLE/g" -e "s/__OWNER_ROLE__/$OWNER_ROLE/g" prisma/roles/provision-runtime-role.sql \
  | psql "$COPY_URL" -v ON_ERROR_STOP=1
OWNER_URL="$COPY_URL" bash prisma/roles/verify-patient-scope-deploy.sh post | tee copy-post.txt
DATABASE_URL="$COPY_URL" npx prisma migrate status | tee copy-status-after.txt
# 6. Smoke test: the app connected as $RUNTIME_ROLE to the copy, test accounts only (section 6)
# 7. Destroy the instance and its volume
```

**Expected results.** These come from the local rehearsal on a pre-#85 database (record 02b):

| Step | Expected |
|---|---|
| 3: `pre` | The ledger has no FAILED or unfinished rows. These checks **PASS**: #85, #86, soft-delete partial uniques, queue ticket. These are **SKIPPED with a reason**: #84 and GHP, which validate the state right before their own migration. A database that is already past #85 runs #84 and GHP instead (they PASS on the pre-GHP state, record 02b). **Any FAIL means stop and report.** |
| 3: counts | Expected **0**:<ul><li>forged-looking reschedule requests;</li><li>live-row duplicate key groups;</li><li>queue groups that would collide;</li><li>PR-68 duplicates.</li></ul>Expected **reviewed, not necessarily 0**:<ul><li>`lab_orders` rows with no hospital, which become hidden from patients;</li><li>soft-deleted rows that stop blocking their key;</li><li>legacy queue rows;</li><li>the number of admin or reception accounts that lose clinical access (GHP).</li></ul> |
| 4: deploy | "All migrations have been successfully applied", with a duration. Locally on small data, 48 migrations took 10.9 s. The slowest single migration was 1.3 s; #84 took 198 ms (record 02b) |
| 5: `post` | `PASS #84 #85 #86 post-apply` and `PASS R-02 post-apply`; `migrate status` up to date |
| 6: smoke | Every row in §6 passes |

**What leaves the boundary:** only `copy-*.txt` and the smoke-test table, attached to record 03. These outputs hold
catalog facts and counts only. The one exception is the PR-68 check, which prints internal UUIDs of duplicate
slots; it is SKIPPED on any database where that migration is already applied.

## 4. Production deployment plan (record 05)

### 4.1 Roles

| Role | Responsibility | Named by |
|---|---|---|
| Approver | Approves the window and the go / no-go, and decides on rollback | you (**D5**) |
| Operator | Runs every command; owner-role credentials | you |
| Rollback owner | Restores or rolls back; must be present for the whole window | you |
| Observer (optional) | Watches the error rate and 503s | you |

### 4.2 Backup verification (before the window)

1. Take a fresh backup (runbook §2 `pg_dump -Fc` plus a checksum, or a §3 base backup / PITR). Use a `pg_dump` of the same major version or newer.
2. **Restore it** into an isolated instance. Run the §6 post-restore checks: row counts and fingerprints against the source. Record the restore duration. It must fit the RTO (≤ 4 h, runbook).
3. Note the **PITR target**: the time just before the deploy starts. Confirm WAL archiving is current.
4. No verified restore means **no deploy**.

### 4.3 Migration order

`prisma migrate deploy` applies every pending migration **in name order**. Each file runs as one transaction,
except `20261205160000` (`CONCURRENTLY`, standalone). A failure stops the run with nothing partial left behind.
From a pre-#85 database, these 48 are pending. The ones that matter for the window are bold.

| Order | Migrations | Locking and data |
|---|---|---|
| 1–2 | **`20261204130000` #85 write policies**, **`20261204140000` #85 cancel attribution** | policies only; brief ACCESS EXCLUSIVE per table; no data change |
| 3 | `20261204150000` one patient-cancel event | unique index built **inside a transaction** (SHARE lock on `appointment_events`: reads continue, event inserts wait), with `lock_timeout` |
| 4–16 | `20261204160000` … `20261205128000` | policies, functions, triggers, small tables; small seed DML |
| 17 | `20261205140000` primary doctor per hospital | in-transaction unique indexes (SHARE on the assignments table). If that table is large, see the migration header for the `CONCURRENTLY` alternative |
| 18–25 | `20261205140100` … `20261205150000` | `NOT VALID` then `VALIDATE` checks (validation scans, with weaker locks), triggers, small DML |
| 26 | **`20261205160000` appointments index** | `CREATE INDEX CONCURRENTLY`, outside a transaction. A failure leaves an INVALID index: `DROP INDEX CONCURRENTLY` it, then `migrate resolve --rolled-back` and redeploy |
| 27–31 | `20261205190000` signed tenant context … `20261205194000` | policies and functions. **The application build must match from here on**: signed tenant context (`DATABASE_TENANT_CONTEXT`, `DATABASE_CONTEXT_KEY`) |
| 32–34 | `20261206100000` GHP, `20261206101000`, `20261206102000` | policies. **GHP pre-apply check** belongs right before 32 |
| 35–42 | `20261206150000` retention framework … `20261206170000` | small-table DDL and DML, triggers |
| 43 | **`20261208100000` #84 patient read deny** | policies; locks its tables up front with `lock_timeout = 5s` |
| 44 | **`20261208110000` #86 reschedule guards** | trigger and policy; no data change |
| 45 | **`20261212100000` soft-delete partial uniques** | DROP and CREATE of 5 unique indexes, **ACCESS EXCLUSIVE** on `patient_allergies`, `patient_insurance` and `record_treatment_plan_items` for the build; `lock_timeout = 5s` |
| 46 | **`20261212110000` queue ticket per hospital day** | **ACCESS EXCLUSIVE** on `queue_entries`, a `service_day` **backfill** of every row, and an index |
| 47 | **`20261212120000` messages index** | in-transaction `CREATE INDEX` (SHARE on `messages`: inserts wait). For a large `messages` table, pre-build it with `CREATE INDEX CONCURRENTLY IF NOT EXISTS "messages_author_id_sent_at_idx" …` before the window (migration header) |

### 4.4 Window

- **Duration** = the record 03 timing × 2, at the lowest-traffic hour.
  - In case A (a fresh database), the duration is seconds and there is no user traffic.
- **Application during the window:** either stop writes (maintenance mode, `MAINTENANCE_MODE`), or accept that writers to the locked tables wait. Migrations 45–47 lock patient-facing tables.
- **Order:**
  1. migrations;
  2. re-provision the runtime role;
  3. the matching application build;
  4. runner `post`;
  5. smoke test.

  The old application build must not run against the new schema longer than necessary. From migration 27 onward it needs the signed tenant context.

### 4.5 Post-deployment checks

1. `verify-patient-scope-deploy.sh post`: `PASS` for both checks, and no FAILED or unfinished ledger row.
2. `prisma migrate status`: up to date. Optionally `npm run db:check` against a shadow database: no difference.
3. The application boots. Its runtime-role boot check refuses a superuser, `BYPASSRLS` or an owner connection.
4. Smoke test (§6).
5. Error rate, 5xx and 503 `service_unavailable` show no rise for 1 h. No new RLS denials (`42501`) in the logs.

### 4.6 Rollback

| Situation | Action | Who decides |
|---|---|---|
| A migration fails during `db:deploy` | It is atomic, and later deploys are blocked with P3009. Fix the cause, run `prisma migrate resolve --rolled-back <name>`, redeploy. For `20261205160000`, drop the INVALID index first. **Rehearsed locally** (record 02) | operator, within the window |
| `post` or the smoke test fails, and no data was harmed | **Stop.** Keep the application in maintenance mode. Either roll forward with a fix, or ship the relevant `prisma/rollbacks/*.down.sql` **as a new migration** (`DATABASE_ROLES.md` §5 step 8). A rollback of #84, #85 or #86 **reopens patient paths** | **you** |
| Data harmed, or the schema is unusable | Restore the backup or PITR target (runbook §5), then redeploy the previous application build | **you** and the rollback owner |
| Lock timeouts (`55P03`) during the deploy | The migration aborted cleanly. Wait for or terminate the blocking session, then redeploy | operator |

## 5. Decisions that need you

**Owner decision, 2026-12-12: no production infrastructure at this stage.** No production database will be created,
no backend deployed, and no migration applied to any production environment until the whole application has passed
integration testing and staging validation. The sequence is: development → database and backend integration →
frontend and patient-app integration → full-system testing → staging → security and acceptance testing →
production → go-live. 
That settles **D1** for this phase (no production database exists, and none will be created now) and defers
D2–D8 to the staging and production phases. **D9:** #235 stays open.

Each decision is separate. **R** is my recommendation.

### D1. Does a production database exist, and which is it?
- **R:** Confirm that **no production database exists** (case A, which is what the repository shows).
  - Then #235's production verification becomes the **go-live verification**: runner `post`, smoke test and record 05, on the first production database.
  - Records 03 and 04 are completed as "not applicable: fresh database".
- **Alternative:** Name the production database: host and provider, PostgreSQL version, owner role, runtime role, operator. Case B then applies in full.
- **Risk if wrong:** Treating an existing database as fresh would skip the upgrade checks on real data.
- **Consequence:** D3 and D4 only apply in case B.

### D2. Staging
- **R (case B):** Rely on the restored copy (S2) for #235, and record the decision in record 04. Create staging under #149 before go-live, for infrastructure reasons.
- **R (case A):** Record in record 04 that #235's database verification needs no staging. Staging is still recommended before go-live (#149).
- **Alternative:** Create staging now and run record 04 there.
- **Risk of S2:** It does not test application infrastructure configuration.
- **Risk of creating staging:** Cost and a new attack surface. Real data must not go into it without production-grade controls.
- **Consequence:** S1 adds a full environment to build and operate before #235 can close.

### D3. Restored-copy rehearsal (case B only)
- **R:** Approve it, inside the production boundary (§3), with a named operator. Only the runner output and timings leave.
- **Alternative:** Skip it, and rely on the read-only `pre` run against production (D4) plus a conservative window.
- **Risk of skipping:** The real deploy duration and lock behaviour are unknown, and the deploy itself is first tried in production.
- **Consequence of approving:** A temporary instance and a backup restore. These also prove the backup restores (§4.2).

### D4. Read-only `pre` run directly against production (case B only)
- **R:** Approve one run of `verify-patient-scope-deploy.sh pre` by the operator, as step 1 of the window. The session is forced read-only, with a 60 s statement timeout and a 5 s lock timeout.
- **Alternative:** Run it only on the restored copy.
- **Risk:** Minimal: catalog reads and counts. A slow count could add load, which the 60 s statement timeout bounds.
- **Consequence:** It confirms that production matches the copy right before the deploy.

### D5. Window, operator, rollback owner
- **R:** A low-traffic window of 2 × the measured duration (§4.4), with maintenance mode on for migrations 45–47. Name the operator and the rollback owner.
- **Alternatives:**
  - No maintenance mode: writers wait on locks.
  - Pre-build the messages index concurrently before the window.
- **Risk:** Lock waits for users. `lock_timeout` turns them into a clean failure and a retry.
- **Consequence:** These are fields in record 05.

### D6. Backup method
- **R:** A §3 base backup with PITR if WAL archiving exists. Otherwise a §2 `pg_dump -Fc`. Either way, **restored and verified** before the window.
- **Alternative:** A provider snapshot.
- **Risk:** An unverified backup is no rollback.
- **Consequence:** The restore duration must fit the RTO (≤ 4 h).

### D7. Rollback policy for a failed boundary
- **R:** Prefer a **roll-forward fix**, or a **restore**. Use the `*.down.sql` rollback files only as an emergency, with your approval, because they reopen patient paths.
- **Alternative:** Pre-approve the rollback files for the operator.
- **Risk of pre-approving:** A patient-data exposure path is re-opened without your review.
- **Consequence:** The rollback owner has to reach you during the window.

### D8. Production PostgreSQL major version
- **R:** **19**, matching the pinned CI backend job, the local rehearsal and `docker-compose.yml`. Settle #267 (the runtime-role and image jobs still run 16) in the same decision.
- **Alternative:** 16, which is also proven in CI, but older.
- **Risk:** A version not covered by CI.
- **Consequence:** It sets the pinned images in CI (#267, which needs CI authorization).

### D9. When #235 closes
- **R:** Keep it **open** until record 05 is complete. In case A, that is the go-live run.
- **Alternative:** Move the go-live run into a go-live checklist issue, and close #235 once records 03 and 04 are formally marked not applicable.
- **Risk of the alternative:** The verification could be lost from view.
- **Consequence:** #235 may stay open until go-live.
