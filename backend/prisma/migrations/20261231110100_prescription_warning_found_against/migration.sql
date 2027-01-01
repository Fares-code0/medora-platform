-- migration-risk: reviewed
-- risk: adds one column with a constant default to prescription_safety_warnings; no row is read, rewritten or backfilled, and no index, constraint, policy or grant changes. The previous release ignores the column
-- lock-impact: ACCESS EXCLUSIVE on prescription_safety_warnings for a catalogue change (a constant default needs no table rewrite); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade over existing rows, rollback clean and refused, re-apply (test/db-derived-state.e2e-spec.ts)
--
-- #477: a safety warning is stored with the signature, but not what it was
-- found against. The notice "Recorded allergies not matched to this
-- medication" was therefore kept without the allergies it named.
--
-- What is stored is what the check made at the signature found the warning
-- against. For a notice, which needs no tick, this can include an entry added
-- after the check the doctor saw (#477, decision 8).
--
-- Rows stored before this keep an empty array, which means "not recorded":
-- the screen never raises a warning against nothing. They are not filled in,
-- because what was found at the time is not known.
--
-- Rollback: prisma/rollbacks/20261231110100_prescription_warning_found_against.down.sql
-- (refuses while a stored warning holds a value).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.prescription_safety_warnings
  ADD COLUMN found_against text[] NOT NULL DEFAULT ARRAY[]::text[];

COMMIT;
