-- Rollback of 20261220120000_staff_affiliation_employment_columns (#383 Part A).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Drops the permission_labels CHECK and the four per-hospital employment
-- columns. It REFUSES while any affiliation (ended included) has a value in
-- one of them: dropping the column would erase a hospital's own data.
-- Resolve those rows first.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.hospital_staff_affiliations
    WHERE title IS NOT NULL
       OR presence_status IS NOT NULL
       OR working_hours IS NOT NULL
       OR permission_labels IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'hospital_staff_affiliations holds per-hospital employment values; refusing to drop them';
  END IF;
END
$guard$;

ALTER TABLE public.hospital_staff_affiliations DROP CONSTRAINT IF EXISTS hospital_staff_affiliations_permission_labels_check;
ALTER TABLE public.hospital_staff_affiliations DROP COLUMN IF EXISTS permission_labels;
ALTER TABLE public.hospital_staff_affiliations DROP COLUMN IF EXISTS working_hours;
ALTER TABLE public.hospital_staff_affiliations DROP COLUMN IF EXISTS presence_status;
ALTER TABLE public.hospital_staff_affiliations DROP COLUMN IF EXISTS title;

COMMIT;
