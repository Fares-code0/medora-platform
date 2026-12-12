# #235 run record: production

> **Deferred (owner decision, 2026-12-12):** production and go-live are a later phase; this record is the go-live gate.

**Status: ⏳ AWAITING the owner. Not identified, not accessed, not approved.**
Nothing has been inspected or applied. This is the record the operator completes during the approved window.

> The full plan is in `audit-reports/2026-12-12-issue-235-production-readiness.md` §4: backup verification, the migration order with locking per migration, the window, the roles, the post-deployment checks and rollback.
> **Case A** (no production database yet; decision D1): this record is the **go-live run**. The deploy is a fresh one, record 03 is not applicable, and every other step below applies.

## Prerequisites
- [ ] The production database is identified: host and provider, PostgreSQL version (#267), owner role, runtime role, application build.
- [ ] Record 3 (restored copy) complete. Its `db:deploy` duration sets the window.
- [ ] Record 4 complete, **or** the owner's decision to skip staging is recorded there.
- [ ] A verified backup taken just before the window: restore tested, duration recorded against the RTO, PITR target noted (runbook §2/§3/§10).
- [ ] **Explicit approval** with the window, operator and rollback owner named.
- [ ] PR #318 merged.

## Window
| Field | Value |
|---|---|
| Approved by / link | |
| Window (start–end, timezone) | |
| Operator | |
| Rollback owner | |
| Backup id, checksum, restore-test result | |
| PITR target | |

## Execution
| # | Step | Command | Pass criterion | Result |
|---|---|---|---|---|
| 1 | Ledger and pre-apply checks (read-only) | `verify-patient-scope-deploy.sh pre` | matches record 3; no FAIL | |
| 2 | Go / no-go | — | operator and rollback owner agree | |
| 3 | Deploy | `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy` (owner) | all applied; duration within the window | |
| 4 | Re-provision the runtime role | `provision-runtime-role.sql` | OK | |
| 5 | Deploy the matching application build | per `PRODUCTION_SETUP.md` §1 | the app boots, so the runtime-role boot check passed | |
| 6 | Post-apply checks (read-only) | `verify-patient-scope-deploy.sh post` | both PASS; no failed or unfinished migration | |
| 7 | `prisma migrate status` | — | up to date | |
| 8 | Smoke test (test accounts) | plan §7 | all pass | |
| 9 | Watch error rate and 503s | metrics | no rise for 1 h | |

## On failure
- **Step 3 fails:** the migration is atomic.
  1. P3009 blocks retries.
  2. Fix the cause.
  3. Run `prisma migrate resolve --rolled-back <name>`.
  4. Redeploy within the window, or stop and report.
- **Step 6 or 8 fails:** stop. A rollback file shipped as a new migration needs **owner approval**, because it reopens patient paths. Data corruption means restoring from the backup / PITR target (runbook §5).

## Output to attach here
The runner output (pre and post), the deploy log (migration names and timing) and the smoke-test table. **No patient data.**

## Sign-off
| Role | Name | Date |
|---|---|---|
| Approved by | | |
| Operator | | |
| Rollback owner | | |
