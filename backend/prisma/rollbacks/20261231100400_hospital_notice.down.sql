-- Rollback of 20261231100400_hospital_notice (ADR-065).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Seldom needed: an earlier build works with the migration installed, and the
-- older rollback files do not ask for this one.
--
-- Roll back the application first, and stop all traffic and jobs. The old rule
-- has no place for a notice of a hospital that is about no patient, so this
-- REFUSES while there is one. Those are the daily summaries: a number of open
-- results and nothing else. Who received each is in the audit trail
-- (`lab_result.critical_summary_sent`). Whoever decides that they can go
-- removes them (hospital_id IS NOT NULL AND hospital_medical_record_id IS NULL)
-- and runs this again. This file deletes nothing.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check, so that nothing changes after it.
LOCK TABLE public.notifications IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.notifications
   WHERE hospital_id IS NOT NULL AND hospital_medical_record_id IS NULL;
  IF n > 0 THEN
    RAISE EXCEPTION '% notice(s) belong to a hospital and to no patient', n USING ERRCODE = '55000';
  END IF;
END
$guard$;

ALTER TABLE public.notifications
  DROP CONSTRAINT notifications_hospital_id_fkey,
  DROP CONSTRAINT notifications_hospital_scope_pair_check,
  ADD CONSTRAINT notifications_hospital_scope_pair_check CHECK (
    (hospital_id IS NULL) = (hospital_medical_record_id IS NULL)
    AND (hospital_id IS NULL OR patient_id IS NOT NULL));

COMMIT;
