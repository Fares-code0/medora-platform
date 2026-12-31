-- Rollback of 20261231090200_patient_insurance_number_encryption.
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Deploy the previous build first: this build reads the columns removed here.
--
-- Refuses while a number exists only in encrypted form (soft-deleted rows
-- included). The database cannot decrypt it, so dropping the column would
-- destroy it. After `npm run insurance:encrypt -- --confirm --clear-plain`
-- has cleared the plain column there is no rollback, only a fix forward.
-- Before that, every number is still in policy_number and nothing is lost.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.patient_insurance IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.patient_insurance WHERE policy_number IS NULL) THEN
    RAISE EXCEPTION 'patient_insurance holds numbers that exist only in encrypted form; this rollback would destroy them';
  END IF;
END
$guard$;

DROP TRIGGER patient_insurance_number_guard ON public.patient_insurance;
DROP FUNCTION public.patient_insurance_number_guard();

DROP TRIGGER patient_insurance_set_updated_at ON public.patient_insurance;
CREATE TRIGGER patient_insurance_set_updated_at
  BEFORE UPDATE ON public.patient_insurance
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP INDEX public.patient_insurance_patient_id_policy_number_hash_key;

ALTER TABLE public.patient_insurance
  DROP CONSTRAINT patient_insurance_policy_number_hash_format,
  DROP CONSTRAINT patient_insurance_policy_number_sealed_together,
  DROP CONSTRAINT patient_insurance_policy_number_present,
  ALTER COLUMN policy_number SET NOT NULL,
  DROP COLUMN policy_number_hash,
  DROP COLUMN policy_number_enc;

COMMIT;
