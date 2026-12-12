# #235: deployment verification records, per environment

One record per environment. **#235 stays open until every required environment's record is complete.**

> **Owner decision, 2026-12-12: no production infrastructure at this stage.** No production database will be created,
> no backend deployed, and no migration applied to any production environment until the whole application has passed
> integration testing and staging validation. The sequence is: development → database and backend integration →
> frontend and patient-app integration → full-system testing → staging → security and acceptance testing →
> production → go-live. 
> So records 03–05 are **deferred to their project phase**. They are not failed, and not complete.

| Category | Records |
|---|---|
| **Completed offline verification** | 01 (CI), 02 and 02b (local rehearsals), the restore drills (`audit-reports/2026-12-12-database-workstream-completion.md` §4) |
| **Remaining, needs staging** | 04: the full operator sequence on staging, with the application and infrastructure |
| **Remaining, needs production** | 03 (only if production holds data by then), 05 |
| **Go-live requirements** | 05 completed: verified backup, runner `pre`, `db:deploy`, runtime role, runner `post`, smoke test, sign-off |
Status as of 2026-12-12 (`main` `e1f74cab`). Production readiness, the staging assessment, the deployment and rollback plan, and the decisions needed: `audit-reports/2026-12-12-issue-235-production-readiness.md`.

| # | Environment | Record | Status | Blocked on |
|---|---|---|---|---|
| 1 | CI (clean deploy on every run) | [01-ci.md](01-ci.md) | ✅ **Verified** on each run; evidence for `c225e1ec` | — |
| 2 | Local rehearsal (disposable PostgreSQL 19) | [02-local-rehearsal.md](02-local-rehearsal.md) | ✅ **Complete** | — |
| 2b | Local rehearsal on the latest `main`, operator sequence: runner `pre`, `db:deploy`, runner `post`, application-role smoke test | [02b-local-rehearsal-latest-main.md](02b-local-rehearsal-latest-main.md) | ✅ **Complete** (602 runtime-role tests passed on the upgraded database) | — |
| 3 | Restored copy of production, inside the production boundary | [03-production-restored-copy.md](03-production-restored-copy.md) | ⏳ **Awaiting** | **D1**: does a production database exist? (No evidence that one does.) If yes: **D3** approval, operator, isolated instance. If no: not applicable (fresh database) |
| 4 | Staging | [04-staging.md](04-staging.md) | ⛔ **Not available** | No staging environment exists (#149). **D2**: rely on record 3, or on the fresh-database argument, or create staging |
| 5 | Production | [05-production.md](05-production.md) | ⏳ **Awaiting** | **D1, D5–D8**: environment identity, access, approval, window, operator, rollback owner, backup. In case A this is the go-live run |

Requirements that apply to every target environment (from #235 and `DATABASE_ROLES.md` §5):

1. Migration state inspected (`prisma migrate status` and `verify-patient-scope-deploy.sh pre`).
2. Target, window, backup/rollback approach and **explicit approval** recorded.
3. Verified backup: a restore was tested and its duration recorded.
4. `db:deploy` (owner) with `lock_timeout`, then the runtime role re-provisioned. That also applies #274's ledger revoke, merged in #303.
5. `verify-patient-scope-deploy.sh post`: both post-apply checks PASS, and the ledger shows no failed or unfinished migration.
6. Runtime-role smoke test with test accounts.
7. The record completed and linked from #235.

Out of scope for these runs (tracked elsewhere, and they do not block the migration verification):
- #236, column-level patient reads: blocked.
- ADR-031 / #88: patient result rows stay denied.

The runner (`backend/prisma/roles/verify-patient-scope-deploy.sh`), the plan
(`audit-reports/2026-12-12-issue-235-environment-plan.md`) and the template
(`audit-reports/TEMPLATE-235-deploy-run.md`) are in PR #318.
