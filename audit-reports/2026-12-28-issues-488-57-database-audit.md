# Audit of the external review findings on #488 and #57

- **Date:** 2026-12-28. **Base:** `main` `c5f8cab11a01a569ff8c58770a2a73a6cb29aace`.
- **Where it ran:** disposable local PostgreSQL 19.0 and 16 containers only. No shared database, provider or deployment was touched.
- **Not assumed:** the owner go-ahead in #235, a provider, or any pool or connection number.

## Findings

| # | Finding | Class | Result |
|---|---|---|---|
| A1 | As a non-superuser, five `REVOKE`s in `harden-database.sql` only **warn**. Run without `ON_ERROR_STOP`, the script exited 0 and recorded `database.harden` while PUBLIC could still create large objects | Confirmed problem | Fixed, tested |
| A2 | With `ON_ERROR_STOP` it aborted on `lo_import`, which PUBLIC never holds, before revoking `TEMP`, which a database owner can do | Confirmed problem | Fixed, tested |
| A3 | A restore run by a non-superuser owner silently drops the large-object revokes (`pg_restore` exits 0). The runbook said they survive | Documentation gap | Corrected. `preflight.sql` now checks all the functions, not one |
| A4 | The 126 migrations and the three provisioning scripts need no superuser | Already correct | Run as a `NOSUPERUSER CREATEROLE` owner on both majors |
| A5 | Whether a given provider can apply the hardening | Blocked: owner/provider | Test procedure and impact in `DATABASE_ROLES.md` §7 |
| B1 | Application, Prisma CLI and scripts reject an untrusted CA, a wrong host and a server without TLS; URL parameters cannot downgrade them | Already correct | Existing tests pass |
| B2 | `restore-drill.sh` was tested with stub tools only; the application was never started on a restored copy with bad TLS | Missing test | `restore-drill-tls.e2e-spec.ts` |
| B3 | On a refused connection the drill failed closed, but through `unbound variable` errors | Confirmed problem (minor) | Fixed: `FAIL: cannot connect to the source/destination` |
| B4 | In staging a rejected certificate and a closed port gave the same message (`P2010`) | Confirmed problem | Fixed: a fixed-text `TLS:` reason that names no host |
| B5 | The restore procedure had no TLS check | Documentation gap | Runbook §5 step 8 |
| B6 | The check on the real restored staging server | Blocked: staging | Needs #235 |
| C1 | #57 says that `PrismaPg` sets no pool options | Stale | Pool size and timeouts come from validated env since OPS-03 |
| C2 | A connection refused by the server (`53300`, what a role `CONNECTION LIMIT` raises) became a 500, not the retryable 503 | Confirmed problem | Fixed in handlers and guards, tested on a real limited role |
| C3 | The shadow could hold the whole pool when `DATABASE_POOL_MAX` was at or below its in-flight cap | Confirmed problem | Fixed: refused at start while the shadow is on |
| C4 | Nothing compared the pool with the server's limits, or noticed a role without a limit | Confirmed gap | Staging boot and `preflight.sql` warn. They choose no number |
| C5 | `DATABASE_POOL_MAX` is implicitly 10 when unset, in production too | Implicit default | Documented, not changed: an existing test requires it to be optional |
| C6 | The ADR-057 formula left out `reserved_connections`, gave no per-process or role limit, and did not say that each CLI has its own pool | Documentation gap | ADR-057 "Working out the budget" |
| C7 | Actual values | Blocked: owner/provider | See below |
| D1 | 126 migrations | Already correct | See below |

## Migration count

**126**, on `main` at `c5f8cab11a01a569ff8c58770a2a73a6cb29aace`. Three methods agree:

- `git ls-tree -r --name-only c5f8cab1 -- backend/prisma/migrations | grep -c '/migration.sql$'`
- `ls backend/prisma/migrations | grep -cE '^[0-9]{14}_'`
- 126 finished rows in `_prisma_migrations` after `prisma migrate deploy` on an empty PostgreSQL 19 database

The 115 and 125 in older documents are dated evidence for older commits and were left alone. This branch adds no migration.

## Tests

| Check | Result |
|---|---|
| Full suite, PostgreSQL 19 | 7,745 passed, 31 skipped, 0 tests failed, but **the run exited 1**: `rls-runtime-role.e2e-spec.ts` stopped in setup because roles left over from the manual lab work still held grants. With those removed, that file and the three new specs were rerun: 60 passed, 1 skipped. The full suite was not run a third time |
| Whole e2e suite as the restricted runtime role, PostgreSQL 16 | 4,799 passed, 20 skipped, 0 failed, exit 0, on a clean cluster |
| Typecheck, lint, build, `db:check`, `db:status`, migration risk, data dictionary | pass |
| New tests against the original sources | 19 fail, so they detect the defects (run before B4 was added) |

New: `harden-database`, `restore-drill-tls` and `database-connection-limit` (`backend/test/*.e2e-spec.ts`), with cases added to
`env.spec`, `boot-checks.spec` and `database-busy.interceptor.spec`.

**Limits.** The full restore over TLS runs in the suite only where `pg_dump` is at least the server's major: PostgreSQL 16 here.
On 19 the suite skips that one case and runs the refusals. By hand, with 19 client tools, the drill on 19 restored
and matched both fingerprints; its final preflight failed on the lab setup (`fsync=off`, no idle timeout on the role).

**Update 2026-12-30: the leftover-role failure.** Reproduced: the spec provisions the fixed-name, cluster-wide role
`medora_audit_maintenance`. When another database on the cluster already grants to that role, `DROP OWNED BY` cannot
reach those grants, so every case passes and the file fails in teardown (`2BP01`). It is leftover test state, not a
product defect. The spec now refuses such a cluster before it provisions anything, naming the databases, and never drops a role it
refused to provision over. A clean cluster, or one with only the bare role left, passes 38 of 38.

## Files

- **Inspected:** `backend/prisma/{roles,ops,migrations}/`, `backend/prisma.config.ts`, `backend/src/config/{database-tls,env.schema}.ts`,
  `backend/src/shared/database/`, `backend/src/shared/crypto/reencryption.lock.ts`, their specs, `.github/workflows/ci.yml`,
  `backend/docs/{PRODUCTION_SETUP,DATABASE_ARCHITECTURE}.md`, `docs/multi-hospital/{DATABASE_ROLES,BACKUP_RESTORE_RUNBOOK}.md`,
  `docs/runbooks/DATABASE_INCIDENTS.md`, ADR-057, and issues #488, #57, #235 and #149.
- **Changed:** `git diff --stat c5f8cab1` on this branch.

## Decisions still needed

1. **Owner (#235):** may staging start? Nothing here assumes it.
2. **Owner:** provider, plan and region. Then run `harden-database.sql` there on a disposable database, and accept or reject any gap.
3. **Owner, DevOps, Database Lead (#57):** `max_connections`, instances and deploy surge, pooler and mode, headroom.
   The pool size and role limit follow from ADR-057.
4. **Database Lead (#57):** role-level `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout`.
5. **Owner:** should staging and production refuse to start when `DATABASE_POOL_MAX` is unset?

## Readiness

- **#488:** the repository side is ready for a provider trial. Provisioning is **not** ready: it waits for decisions 1 to 3. Every
  acceptance criterion that needs a real server is still open.
- **#57:** the application side is ready to take values. The issue is **not** ready to close: decisions 3 and 4 are open.
