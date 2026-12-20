-- Rollback of 20261218100000_holidays_hospital_ownership (#261).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the global UNIQUE (name, date) and drops RLS, the trigger, the FK
-- and the column. It REFUSES while any holiday belongs to a hospital: dropping
-- the column would erase that ownership, and two hospitals' rows could collide
-- under the global key. Resolve those rows first.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.holidays WHERE hospital_id IS NOT NULL) THEN
    RAISE EXCEPTION 'holidays rows already belong to a hospital; resolve them before rolling back'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY IF EXISTS signed_tenant_context ON public.holidays;
DROP POLICY IF EXISTS holidays_tenant ON public.holidays;
ALTER TABLE public.holidays DISABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS hospitalscope_holiday_trg ON public.holidays;
DROP INDEX IF EXISTS public.holidays_hospital_name_date_key;
DROP INDEX IF EXISTS public.holidays_name_date_key;
CREATE UNIQUE INDEX holidays_name_date_key ON public.holidays (name, date);
ALTER TABLE public.holidays DROP CONSTRAINT IF EXISTS holidays_hospital_id_fkey;
ALTER TABLE public.holidays DROP COLUMN IF EXISTS hospital_id;

COMMIT;
