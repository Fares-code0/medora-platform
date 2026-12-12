# #235 run record: local rehearsal (disposable PostgreSQL 19)

**Status: ✅ complete.** The full evidence is in `audit-reports/2026-12-12-issue-235-local-rehearsal.md`, merged with #310.

| Check | Result |
|---|---|
| Upgrade `44b8f5d9` (pre-#85, 67 migrations) → `main` (115), stepwise and all at once | both identical to a fresh build; `migrate status` up to date; `db:check` clean |
| Pre-apply checks | stepwise: all pass. Up front: #85, #86 and PR-68 pass, **#84 fails** (expected: it validates the state right before its own migration) |
| Post-apply check | passes on both upgrades, on the recovered database and on a fresh build; fails (check 9) with #86 rolled back |
| Data-carrying upgrade (10 doctors, 2,000 patients, 2,235 assignments) | **all 129 tables' row counts and content checksums unchanged**; the four migrations contain no data DML |
| Restricted runtime role | 473 passed on the upgraded database; `medora_test` 193/193; Phase-21 harness 27/27 |
| Rollback #86, #84, then re-apply | catalog restored exactly; both #85 rollbacks still apply on current `main` |
| Failed deploy inside #86 | atomic; P3009; `migrate resolve --rolled-back` then redeploy recovers to a fresh-build state |
| Timing (small data) | #85: 56 ms and 10 ms; #84: 138 ms; #86: 30 ms; the whole 48-migration upgrade ≈ 9 s |
| Runner (`verify-patient-scope-deploy.sh`, PR #318) | `pre` on pre-#85: #85 and #86 pass, #84 skipped with the reason. `post` on the upgraded database: pass. Read-only session refuses writes |

**Not covered here:** real data volumes and real-data counts. Record 3 covers those.
