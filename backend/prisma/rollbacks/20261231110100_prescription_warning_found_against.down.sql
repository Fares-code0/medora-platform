-- Rollback of 20261231110100_prescription_warning_found_against (#477).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Refuses while a stored warning says what it was found against: that is part
-- of the record of the signature. The previous release ignores the column, so
-- the application can be rolled back without this script.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.prescription_safety_warnings IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.prescription_safety_warnings WHERE found_against <> '{}') THEN
    RAISE EXCEPTION 'prescription_safety_warnings holds what warnings were found against; dropping the column would lose it'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

ALTER TABLE public.prescription_safety_warnings DROP COLUMN found_against;

COMMIT;
