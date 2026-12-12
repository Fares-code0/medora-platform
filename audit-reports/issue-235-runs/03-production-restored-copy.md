# #235 run record: restored copy of production, inside the production boundary

> **Deferred (owner decision, 2026-12-12):** no production environment exists or will be created in this phase.

**Status: ⏳ AWAITING the owner. No production database has been identified, and no access or approval exists.**
Nothing below has been run.

> **Applies only if a production database with data exists (decision D1, case B).** The repository shows no deployed
> backend and no production database. If none exists, this record is completed as *not applicable: the first
> production database is a fresh deploy, which CI verifies on every run*.
> **Copy-paste command sequence and expected results:** `audit-reports/2026-12-12-issue-235-production-readiness.md` §3.
> Since record 02b, the runner also runs the GHP, soft-delete partial uniques and queue ticket pre-apply checks, and it exits 1 on any FAIL.

**Purpose:** validate the pre-apply checks on real data, measure the real `db:deploy` duration (for the
window), and rehearse the post-apply check and smoke test, all without exporting patient data. The
runner reads no patient data and prints the ledger, pass/fail lines, catalog facts and counts.

## Prerequisites (owner)
- [ ] A production database exists and is identified: host and provider, PostgreSQL version (see #267), owner role, runtime role name.
- [ ] Approval to restore the latest backup into a **temporary, isolated instance in the same account, network and access controls** as production. It must not be a laptop, a shared host or another provider.
- [ ] A named operator with owner access to that instance.
- [ ] PR #318 merged (runner, plan, template).

## Steps (operator, inside the boundary)
| # | Step | Command | Expected (from the local rehearsal) | Result |
|---|---|---|---|---|
| 1 | Restore the latest backup into the isolated instance | runbook §5 | restore succeeds; duration recorded | |
| 2 | Post-restore checks | runbook §6 | row counts and fingerprints match the source | |
| 3 | Provision the runtime role as production has it | `provision-runtime-role.sql` | OK | |
| 4 | Ledger and pre-apply checks | `OWNER_URL=… RUNTIME_ROLE=… OWNER_ROLE=… bash backend/prisma/roles/verify-patient-scope-deploy.sh pre` | pending list as expected. #85, #86 and PR-68/R-02 checks PASS where pending. #84 PASS if #85 is already applied, otherwise SKIP with the reason | |
| 5 | Counts worth reviewing | (printed by step 4) | lab orders without a hospital (hidden from patients after #84); reschedule requests that look forged (#86); PR-68 duplicate slots: 0 | |
| 6 | Timed deploy | `time PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy` | applies cleanly; **duration = input for the window** | |
| 7 | Re-provision the runtime role | `provision-runtime-role.sql` | OK; `_prisma_migrations` is SELECT-only for the runtime role (#274) | |
| 8 | Post-apply checks | `verify-patient-scope-deploy.sh post` | both PASS; no failed or unfinished migration | |
| 9 | Smoke test (test accounts, app connected as the runtime role) | plan §7 | all pass | |
| 10 | Destroy the instance and its volume | provider console | gone | |

## Output to attach here
Only the runner output, the timings and the smoke-test table. **No row data and no dumps.**

## Sign-off
| Role | Name | Date |
|---|---|---|
| Approved by | | |
| Operator | | |
