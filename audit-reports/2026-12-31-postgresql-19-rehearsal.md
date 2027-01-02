# PostgreSQL 16 to 19: rehearsal of the runbook (2026-12-31)

**Not a production or staging result.** Everything ran on disposable local containers with synthetic reference data: 126 migrations,
154 tables, 361 rows. No provider was tested. The times show only that the steps work; they say nothing about a real database.

Runbook: [`docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`](../docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md). Servers: PostgreSQL 16.16 and 19.0,
client tools 19.0, a server time zone that is not UTC (`Africa/Cairo`), and an owner without superuser rights, except where noted.
The commands were taken from the runbook text; only the placeholders were filled in and the password prompts answered.

## Results

| # | What | Result |
|---|---|---|
| 1 | Section 14.2, steps 1 to 8, on an empty 19 server | Passed: `preflight PASSED`, exit 0, 3 warnings; `DRILL PASSED`, catalogue equal after normalisation, rows identical |
| 2 | 16 to 19 by dump and restore, sections 2, 4, 5 and 6 by hand, two servers | Passed after two corrections (below). 154 tables with identical rows. 9,468 catalogue lines, 48 of them the same expression written differently. Restore 1.0 s |
| 3 | 16 to 19 by `pg_upgrade --copy` (section 11), Debian 12 image to Debian 13 image | Passed. PostgreSQL warned `collation version mismatch` (2.36 recorded, 2.41 in use) and preflight refused the server. After section 11.1 it passed |
| 4 | `pg_upgrade --copy` from an **Alpine** 16 image to a Debian 19 image, one test table with a unique text index | **Index damaged, no warning, both versions equal.** 1,611 of 1,880 rows could not be found through the index, and `pg_amcheck` failed. After section 11.1: 0 missing, `pg_amcheck` clean |
| 5 | Section 3, point-in-time recovery on 19: base backup, archived WAL, a dropped table | Passed. Recovery stopped before the drop, the table was back, 154 tables equal to the live server. `pg_verifybackup` clean, 1.0 s |

## What the rehearsal corrected

- **Section 14.2** went from the migrations directly to preflight. Preflight cannot pass without the roles, the timeout, the hardening and the
  signing key. It is now a list of commands that can be followed.
- **Section 11** had no collation step. It is now section 11.1. Row 4 is why the **old** server must be asked before the upgrade: afterwards
  the new server alone looks correct.
- **Section 4, step 4** fails with `permission denied to alter role` once the owner has lost `CREATEROLE`, as this repository recommends.
- **Section 5, step 7** compared the rows after the role scripts, which add rows to `app_rls_private.privileged_operations`. The comparison could
  not be equal. It now comes first.
- `preflight.sql` now fails when the recorded collation version is not the one in use (`backend/test/preflight-collation.e2e-spec.ts`).

## Not covered

- A provider's own upgrade, backup or point-in-time recovery, and a server without a superuser (#488).
- Section 14.2, step 9, and the smoke test of section 6: no API was started.
- Uploaded files, a realistic amount of data, and the real recovery time and data loss (#112, #113).
- Shamail's confirmation of PostgreSQL 19 for production.
