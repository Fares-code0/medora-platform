-- migration-risk: reviewed
-- risk: blocking-index — a plain btree on patient_allergies (patient_id), built inside the transaction; nothing is rewritten and no constraint changes
-- lock-impact: SHARE lock on patient_allergies for the build (allergy inserts/updates wait, reads continue); lock_timeout 5s; the table is small next to patients (one row per recorded allergy)
-- rehearsal: disposable PostgreSQL 19 (localhost:5433) — fresh install and upgrade over synthetic data; EXPLAIN before/after below
--
-- G-10 (database readiness audit, 2026-12-16): patient_allergies had no usable
-- index on patient_id.
--
-- The only index leading with patient_id is patient_allergies_legacy_unique,
-- which is PARTIAL (hospital_medical_record_id IS NULL AND deleted_at IS NULL):
-- it serves legacy rows only. Every hospital-scoped allergy — the normal case
-- (1,203 of 1,206 rows in the rehearsal dataset) — is outside it, so each
-- per-patient allergy read scanned the whole table:
--   * the patient list and chart projection (`allergies: { where: { deletedAt: null } }`,
--     loaded as WHERE patient_id IN (…));
--   * the server-side allergy filter of GET /patients (G-3: EXISTS / NOT EXISTS).
-- Measured as the restricted runtime role under a signed hospital context, on a
-- 3,004-chart caseload: the allergy = none count ran a Nested Loop Anti Join
-- with a Seq Scan of patient_allergies repeated 3,004 times (~962 rows each):
-- 706 ms. With this index: Index Scan per patient, 14 ms.
--
-- The index is not partial: the reads above filter deleted_at IS NULL, which
-- stays a cheap filter on the few rows per patient, and the ON DELETE CASCADE
-- from patients (owner maintenance only) also benefits.
--
-- On a large production table the operator may build it without blocking
-- writers, OUTSIDE a transaction and BEFORE deploying this migration:
--     CREATE INDEX CONCURRENTLY IF NOT EXISTS "patient_allergies_patient_id_idx"
--       ON "patient_allergies" ("patient_id");
-- IF NOT EXISTS below then makes this migration a no-op, and the assertion
-- refuses an index an interrupted CONCURRENTLY build left INVALID.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS "patient_allergies_patient_id_idx" ON "patient_allergies" ("patient_id");

DO $assert$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'patient_allergies_patient_id_idx'
       AND c.relnamespace = 'public'::regnamespace
       AND i.indisvalid AND i.indisready
  ) THEN
    RAISE EXCEPTION 'patient_allergies_patient_id_idx exists but is not valid (interrupted CREATE INDEX CONCURRENTLY?): DROP INDEX CONCURRENTLY it and re-run'
      USING ERRCODE = '55000';
  END IF;
END
$assert$;

COMMIT;
