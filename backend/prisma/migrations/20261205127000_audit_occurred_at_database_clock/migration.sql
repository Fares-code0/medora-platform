-- D-03 follow-up: the audit ledger's timestamp comes from the database clock.
--
-- 20261205121000 made the Prisma model `occurredAt @default(dbgenerated(...))`
-- so the application never supplies its own clock; the column kept its
-- original `DEFAULT CURRENT_TIMESTAMP`, which PostgreSQL reports back as a
-- plain `now()` default — so `prisma migrate diff` (npm run db:check) saw a
-- permanent difference. `statement_timestamp()` is read back verbatim, keeps
-- the intent (database clock, never the app's), and is at least as precise
-- for a ledger: the time the INSERT statement started, not the transaction.
--
-- Catalog-only (ALTER COLUMN … SET DEFAULT on the partitioned parent recurses
-- to its partitions; no table rewrite, no row changed).
BEGIN;
ALTER TABLE public.audit_events ALTER COLUMN occurred_at SET DEFAULT statement_timestamp();
COMMIT;
