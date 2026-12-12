# #235 run record: local rehearsal on the latest `main` (`e1f74cab`), operator sequence

**Status: ✅ complete.** It used a disposable PostgreSQL 19.0 cluster (localhost:5433) only. No shared, staging or
production database was touched.

This repeats record 02 on the latest `main`, **following exactly the operator sequence of record 03/05**, with the
runner from this PR.

| Field | Value |
|---|---|
| Date | 2026-12-12 |
| Code | `main` `e1f74cab`. #84, #85 and #86, their checks and their rollbacks are unchanged since record 02 (`4d22e3c8`), and no migration was added since |
| Starting state | `r9_before`, a seeded database built at `44b8f5d9` (`main` just before #85): 67 migrations applied, runtime role provisioned with that era's template |
| Owner / runtime role | `medora` / `r8_rt` (`NOSUPERUSER NOBYPASSRLS NOINHERIT`) |

## Results

| # | Step | Result |
|---|---|---|
| 1 | Runner `pre` (read-only), start state | Ledger: 67 applied, 0 failed. Pending:<ul><li>#85 (2 migrations), InitPlan, GHP, #84, #86;</li><li>soft-delete uniques, queue ticket.</li></ul>**PASS**: #85, #86, soft-delete partial uniques, queue ticket. **SKIP with the reason**: #84 and GHP (stepwise checks); PR-68 and R-02 (already applied). Every count 0. `RESULT: no check failed`, exit 0 |
| 1b | Runner `pre` on the state right before GHP (`r10_ghp`, deployed up to `20261205194000`) | **PASS**: #84 (0 lab orders without a hospital), #86, GHP (information: 1 admin/reception account loses clinical access in hospital scope), soft-delete uniques, queue ticket. Exit 0 |
| 2 | `PGOPTIONS='-c lock_timeout=5s' prisma migrate deploy` (owner, timed) | **48 migrations applied**, exit 0, **10.9 s** wall clock including CLI start. Slowest:<ul><li>`20261205192000` 1276 ms;</li><li>`20261206161000` 894 ms;</li><li>GHP 752 ms;</li><li>InitPlan 231 ms;</li><li>**#84 198 ms**;</li><li>`20261206101000` 152 ms.</li></ul> |
| 3 | Re-provision the runtime role (main's template) | OK. The runtime role holds **only `SELECT` on `_prisma_migrations`** (#274/#303) |
| 4 | Runner `post` (read-only) | **PASS** #84 #85 #86 post-apply; **PASS** R-02 post-apply. Ledger: 115 applied, 0 failed, 0 rolled back. Exit 0 |
| 5 | `prisma migrate status`, `db:check` | "Database schema is up to date!"; "No difference detected." |
| 6 | Catalog fingerprint, upgraded vs a fresh build of `e1f74cab` | **Identical**: policies, functions, triggers, constraints and RLS flags |
| 7 | **Application-role smoke test** on the upgraded database. The full Nest application, booted in-process and exercised over HTTP (supertest), connected as the restricted role `r10_rt` | 9 spec files, **488 passed**, 0 failed:<ul><li>patient appointments, booking, lab notifications and file access;</li><li>files;</li><li>reschedule-request integrity and guards;</li><li>#85 clinical write policies;</li><li>patient profile aggregation.</li></ul>The other two specs need the harness's isolated databases, which it creates only next to a database named `medora_test`. They were therefore run on a copy of the upgraded database under that name: `rls-patient-scope-read-deny` (#84) 55/55, `rls-runtime-role` 38/38, `patient-scope-postapply-check` 21/21. **114 passed** |

The smoke test covers each row of the plan's §7:
- `/me/appointments`, detail with events;
- `/me/lab-orders`;
- reschedule create, withdraw, approve and reject;
- patient cancellation;
- staff file download;
- patient-scope denial of clinical tables.

The 503 and 500 responses in the log are the specs' intended failure scenarios (pool exhaustion, lock timeout), and those specs passed.

## Runner defects found by this run, and fixed in this PR

1. **A Prisma-style URL (`…?schema=public`) made psql fail.** The runner then reported every migration as `PENDING`, and the checks as FAIL, instead of stopping. It now:
   - strips the `schema` parameter, keeping any other parameter;
   - **fails closed** with exit 1 if it cannot connect, if the session is not read-only, or if the database has no `_prisma_migrations` ledger.
2. **A failed check still exited 0.** The runner now exits 1 and prints `RESULT: n check(s) FAILED: stop, do not proceed`. Verified: `post` with #86 rolled back gives exit 1.
3. **Coverage gap.** `db:deploy` applies every pending migration, but the runner ran only the #84, #85, #86, PR-68 and R-02 checks. It now also runs the pre-apply checks of GHP (`20261206100000`), the soft-delete partial uniques (`20261212100000`) and the queue ticket per hospital day (`20261212110000`), with the same stepwise rule.

## Not covered here
- Real data volumes and real-data counts: record 03.
- The production Docker image: CI's image job boots it against a fresh PostgreSQL 16 on every run.
- Infrastructure configuration: staging (#149).
