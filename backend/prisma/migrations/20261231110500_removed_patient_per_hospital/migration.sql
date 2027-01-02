-- migration-risk: reviewed
-- risk: copies one date to the Hospital Medical Records of patients who were removed before 20261231100000; no row is added or deleted, and nothing that has a value is overwritten
-- lock-impact: row locks on those records only; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: upgrade with rows, and again after a rollback (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- A patient who was removed before a removal belonged to one hospital stays
-- removed everywhere (docs/multi-hospital/DATA_MODEL_CHANGES.md). That is
-- `patients.deleted_at`, which 20261231100000 left as it was. Lists and charts
-- that start from a clinical row ask the Hospital Medical Record instead, so
-- each record of such a patient gets the same date.
--
-- The patient's own row does not change: no booking opens such a record again.
--
-- No rollback file: the previous release does not read the column, and the
-- rollback of 20261231100000 gives each patient the same answer with or
-- without these dates.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- A role that Row-Level Security filters would copy only part of the rows.
SET LOCAL row_security = off;

UPDATE public.hospital_medical_records h
   SET deleted_at = p.deleted_at
  FROM public.patients p
 WHERE p.id = h.patient_id
   AND p.deleted_at IS NOT NULL
   AND h.deleted_at IS NULL;

COMMIT;
