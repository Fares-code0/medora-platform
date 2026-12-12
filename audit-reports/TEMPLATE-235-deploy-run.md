# #235 deployment verification run: <environment> (<date>)

> Copy this file to `audit-reports/<YYYY-MM-DD>-issue-235-<environment>.md` for each run.
> Never paste patient data. The runner output contains none (ledger, pass/fail lines, catalog facts, counts).

| Field | Value |
|---|---|
| Environment | <staging / production / restored copy of production on …> |
| Approval | <who approved, link to the approval, date> |
| Operator / rollback owner | <names> |
| Window | <start–end, timezone> |
| PostgreSQL version | <SHOW server_version> |
| Application build / commit | <image tag, git sha> |
| Backup | <file/id, checksum, restore verified on <date> in <duration>> |
| PITR target | <time> |

## 1. Before (read-only)
- `prisma migrate status` (owner):
  ```
  <output>
  ```
- `OWNER_URL=… RUNTIME_ROLE=… OWNER_ROLE=… bash backend/prisma/roles/verify-patient-scope-deploy.sh pre`:
  ```
  <output: ledger, PENDING list, PASS/SKIP/FAIL lines, counts>
  ```
- Decision to proceed: <yes/no, by whom>

## 2. Deploy
- Command: `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy` (owner)
- Started / finished: <times>; duration: <s>
- Output:
  ```
  <applied migration names; any error>
  ```
- Runtime role re-provisioned (`provision-runtime-role.sql`): <time, result>

## 3. After (read-only)
- `bash backend/prisma/roles/verify-patient-scope-deploy.sh post`:
  ```
  <output: both post-apply checks PASS>
  ```
- `prisma migrate status`: <up to date>
- `_prisma_migrations`: <applied / failed / rolled-back counts from the runner header>

## 4. Runtime-role smoke test (test accounts only)
| Check | Result |
|---|---|
| App boots (runtime-role boot check) | |
| `GET /me/appointments`, detail with events | |
| `GET /me/lab-orders` | |
| Reschedule request create / withdraw | |
| Patient cancellation | |
| Staff file download | |
| Patient sees no clinical-table content | |
| Error rate / 503s for 1 h after deploy | |

## 5. Deviations, rollbacks, follow-ups
<none / details>
