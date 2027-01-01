-- Rollback of 20261231110200_emergency_contact_primary_replaced (#574).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- The earlier build works with the newer indexes, so the application can be
-- rolled back without this script. It REFUSES once a removed primary contact
-- was replaced: the old indexes count the removed one too, and which of the two
-- should stop saying that it was the primary one is not for a script to choose.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.patient_emergency_contacts IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.patient_emergency_contacts WHERE is_primary
     GROUP BY patient_id, hospital_medical_record_id HAVING count(*) > 1) AS twice;
  IF n > 0 THEN
    RAISE EXCEPTION '% patient(s) have a primary emergency contact in place of a removed one', n USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP INDEX public.patient_emergency_contacts_one_primary;
CREATE UNIQUE INDEX patient_emergency_contacts_one_primary
  ON public.patient_emergency_contacts (hospital_medical_record_id)
  WHERE is_primary AND hospital_medical_record_id IS NOT NULL;

DROP INDEX public.patient_emergency_contacts_legacy_one_primary;
CREATE UNIQUE INDEX patient_emergency_contacts_legacy_one_primary
  ON public.patient_emergency_contacts (patient_id)
  WHERE is_primary AND hospital_medical_record_id IS NULL;

COMMIT;
