# Database workstream completion report (2026-12-12, `main` `fe63e456`)

> **Scope and method.** This report covers verification, documentation and GitHub issue reconciliation only.
> - Every database test ran on a **disposable PostgreSQL 19.0 cluster (localhost:5433)** or in CI.
> - Nothing ran against port 5432 or any shared, staging or production database. No production infrastructure exists, and by the owner's decision of 2026-12-12 none is created in this phase.
> - **No issue was closed.** Closure candidates are listed for the owner (§7).
>
> Status vocabulary used below:
>
> | Status | Meaning |
> |---|---|
> | **merged** | The code is on `main` |
> | **tested** | Automated tests for it pass in CI |
> | **verified** | Independently re-checked in this audit (rehearsal, drill or code reading on `main`) |
> | **complete** | Every acceptance criterion of its issue is met |

## 1. Verdict

**The database workstream is not complete.** The code-level database work for the current phase is merged, tested and
verified: schema, migrations, RLS, runtime role, pre-apply and post-apply checks, and restore tooling. **Forty-two
database-related issues remain open** (those labelled `database`, or with a database subject in the title). None of them is a failing test or a known defect in the merged migrations. They
fall into four groups:

| Group | Count | What blocks them |
|---|---|---|
| **A. Owner, product or DPO decisions** | 15 | Decisions that cannot be made from code |
| **B. Deferred to staging or production** | 9 | Environment runs and deployment-dependent criteria, which this phase does not create |
| **C. Unfinished engineering**, doable in this phase | 9 | Backend work, CI changes and tooling. CI changes need explicit authorization |
| **D. Programme-level items labelled `database`** | 9 | Cross-team acceptance work, of which the database is one part |

Section 7 lists every open issue in one of these groups.

## 2. Migration verification

| Check | Result | Evidence |
|---|---|---|
| Migrations on `main` | **115**. The 48 since `20261204130000` (#85) form the latest upgrade path | `backend/prisma/migrations/` |
| Fresh install, PostgreSQL 19 | ✅ All 115 apply; seed OK; `migrate status` up to date; `db:check` "No difference detected" | CI `backend` job (19.0, pinned by digest) on every run; local `r10_fresh` |
| Fresh install, PostgreSQL 16 | ✅ All 115 apply; full e2e as the runtime role | CI `backend-runtime-role` job (16.16) |
| Upgrade from pre-#85 (67 applied) to `main` | ✅ 48 applied in 10.9 s. The catalog (policies, functions, triggers, constraints, RLS flags) is **identical to a fresh build**; `db:check` clean | `issue-235-runs/02b` |
| Upgrade stepwise vs all at once | ✅ Both identical to a fresh build | `issue-235-runs/02` |
| Data-carrying upgrade | ✅ All 129 pre-existing tables keep their row counts and content checksums | `2026-12-12-issue-235-local-rehearsal.md` §6 |
| Failure recovery | ✅ A failed migration is atomic. P3009 blocks retries; `migrate resolve --rolled-back` then redeploy recovers exactly | record 02 |
| Rollback scripts (#84, #85, #86) | ✅ Rollback plus re-apply restores the catalog exactly | record 02 |
| Pre-apply checks | ✅ #85, #86, PR-68, R-02, GHP, soft-delete uniques and queue ticket all PASS in the state right before their migration. #84 and GHP are stepwise, and the runner skips them, with the reason, when run too early | record 02b; runner |
| Post-apply checks | ✅ `patient-scope-postapply-check` and `r02-postapply-check` PASS on upgraded, fresh and restored databases. Check 9 FAILs with #86 rolled back, as designed | records 02, 02b; §4 |
| Migration timing (small data) | Slowest single migration 1.3 s; #84 198 ms | record 02b |

**Not verifiable in this phase:** migration duration and lock impact on real data volumes (record 03, deferred), and the per-environment pre-apply counts.

## 3. RLS and permissions verification

| Area | Result | Evidence |
|---|---|---|
| Runtime role attributes | ✅ `NOSUPERUSER NOBYPASSRLS NOINHERIT`, owns nothing; the app refuses to boot as owner, superuser or BYPASSRLS | `database-roles.e2e-spec.ts`, boot checks |
| Migration ledger | ✅ The runtime role has `SELECT` only on `_prisma_migrations` (#274 / #303) | record 02b, step 3 |
| `SECURITY DEFINER` functions | ✅ Catalog-wide: every definer pins `search_path`; PUBLIC executes no `app_rls`/`app_rls_private` function; maintenance functions are not executable by the runtime role | `db-privilege-signed-context.e2e-spec.ts` |
| Signed tenant context | ✅ Unsigned or forged context sees and writes nothing once a key is installed. Unresolved context is fail-closed; pooled connections do not leak context | `db-privilege-signed-context`, `tenant-context-unresolved`, `tenant-context-concurrency` e2e |
| Patient scope: #84 reads, #85 writes, #86 reschedule guards | ✅ CI on 19 and 16:<ul><li>#85: 282 tests;</li><li>#84: 55 tests;</li><li>#86: 40 + 26 tests;</li><li>post-apply: 21 tests.</li></ul> | record 01 |
| Full application as the runtime role on an **upgraded** database | ✅ **602 tests passed** across 12 spec files: appointments, booking, lab, files, reschedule, cancellation, #84/#85/#86, the runtime role, the post-apply check | record 02b, step 7 |
| Cross-hospital isolation (GHP) | ✅ GHP suites in CI; GHP pre-apply PASS on the pre-GHP state | CI; record 02b |
| Column-level patient reads | ⛔ **Not implemented**: #236 is blocked on #79 / ADR-031. Patient result rows stay denied | #236, #88 |

## 4. Backup, restore and rollback review

| Item | Result |
|---|---|
| Restore drill (`restore-drill.sh`) on a database upgraded to `main`, seeded (153 tables, 1,120 rows) | ✅ **PASSED**:<ul><li>dump 1.6 MB in 1 s;</li><li>restore in 8 s, with `--exit-on-error --single-transaction` under UTC;</li><li>catalog equal apart from expression re-rendering;</li><li>rows identical;</li><li>preflight PASSED;</li><li>the post-apply checks PASS on the copy.</li></ul> |
| Same, data-carrying copy (4,614 rows) | ✅ **PASSED**, the same way |
| **Defect found:** `catalog-fingerprint.sql` | It compared schema `app_rls_private`'s explicit owner-only ACL with the NULL that `pg_dump` restores. Every drill since 2026-12-05 would report `DIFFERS` / `DRILL FAILED` on an exact copy. **Fixed in PR #321**: rendered as `acldefault`, as functions and relations already are. A real grant on that schema is still detected |
| Preflight behaviour | ✅ It correctly refused the disposable sources until the runbook's operator steps were applied:<ul><li>database timezone UTC (§5, step 4);</li><li>`idle_in_transaction_session_timeout` on the runtime role (§4);</li><li>an installed context key.</li></ul>The role-level `statement_timeout` is still the owner's #57 decision, so the drill used `-v allow_no_statement_timeout=1`, as documented |
| Deploy command | `BACKUP_RESTORE_RUNBOOK.md` §8 says `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0'`, but its §12 and the #235 documents said `-c lock_timeout=5s` only. **Aligned on §8** in this PR |
| `ROLLBACK_PROCEDURE.md` §4 | It said no restore tooling or drill existed. **Corrected** in this PR to point at the runbook and the drill, while still stating that no backup *automation* exists (#112) |
| Automated backups, off-host storage, retention, alerting | ❌ **Do not exist** (#112), and need a deployment environment (#149) |
| Real RPO/RTO measurement | ❌ Needs a real environment's backup (#113) |

## 5. Fresh-install and upgrade results (summary)

| Path | PostgreSQL | Result |
|---|---|---|
| Empty → 115 migrations → seed | 19.0 (CI, local) | ✅ |
| Empty → 115 migrations → full e2e as runtime role | 16.16 (CI) | ✅ 4,267 passed |
| Pre-#85 (67) → 115, all at once | 19.0 (local) | ✅ identical to fresh |
| Pre-#85 → 115, stepwise with pre-apply checks | 19.0 (local) | ✅ identical to fresh |
| Pre-#85 with data → 115 | 19.0 (local) | ✅ 129 tables unchanged |
| Upgraded → dump → restore | 19.0 (local) | ✅ drill PASSED (with #321) |

## 6. Documentation versus implementation

| Document | Finding | Action |
|---|---|---|
| `CLAUDE.md`: "This repository has no standalone `database/` SQL or DBML copy" | **Wrong.** `database/` exists on `main` (`schema.sql`, `manifest.json`, `README.md`), covering **34 of 115** migrations | Reported only: `CLAUDE.md` is the owner's file. Keep-or-retire is #108's decision |
| `backend/docs/DATABASE_ERD.md` | Stale: **124** entities against **138** Prisma models | #115 |
| `ROLLBACK_PROCEDURE.md` §4 | Said no restore tooling or drill exists | Corrected (this PR) |
| `BACKUP_RESTORE_RUNBOOK.md` §12 deploy command | Missing `statement_timeout=0`, unlike §8 | Corrected (this PR) |
| `DATABASE_ROLES.md` status line | "verified on disposable PostgreSQL 16; not deployed". It is now also verified on 19. "Not deployed" is accurate | No change needed |
| ADR-048 (`docs/DECISIONS.md`) | Still says an HMAC digest "was not used", although #98 implemented HMAC-SHA-256 | #80: the amendment records the owner's D3/D4/R-18 decisions; not edited here |
| `provision-runtime-role.sql` | Does not set the runtime role's `idle_in_transaction_session_timeout`, which preflight requires. Runbook §4 leaves it as a manual operator step | #57: the role-level settings decision |
| GitHub repository visibility | The API reports `medora-platform` as **public**; `CLAUDE.md` calls it private | Reported only |

## 7. Remaining database issues (open, 42)

Every open database-related issue appears exactly once.

### A. Waiting on an owner, product or DPO decision (15)
| Issue | State of the work | Decision needed |
|---|---|---|
| #17 | — | Ownership of legacy rows with no hospital (RLS blocker B3) |
| #18 | — | Clinical context for doctors on vacation or unverified (B7) |
| #57 | Backend half done | Role-level `statement_timeout`, `lock_timeout` and idle settings; connection budget |
| #88, #236 | #236 blocked (it also depends on #79, a product issue outside this set) | Which record fields patients may see (ADR-031); results release state |
| #87 | Purge merged and tested (#163, #240) | N days for spent link codes |
| #108, #109, #117 | Nothing merged | Keep or retire `database/` (`schema.sql`, manifest, freshness CI) |
| #261 | Nothing merged | Classification of `staff_members`, `announcements`, `policies`, `document_templates`; the rooms unique |
| #271 | Partial uniques merged, tested and verified (#304) | Identity and admin uniques (`users_email_key`, `doctors_license_number_key`, …) |
| #278 | DB side merged (#304); backend still hard-deletes on replace | Whether record versions are the authoritative history |
| #270 | At-least-once fan-out merged and verified (#294) | Retry spacing and paging |
| #273 | Index merged and verified (#302) | Report span cap (backend) |
| #73 | — | Patient AI release gates: provider adapter, clinical sign-off (cross-team) |

### B. Deferred to staging or production (9)
| Issue | Done in this phase | Waits for |
|---|---|---|
| **#235** | Offline verification complete (records 01, 02, 02b; restore drill) | Records 03–05: staging, production, go-live |
| #70 | PR-68 checks and runbook merged (#231) | Per-environment runs |
| #174 | Index merged and tested (#177) | Pre-check run "in every environment"; staff multi-cancel decision |
| #274 | Revoke merged and verified (#303) | Re-provision in each environment |
| #19 | RLS enforced by migrations; CI runs the full suite as the runtime role | Per-environment deployment (#70, #111); #119 policy cost |
| #111 | Runtime role and catalog-wide definer checks verified | Backup identity (#112); production role |
| #112 | — | A deployment environment (#149) for scheduled, off-host, encrypted backups |
| #113 | Restore drill tooling verified on disposable databases (§4) | Real backup artifacts and RPO/RTO measurement |
| #149 | Plan documents only | Staging and production environments (the owner's later phase) |

### C. Unfinished engineering, doable in this phase (9)
| Issue | What remains |
|---|---|
| #20 | Both acceptance tests exist on `main` (`tenant-context-concurrency`, `tenant-context-unresolved`, #255). **Closure candidate** |
| #275 | Both criteria met (#305). Follow-up: the hospital timezone validator accepts offsets such as `+03:00` (backend). **Closure candidate** once that follow-up is tracked |
| #280 | Write-where rule enforced with a lint guard (#297, #312). **Closure candidate** after the owner checks the 404 criterion |
| #80 | Code complete; ADR-048 amendment outstanding (docs) |
| #110 | An explicit `prisma migrate status` step and an object-inventory assertion in CI. **CI change: needs authorization** |
| #115 | Generated data dictionary; the ERD is stale (124/138) |
| #116 | Migration risk gate in CI. **CI change** |
| #118 | Retention CLI schedule, dry-run mode, monitoring; DPO approval of the window |
| #267 | Pin and align the PostgreSQL majors in CI (19 vs 16, unpinned). **CI change**; production version recorded later |

### D. Programme-level items with a database part (9)
#139 (personal data export), #143 (AI context isolation), #146 (cross-platform
acceptance suite), #147 (security assessment), #148 (GDPR readiness), #150 (observability), #151 (load testing),
#152 (clinical UAT), #175 (badge-counts p95). They are programme-level, and close with their programmes. #119
(performance baselines; outside this set) blocks #19's last item.

**Also noted:** the nightly performance workflow fails on `main` every night since at least 2026-12-10, because
the API does not become healthy in the perf runner. That is #246's known problem, not a regression from the
database changes.

### Recently closed database issues (11), for reference
These were closed as completed, and are consistent with `main`: #21, #23, #59, #69, #81, #84, #85, #86, #95, #135, #136.
For #84, #85 and #86, the **deployment verification** is #235's, not theirs.

## 8. Production-readiness assessment

**Ready (offline):**
- the migration chain installs cleanly and upgrades exactly, on 19 and 16;
- RLS and runtime-role boundaries are proven, including the full application as the runtime role on an upgraded database;
- pre-apply and post-apply checks, and a fail-closed read-only runner, exist;
- the restore procedure and drill work (with #321);
- the deployment, rollback and window plans are written (`2026-12-12-issue-235-production-readiness.md`).

**Not ready**, and needed before any production go-live:
- automated backups with off-host storage and alerting (#112);
- a real restore with RPO/RTO measurement (#113);
- the role-level timeouts (#57);
- the production PostgreSQL version and pinned CI images (#267);
- the owner decisions in group A;
- staging (#149);
- a migration risk gate (#116);
- observability (#150).

## 9. Tasks that must wait for staging or production

| Phase | Task |
|---|---|
| **Staging** | #235 record 04: runner `pre`, `db:deploy` with `lock_timeout` and `statement_timeout=0`, runtime role, runner `post`, smoke test with the real application and infrastructure |
| | #70 / #174 / #274: pre-checks, apply and re-provision in staging |
| | #112 / #113: the first scheduled backup and a restore drill from it, with RPO/RTO measured |
| | #57: the role-level settings applied and verified under load (#151) |
| **Production** | #235 record 03 (only if production holds data by then) and record 05, the go-live gate: verified backup, runner `pre`, deploy, re-provision, runner `post`, smoke test, sign-off |
| | Context key installed (`provision-context-key.sql`); runtime role password set from the secret store |
| | #70 / #174 / #274 runs recorded per environment; then #19 and #111 can close |
