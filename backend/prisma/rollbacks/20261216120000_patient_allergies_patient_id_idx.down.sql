-- Rollback of 20261216120000_patient_allergies_patient_id_idx (G-10).
-- Safe at any time: only a derived index is removed (per-patient allergy reads
-- return to a sequential scan).
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS "patient_allergies_patient_id_idx";
COMMIT;
