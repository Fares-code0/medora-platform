# Migration risk policy and review gate (#116)

Every new migration is checked in CI against the migration safety checklist that
`docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md` §8 already requires. The gate is
`npm --prefix backend run db:migration-risk`, in the `backend` CI job. A **high** finding
fails the pull request until the migration carries a **review header**.

**Scope.**
- Checked: migrations newer than `20261212120000_messages_author_sent_at_idx` (`BASELINE` in `prisma/migration-risk.ts`).
- Not checked: the applied migrations before it. They are **grandfathered** and never rewritten to satisfy the gate; a migration that has been applied anywhere is not edited (CLAUDE.md).
- `npm run db:migration-risk -- --all` reports on every migration as a calibration view, and never fails.

## Severity and rules

| Rule | Severity | Runbook §8 item | What it catches |
|---|---|---|---|
| `transaction` | high | wrapped in `BEGIN; … COMMIT;` | Prisma adds no transaction; a mid-way failure would leave a half-applied migration |
| `concurrent-alone` | high | `CONCURRENTLY` in a file of its own | `CREATE INDEX CONCURRENTLY` with other statements, or inside `BEGIN … COMMIT` |
| `blocking-index` | high | indexes on large tables | A non-concurrent `CREATE INDEX` on a table that existed before the migration: writes wait for the whole build |
| `validate-separately` | high | new CHECK/FK: `NOT VALID`, then `VALIDATE` | A CHECK or FOREIGN KEY added to an existing table without `NOT VALID`: a full scan under ACCESS EXCLUSIVE |
| `unique-existing` | high | new UNIQUE: data pre-check | A UNIQUE or PRIMARY KEY constraint added to an existing table |
| `rewrite` | high | `ALTER TYPE` / `SET NOT NULL` | Column type change, `SET NOT NULL`, or a `NOT NULL` column without a default on an existing table |
| `destructive` | high | expand → migrate → contract (`ROLLBACK_PROCEDURE.md` §2) | `DROP TABLE`, `DROP COLUMN`, `RENAME` |
| `data-rewrite` | high | rehearsed with timings | `UPDATE` / `DELETE` on an existing table: the duration grows with the table |
| `definer-search-path` | high | SECURITY DEFINER: `SET search_path` | A SECURITY DEFINER function without a pinned `search_path` |
| `explicit-lock` | medium | lock level known | `LOCK TABLE`: reported, so the reviewer sees it |
| `session-time` | medium | no session-dependent expressions | `now()::date`, `current_date`: pin `AT TIME ZONE 'UTC'` |

Medium findings are printed and never fail the gate.

The scan is textual. Comments and dollar-quoted bodies (function code) are removed first, so a PL/pgSQL
`UPDATE` inside a function is not counted. It cannot see dynamic SQL in a `DO` block. **It is a gate for
review, not a proof of safety.** The reviewer still reads the migration.

## The review header (override)

A migration with a high finding passes only when it starts with all four lines, each non-empty:

```sql
-- migration-risk: reviewed
-- risk: <which findings, and why they are acceptable here>
-- lock-impact: <locks taken, on which tables, expected duration>
-- rehearsal: <where it was rehearsed and the timing, e.g. "disposable PG19, 120k synthetic rows: 1.4 s">
```

The pull request reviewer checks that the header is true. A header is never added to silence the gate
without that evidence.

## Rehearsal: synthetic or sanitized data only

High-risk migrations are rehearsed before merge, on a **disposable** database. Acceptable data sources:
- a fresh `db:deploy` plus `db:seed`;
- the synthetic perf dataset (`backend/perf/dataset/generate.ts`);
- a synthetic bulk insert for the table at risk.

**Never real patient data.** A rehearsal on a restored production copy happens only inside the production
boundary, with approval: `audit-reports/2026-12-12-issue-235-production-readiness.md` §3. Record the timing and
the locks observed (`pg_locks`) in the `rehearsal:` line.

## Timeouts and sequencing

- Deploy with `PGOPTIONS='-c lock_timeout=5s -c statement_timeout=0' npm run db:deploy` (runbook §8). DDL then fails fast instead of queueing behind a long transaction. Retry at a quieter moment; never raise the timeout blindly.
- Inside a migration that must lock: `SET LOCAL lock_timeout = '5s';`, then `LOCK TABLE …` up front, as `20261212100000` and `20261212110000` do.
- Order: migrations, then re-provision the runtime role, then the matching application build, then the post-apply checks. See `#235`'s plan, §4.3–4.5, for the per-migration lock profile of the current chain.
- A failed migration is atomic when wrapped. Recover with `prisma migrate resolve --rolled-back <name>`, then redeploy (runbook §7).
