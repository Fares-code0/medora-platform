# #235 run record: staging

> **Deferred (owner decision, 2026-12-12):** staging comes after full-system testing; this record is completed then.

**Status: ⛔ NOT AVAILABLE. No staging environment exists** (`backend/docs/ROLLBACK_PROCEDURE.md`; #149 is open).
The repository has no GitHub environments, deployments, secrets or variables (checked read-only on 2026-12-12).

If the owner creates staging (#149), this record is completed exactly like
`TEMPLATE-235-deploy-run.md`:
- the runner `pre`;
- a verified backup;
- `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy`;
- re-provisioning the runtime role;
- the runner `post`;
- the smoke test.

Staging must boot with `APP_ENV=staging`. Its boot checks (ADR-056) refuse an unsafe configuration.

Trade-offs and the recommendation: `audit-reports/2026-12-12-issue-235-production-readiness.md` §2 and decision D2.

If the owner decides **not** to create staging before production, record 3 (a restored copy inside the
production boundary) is the substitute rehearsal, and that decision is recorded here:

| Decision | By | Date |
|---|---|---|
| | | |
