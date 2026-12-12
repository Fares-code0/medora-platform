# #235: local deployment rehearsal of the #85, #84 and #86 migrations (2026-12-12)

> **Scope:** disposable PostgreSQL 19.0 databases on `localhost:5433` on a developer machine only.
> **No shared, staging or production environment was touched; nothing was deployed.** This record is
> evidence for the parts of #235 that can be verified locally. It is **not** an environment run: those
> still need the target environment, a window, a backup/rollback plan and explicit approval (see the end).

| | |
|---|---|
| Code | `main` at `4d22e3c8`, plus `backend/prisma/roles/patient-scope-postapply-check.sql` from this PR |
| "Before" state | `main` just before #85 merged: `44b8f5d9` (67 migrations, seeded, runtime role provisioned with that commit's template) |
| Target state | current `main`: 115 migrations |
| PostgreSQL | 19.0 (EnterpriseDB Windows binaries), `timezone = Europe/Bucharest` (deliberately non-UTC), `pg_stat_statements` |
| Runtime role | `NOSUPERUSER NOBYPASSRLS NOINHERIT`, provisioned from `backend/prisma/roles/provision-runtime-role.sql`; tests run with signed tenant context enforced |
| Scripts | `r235-rehearsal.sh`, `r235-part2.sh` (local tooling, reproduced in the appendix) |

## Migrations under verification

| Issue | Migration | Pre-apply check | Rollback |
|---|---|---|---|
| #85 | `20261204130000_rls_clinical_write_policies` | `rls-clinical-write-preapply-check.sql` | `20261204130000_….down.sql` |
| #85 | `20261204140000_rls_patient_cancel_attribution` | (same check) | `20261204140000_….down.sql` |
| #84 | `20261208100000_patient_scope_clinical_read_deny` | `patient-read-deny-preapply-check.sql` | `20261208100000_….down.sql` |
| #86 | `20261208110000_reschedule_request_patient_guards` | `reschedule-request-guards-preapply-check.sql` | `20261208110000_….down.sql` |
| all | — | — | post-apply: `patient-scope-postapply-check.sql` (new) |

**Ordering and dependencies:** #85 (`…130000`, `…140000`) precedes the InitPlan/`_ctx` rewrite
(`20261205191000`) and the restrictive `<t>_deny_patient_scope` policies (`20261205100000`), on which #84
(`20261208100000`) builds. #86 (`20261208110000`) depends only on the reschedule-request table and policy
shape of `20261126100000` / `20261204130000`. The later migrations (`20261212100000`, `…110000`, `…120000`)
touch other tables. Prisma applies them in name order.

## Results

### 1. Upgrade from the "before" state: two ways, same result

| Step | Result |
|---|---|
| Baseline at `44b8f5d9` | 67 migrations applied; seed: 5 patients (the seed has no appointments, reschedule requests or emergency contacts; the RLS behaviour was exercised by the specs' own fixtures, §3) |
| **(b) All at once:** every pre-apply check up front | #85 check **pass**; #86 check **pass**; PR-68 R-14 check **pass**; **#84 check FAIL** (`medical_records_read has no system/hospital arms`) |
| (b) one `prisma migrate deploy` | 48 pending migrations applied, no error |
| **(a) Stepwise:** #85 check, deploy to `20261204140000` | pass, applied |
| (a) deploy to `20261206170000`, #84 check, deploy `20261208100000` | **pass**, applied |
| (a) #86 check, deploy `20261208110000`, then the rest | pass, applied |
| Catalog fingerprint (policies, functions, triggers, constraints, RLS flags) | **identical** for (a), (b) and a fresh build of `main` |
| `prisma migrate status` | up to date on (a) and (b) |
| `db:check` (empty shadow) | "No difference detected" on (a) and (b) |
| `_prisma_migrations` | 115 finished, 0 unfinished, 0 rolled back on (a) and (b) |

**Finding:** the #84 pre-apply check validates the state immediately before its own migration (it expects
the policy text produced by `20261205100000`/`20261205191000`). On an environment where #85 is still
pending, it cannot pass up front, because a single `db:deploy` applies everything. It fails closed, as it
should. `DATABASE_ROLES.md` §5 step 6b now says so and how to proceed.

### 2. Post-apply check (`patient-scope-postapply-check.sql`, new)

| Database | Result |
|---|---|
| upgraded stepwise (a) | **pass** |
| upgraded all at once (b) | **pass** |
| recovered after a failed deploy (§5) | **pass** |
| fresh build of `main` | **pass** |
| (a) with the #86 rollback applied | **fails**: `check 9 failed (#86): appointment_reschedule_requests_insert lacks the patient-scope term` |

The spec `test/patient-scope-postapply-check.e2e-spec.ts` covers 20 broken states plus the clean run, each
inside `BEGIN … ROLLBACK`. They include each rollback, dropped/widened/disabled policies, grants, triggers,
`SECURITY DEFINER`/`search_path` changes and the migration ledger. Each fails with its specific check: 21/21.

### 3. RLS and authorization, as the restricted runtime role

| Run | Database | Result |
|---|---|---|
| `rls-clinical-write-policies`, `rls-reschedule-request-guards`, `reschedule-request-integrity`, `rls-write-guards`, `patient-booking`, `patient-appointments`, `controlled-access-category-rls`, `global-hospital-policy-rls`, `module-graph` | **upgraded** (a) | 473 passed. One test, the `global-hospital-policy-rls` composition test, refuses to run off `medora_test` |
| `rls-patient-scope-read-deny` | upgraded (a) | not runnable there: it builds an isolated database, which is allowed only next to `medora_test` (55 tests skipped). Covered below |
| `rls-inventory`, `rls-runtime-role`, `rls-patient-clinical-files`, `rls-patient-scope-read-deny`, `global-hospital-policy-rls`, `patient-scope-postapply-check`, `pr68-deploy-checks`, `database-roles` | `medora_test` (fresh `main`) | **193/193 passed** |
| `rls-proposal`, `multi-hospital-data-model` (Phase-21 harness, owner) | `medora_test` | **27/27 passed** |

How each boundary is covered:

| Boundary | Where |
|---|---|
| **#84 patient reads.** Hospital medical records, allergies, medications and every other clinical table are denied; patients read only their own emergency contacts | `rls-patient-scope-read-deny` (33 denied tables: SELECT returns 0, UPDATE/DELETE … RETURNING return 0, `system` still sees the row; own `patient_emergency_contacts` readable, another patient's not); post-apply checks 5–8 |
| **#85 writes.** No patient-scope write to clinical tables; patient cancellation attribution | `rls-clinical-write-policies`, `rls-write-guards`, `patient-booking` (cancel); post-apply checks 1–4 |
| **#86 reschedule requests.** Pending, withdrawn, superseded, expired; terminal states; forged INSERT/UPDATE refused | `rls-reschedule-request-guards` (incl. the `'expired'` reason), `reschedule-request-integrity`; post-apply checks 9–10 |

### 4. Rollback, on the upgraded database

| Step | Result |
|---|---|
| #86 rollback, then #84 rollback | both apply cleanly |
| #85 rollbacks (`…140000`, then `…130000`) on top, inside `BEGIN … ROLLBACK` | both still **apply on current `main`** |
| Re-apply the #84 then #86 migration SQL | applied |
| Fingerprint after rollback + re-apply | **identical** to before |

The rollbacks reduce isolation (they reopen the patient paths). They are an emergency measure, applied
only with approval, and are shipped as a new migration per `DATABASE_ROLES.md` §5 step 8.

### 5. Failure recovery: a deploy that fails inside #86

Set-up: on a copy of the upgraded database, #86 was undone and forgotten in the ledger. A function named
like #86's guard was pre-created, so `CREATE FUNCTION` fails inside the migration's transaction.

| Step | Result |
|---|---|
| `prisma migrate deploy` | fails in `20261208110000`; ledger row `finished=false` |
| Catalog after the failure | **unchanged**: the migration's own `BEGIN … COMMIT` held, nothing partial was left |
| Retry without resolving | **P3009** (failed migration blocks further deploys), as designed |
| Remove the cause, `prisma migrate resolve --rolled-back 20261208110000_…`, redeploy | applied; `migrate status` up to date; `db:check` clean; fingerprint identical to a fresh build |

### 6. Data-carrying upgrade (data preservation)

A second "before" database, `medora_perf_235`, was built at `44b8f5d9` with the production reference seed and synthetic rows from `perf/dataset/generate.ts --scale small`: 10 doctors with their users, 2,000 patients and 2,235 doctor assignments. At that commit the generator stops at appointments (`appointments_no_overlap`, with three different seeds), so these are the rows it had committed.

| Step | Result |
|---|---|
| The four migrations contain data DML (`INSERT`/`UPDATE … SET`/`DELETE`/`TRUNCATE`) | **none**: they change only policies, functions and triggers |
| Pre-apply checks run up front | the #85, #86 and PR-68 checks pass; #84 fails as in §1 (expected) |
| One `prisma migrate deploy` from current `main` | applied; `migrate status` up to date |
| Post-apply check | **pass** |
| Row count + content md5 of every table that existed before, over the columns that existed before | **identical for all 129 tables** |

Still not exercised with data: appointments, reschedule requests, emergency contacts and allergies. The generator could not write them at this commit. The behaviour on such rows is covered by the specs' own fixtures (§3), and the migrations do not touch data.

## What this does not cover (needs the target environment and/or approval)

- [ ] The migration state of each intended target environment, and which migrations are pending there.
- [ ] Target environment, deployment window, backup/rollback approach and **explicit approval**.
- [ ] Applying the migrations there; the post-apply check and the runtime-role smoke test there; recording
      the run, using `audit-reports/TEMPLATE-pr68-deploy-run.md` as the model.
- [ ] Data-dependent pre-apply findings on real data: §6 covered 2,000 synthetic patients but no appointments,
      reschedule requests or emergency contacts. Run the pre-apply checks on a restored copy first.
- [ ] Column-level patient protection (#236): blocked on the provenance / closed-category contract.
- [ ] ADR-031 decisions (#88): out of scope for this deployment; patient result rows stay denied.

## Appendix: reproducing

1. Two checkouts: `main` (`4d22e3c8`) and `main` just before #85 (`44b8f5d9`), each with `npm ci` and
   `npx prisma generate`. A PostgreSQL 19 server on a free port, and a Redis (or stand-in) for the seed.
2. Build the "before" database from the `44b8f5d9` checkout (`prisma migrate deploy` + `npm run db:seed`,
   `APP_ENV=test`). Provision a runtime role from that checkout's `provision-runtime-role.sql`. Clone it
   (`CREATE DATABASE … TEMPLATE`) for the all-at-once variant.
3. **Stepwise:** build a scratch Prisma directory holding `main`'s schema and `main`'s migrations up to a
   cutoff, run `prisma migrate deploy --config` against it, and raise the cutoff: `20261204140000`,
   `20261206170000`, `20261208100000`, `20261208110000`, then all. Run each pre-apply check (role tokens
   substituted) right before its migration.
4. **All at once:** run every pre-apply check, then one `prisma migrate deploy` from the `main` checkout.
5. Compare catalog fingerprints: md5 of `pg_policies`, of `app_rls`/`app_rls_private`/`public` function
   sources and configs, of `pg_trigger` definitions, of `pg_constraint` definitions, and of RLS flags.
   Then run `prisma migrate status` and `db:check` against an empty shadow database.
6. Run the specs with the restricted runtime role and signed context (`test/support/run-e2e-as-runtime-role.ts`
   or an equivalent harness), and the `medora_test`-only specs on `medora_test`.
7. Rollback and failure recovery as in §4 and §5.
