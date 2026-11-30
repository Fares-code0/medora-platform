-- D-11 CONTRACT step: drop the global "one live primary per patient" index.
--
-- Safe only after 20261128140000 created the per-hospital and legacy indexes
-- (checked below — this migration refuses to drop the old rule otherwise) and
-- after the application stopped assuming a single global primary (same change:
-- the patient view now reads the primary at the viewer's hospital, and the
-- doctor roster counts live primary relationships instead of the global
-- `patients.assigned_doctor_id` shortcut, which is kept, not dropped).
BEGIN;

DO $guard$
BEGIN
  IF to_regclass('public.patient_doctor_assignments_one_live_primary_per_hospital') IS NULL
     OR to_regclass('public.patient_doctor_assignments_one_live_legacy_primary') IS NULL THEN
    RAISE EXCEPTION 'D-11: the per-hospital primary indexes are missing; apply 20261128140000 first';
  END IF;
END
$guard$;

DROP INDEX IF EXISTS public.patient_doctor_assignments_one_live_primary;

COMMIT;
