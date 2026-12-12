# #235: environment-by-environment deployment verification plan (2026-12-12)

> **Status: plan only. Nothing here has been run against a shared, staging or production environment.**
> Each environment run below needs your explicit approval first. Local evidence:
> `audit-reports/2026-12-12-issue-235-local-rehearsal.md`.

## 1. What #235 still needs

| #235 scope item | State |
|---|---|
| Inspect each target environment's migration state | ⏳ no environment reachable (§2) |
| Target environment, window, backup/rollback, explicit approval | ⏳ needs you (§3–§6) |
| Apply the approved migrations there | ⏳ needs approval |
| Verify schema and migration history there | ⏳ runner `post` (§7) |
| RLS/authorization tests as the restricted runtime role | ✅ locally (upgraded and fresh databases); ⏳ smoke test per environment (§7) |
| #84, #85, #86 boundaries | ✅ locally; ⏳ post-apply check per environment |
| #79 matrix and #236 column-level read path | ⛔ blocked (#236) |
| ADR-031 decisions | ⛔ out of scope for this deployment (#88); patient result rows stay denied |
| Evidence recorded | ✅ locally; ⏳ one run record per environment (`TEMPLATE-235-deploy-run.md`) |

## 2. Which environments exist (read-only discovery, 2026-12-12)

| Environment | Found | Can its migration status be inspected now? |
|---|---|---|
| **CI** | `ci.yml` creates a fresh database for every run and deploys every migration | Not needed: every CI run is a clean deploy, and it is green on `main` |
| **Local development** | `backend/docker-compose.yml` (PostgreSQL 19 on port 5432) | **No.** Port 5432 on this machine is out of bounds by your instruction. A developer database is not a deployment target |
| **Staging** | **None exists.** `ROLLBACK_PROCEDURE.md`: "No staging environment exists"; #149 is open | No |
| **Production** | No host, provider or connection documented; **no GitHub environments, deployments, secrets or variables** are configured for the repository (checked via the API: all empty) | No. Needs you to name the environment and grant a read-only path |

So, from here, **no target environment's migration state can be inspected**, not even read-only. The
verification runner (§7) is ready to do it once an operator with access runs it.

## 3. Per-environment plan

The order is the same for every environment. Staging first, if one is created (#149). Production only after
staging (or a restored copy, §5) has passed.

| Step | What | Who | Writes? |
|---|---|---|---|
| 0 | Approval recorded (environment, window, operator, rollback owner) | you | — |
| 1 | `prisma migrate status` (owner) + `verify-patient-scope-deploy.sh pre` | operator | no (read-only session) |
| 2 | Restored-copy rehearsal (§5): runner `pre`, timed `db:deploy`, runner `post`, smoke | operator, inside the boundary | the copy only |
| 3 | Verified backup (§4) | operator | no |
| 4 | Maintenance window opens (§6) | — | — |
| 5 | `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy` (owner) | operator | **yes**: the migrations |
| 6 | Re-run `provision-runtime-role.sql` (also applies #274 / #303 once merged) | operator | yes (grants) |
| 7 | `verify-patient-scope-deploy.sh post` | operator | no |
| 8 | Runtime-role smoke test (§7) | operator | test account only |
| 9 | Record the run (`TEMPLATE-235-deploy-run.md`), attach it to #235 | operator | — |
| — | On any failure in 5–8: §8 | operator + rollback owner | — |

## 4. Backup (before step 5)

The source is `docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`:
- **§2** logical backup: `pg_dump -Fc` with a checksum.
- **§3** physical backup and PITR, if configured.
- **§10** the restore drill.

**Required before the window:**
1. A fresh backup has been **restored and verified**: §6 post-restore checks, with row counts and fingerprints compared.
2. The restore duration is recorded against the RTO.
3. The PITR target time (just before step 5) is noted.

Backups are taken with the same major version or newer `pg_dump` (§13).

## 5. Validating the pre-apply checks on real data without exposing patient information

The checks and the runner read **no patient data**. They print the migration ledger, pass/fail lines, catalog
facts and counts. The only row identifiers ever printed are internal UUIDs of offending rows (PR-68 duplicate
slots). So nothing needs to leave the environment except that output.

| Option | How | Exposure | Recommendation |
|---|---|---|---|
| **A. Restored copy inside the boundary** | Restore the latest production backup into a **temporary, isolated instance** in the same account, network and access controls as production. Do not copy it to a laptop, a shared host or another provider. Then run: the runner `pre`; a timed `db:deploy` (also measures lock time); the runner `post`; the smoke test with a **test account**. Export only the runner output and the timings, then destroy the instance and its volume | None beyond production's own boundary | **Recommended** |
| B. Runner `pre` directly against production | Read-only session (`default_transaction_read_only=on`, 60 s statement timeout, 5 s lock timeout) | None; it reads only catalog data and counts | Acceptable as step 1, **after approval**. It does not test the deploy itself |
| C. Anonymised copy outside the boundary | Masked restore (names, contacts, identifiers, free text) | Masking risk | **Not needed**: the checks need no data outside the boundary |

What the real-data run adds over the local rehearsal:
- the **counts** the checks report:
  - `lab_orders` rows with no hospital, which patient scope stops seeing after #84;
  - forged-looking reschedule requests (#86);
  - PR-68 duplicates;
- the **real duration** of `db:deploy`, which the pending index rebuilds and backfill depend on.

## 6. Deployment window

- **Locally, small data:** the four migrations in scope take 56 ms, 10 ms, 138 ms and 30 ms. The whole 48-migration upgrade from the pre-#85 state took about 9 s. The four only change policies, functions and triggers. They take ACCESS EXCLUSIVE locks briefly (#84 uses `lock_timeout = '5s'` and locks its tables up front).
- **Other pending migrations matter more for the window:**
  - index rebuilds, non-concurrent and inside transactions: `20261212100000` (partial uniques), `20261212120000` (`messages` index);
  - the `queue_entries.service_day` backfill (`20261212110000`);
  - `20261205160000`, which builds an `appointments` index `CONCURRENTLY` on its own.
- **Window = the restored-copy timing (§5 A) × a safety factor (e.g. 2), during low traffic.** Writers to the locked tables wait. With `lock_timeout` a migration fails fast instead of queueing.
- **Deploy and app versions must match:** migrations first, then the matching application build (`PRODUCTION_SETUP.md` §1).

## 7. Verification after the deploy

1. `bash backend/prisma/roles/verify-patient-scope-deploy.sh post` (read-only) must print `PASS` for both post-apply checks, and show the ledger with no failed or unfinished migration.
2. `prisma migrate status`: up to date.
3. Runtime-role smoke test, with **test accounts only** and the application connected as the runtime role:
   - `GET /me/appointments` and `GET /me/appointments/:id` (with events);
   - `GET /me/lab-orders`;
   - a reschedule request: create, withdraw;
   - a patient cancellation;
   - a staff file download;
   - a patient read of a clinical table returns nothing (for example, the patient app's records screen stays empty or shows its placeholder);
   - the app boots, so its runtime-role boot check passed.
4. Error-rate and `service_unavailable` (503) metrics: no rise during the hour after the deploy.

## 8. Rollback and failure recovery (rehearsed locally)

- **A migration fails mid-deploy:**
  1. It is atomic (its own `BEGIN … COMMIT`), and later deploys are blocked with P3009.
  2. Fix the cause.
  3. Run `prisma migrate resolve --rolled-back <name>`, then `db:deploy` again.
- **A boundary is wrong after deploy:** the `prisma/rollbacks/*.down.sql` file for #86, #84 or #85, shipped as a **new migration** (`DATABASE_ROLES.md` §5 step 8). It **reopens patient paths**, so it is an emergency measure with your approval. Rehearsed locally: rollback plus re-apply restores the catalog exactly.
- **Data corruption, or a broken deploy that cannot be rolled forward:** restore from the §4 backup / PITR target, per runbook §5.

## 9. What is needed from you

1. **Which environments are deployment targets for #235?** Is there a production database today? If yes, where it runs and who operates it. Should a staging environment be created first (#149)?
2. **Access:** an operator with owner access in each target, or a read-only path for me to run the runner `pre` (option B), **only if you approve**.
3. **Approval** for the restored-copy rehearsal (§5 A) inside the production boundary.
4. **Approval of a window**, a named operator and a rollback owner.
5. **Merge #310**, so the runner, post-apply check and runbook steps are on `main` for the operator.
