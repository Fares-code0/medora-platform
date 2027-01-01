-- Rollback of 20261231100500_treating_doctor_assignment (ADR-065).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Needed before an earlier build runs again. That build ends the assignments of
-- a removed patient, or of a doctor who leaves, as whoever does it. The policies
-- here hide those rows from it, so it would end none of them and report no error.
--
-- Roll back the application first, and stop all traffic. The old rule allows
-- one live assignment per patient and doctor for all hospitals together, so
-- this REFUSES while a doctor has two for the same patient. Changes no row.
-- The assignments made in the meantime stay: the old build reads them, and has
-- no screen that ends a single one.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check, so that nothing changes after it.
LOCK TABLE public.patient_doctor_assignments IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.patient_doctor_assignments WHERE revoked_at IS NULL
     GROUP BY patient_id, doctor_id HAVING count(*) > 1) AS twice;
  IF n > 0 THEN
    RAISE EXCEPTION '% doctor(s) have two live assignments for one patient', n USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP TRIGGER patient_doctor_assignments_only_ends ON public.patient_doctor_assignments;
DROP FUNCTION app_rls.assignment_only_ends();
DROP POLICY patient_doctor_assignments_who_deletes ON public.patient_doctor_assignments;
DROP POLICY patient_doctor_assignments_who_ends ON public.patient_doctor_assignments;
DROP POLICY patient_doctor_assignments_who_assigns ON public.patient_doctor_assignments;

CREATE UNIQUE INDEX patient_doctor_assignments_one_live_per_pair
  ON public.patient_doctor_assignments (patient_id, doctor_id) WHERE revoked_at IS NULL;
DROP INDEX public.patient_doctor_assignments_one_live_legacy_pair;
DROP INDEX public.patient_doctor_assignments_one_live_per_hospital;

COMMIT;
