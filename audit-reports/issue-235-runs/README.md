# #235: deployment verification records, per environment

One record per environment. **#235 stays open until every required environment's record is complete.**
Status as of 2026-12-12 (`main` `c225e1ec`).

| # | Environment | Record | Status | Blocked on |
|---|---|---|---|---|
| 1 | CI (clean deploy on every run) | [01-ci.md](01-ci.md) | ✅ **Verified** on each run; evidence for `c225e1ec` | — |
| 2 | Local rehearsal (disposable PostgreSQL 19) | [02-local-rehearsal.md](02-local-rehearsal.md) | ✅ **Complete** | — |
| 3 | Restored copy of production, inside the production boundary | [03-production-restored-copy.md](03-production-restored-copy.md) | ⏳ **Awaiting** | Owner: does a production database exist? Approval, operator, isolated instance |
| 4 | Staging | [04-staging.md](04-staging.md) | ⛔ **Not available** | No staging environment exists (#149) |
| 5 | Production | [05-production.md](05-production.md) | ⏳ **Awaiting** | Owner: environment identity, access, approval, window, rollback owner; record 3 first |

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
