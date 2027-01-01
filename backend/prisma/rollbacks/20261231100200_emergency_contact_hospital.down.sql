-- Rollback of 20261231100200_emergency_contact_hospital (ADR-065).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Roll back the application first, and stop all traffic. The old shape has one
-- list of contacts for all hospitals of a patient, so this REFUSES while a
-- patient with a contact has a record at another hospital than the contact's,
-- or a contact without a hospital and records at several, and while a patient
-- has two primary contacts. Removed contacts count too, and the release step
-- `rows-without-hospital.sql` does not list those. Otherwise nothing is lost: the patient has one
-- record, and applying the migration again gives the contacts back to it. The
-- old policies also show contacts to a hospital with a live access grant.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the checks, so that nothing changes after them.
-- The records too: dropping the foreign key takes the same lock on them.
LOCK TABLE public.hospital_medical_records IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.patient_emergency_contacts IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.patient_emergency_contacts c
   WHERE CASE WHEN c.hospital_id IS NULL
              THEN (SELECT count(*) FROM public.hospital_medical_records r WHERE r.patient_id = c.patient_id) > 1
              ELSE EXISTS (SELECT 1 FROM public.hospital_medical_records r
                            WHERE r.patient_id = c.patient_id AND r.hospital_id <> c.hospital_id) END;
  IF n > 0 THEN
    RAISE EXCEPTION '% emergency contact(s) would be shown to a hospital they do not belong to', n USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO n FROM (
    SELECT patient_id FROM public.patient_emergency_contacts WHERE is_primary
     GROUP BY patient_id HAVING count(*) > 1) AS twice;
  IF n > 0 THEN
    RAISE EXCEPTION '% patient(s) have two primary emergency contacts', n USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY IF EXISTS patient_emergency_contacts_one_hospital ON public.patient_emergency_contacts;
DROP TRIGGER IF EXISTS hospitalscope_patient_emergency_contacts_trg ON public.patient_emergency_contacts;
DROP INDEX IF EXISTS public.patient_emergency_contacts_legacy_one_primary;
DROP INDEX IF EXISTS public.patient_emergency_contacts_one_primary;
CREATE UNIQUE INDEX patient_emergency_contacts_one_primary
  ON public.patient_emergency_contacts (patient_id) WHERE is_primary;
-- The constraints and the index on them go with the columns.
ALTER TABLE public.patient_emergency_contacts
  DROP COLUMN IF EXISTS hospital_medical_record_id,
  DROP COLUMN IF EXISTS hospital_id;

COMMIT;
