# PR-68 migration deploy: run record (TEMPLATE)

Copy this file to `audit-reports/<YYYY-MM-DD>-pr68-deploy-<environment>.md`, one per environment and run,
and fill it in from the operator's real terminal output. Do not fill in a run that was not performed, and
never edit the check scripts to make them pass. Procedure: `docs/multi-hospital/DATABASE_ROLES.md` §5 step 6a
(issue #70). Applying these migrations needs the approval of the environment's owner.

| Field                     | Value |
| ------------------------- | ----- |
| Environment               |       |
| Date and time (UTC)       |       |
| Operator                  |       |
| Approver                  |       |
| Git commit deployed       |       |
| Owner role / runtime role |       |
| Maintenance window        | start - end |

## 1. `prisma migrate status` (before)

```text
<paste output; pending among: 20261126100000, 20261126110000, 20261126120000, 20261127120000; no failed row>
```

## 2. R-14 duplicate preflight (`pr68-preapply-check.sql`)

```text
<paste output; expected last line: PR-68 R-14 pre-apply check passed>
```

## 3. `r02-preapply-check.sql`

```text
<paste output; expected: R-02 pre-apply checks passed>
```

## 4. `db:deploy` (owner role)

```text
<paste output>
```

## 5. `r02-postapply-check.sql`

```text
<paste output; expected: R-02 post-apply checks passed>
```

## 6. `_prisma_migrations` rows (after)

```sql
SELECT migration_name, started_at, finished_at, rolled_back_at, applied_steps_count
  FROM _prisma_migrations
 WHERE migration_name IN ('20261126100000_patient_appointment_actions',
                          '20261126110000_patient_account_link_codes',
                          '20261126120000_patient_ai',
                          '20261127120000_r02_patient_clinical_files_deny')
 ORDER BY migration_name;
```

```text
<paste the rows>
```

## 7. Runtime-role smoke test

| Request                  | Result (status, notes) |
| ------------------------ | ---------------------- |
| `GET /me/appointments`   |                        |
| `GET /me/lab-orders`     |                        |
| A staff file download    |                        |

## 8. Outcome

- [ ] All checks passed and all four migrations finished.
- [ ] A check failed or a migration failed (describe, and the repair performed, per §5 step 7):

Notes:
