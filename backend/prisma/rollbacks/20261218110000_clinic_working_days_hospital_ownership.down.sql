-- Rollback of 20261218110000_clinic_working_days_hospital_ownership (#261).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the primary key (day) and drops RLS, the trigger, the indexes, the
-- FK, hospital_id and the surrogate id. It REFUSES while any row belongs to a
-- hospital: dropping hospital_id would erase that hospital's week, and the
-- restored key (day) admits one week only. Resolve those rows first.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.clinic_working_days WHERE hospital_id IS NOT NULL) THEN
    RAISE EXCEPTION 'clinic_working_days rows already belong to a hospital; resolve them before rolling back'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY IF EXISTS signed_tenant_context ON public.clinic_working_days;
DROP POLICY IF EXISTS clinic_working_days_delete ON public.clinic_working_days;
DROP POLICY IF EXISTS clinic_working_days_update ON public.clinic_working_days;
DROP POLICY IF EXISTS clinic_working_days_insert ON public.clinic_working_days;
DROP POLICY IF EXISTS clinic_working_days_read ON public.clinic_working_days;
ALTER TABLE public.clinic_working_days DISABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS hospitalscope_working_day_trg ON public.clinic_working_days;
DROP INDEX IF EXISTS public.clinic_working_days_hospital_day_key;
DROP INDEX IF EXISTS public.clinic_working_days_legacy_day_key;
ALTER TABLE public.clinic_working_days DROP CONSTRAINT IF EXISTS clinic_working_days_hospital_id_fkey;
ALTER TABLE public.clinic_working_days DROP COLUMN IF EXISTS hospital_id;
ALTER TABLE public.clinic_working_days DROP CONSTRAINT clinic_working_days_pkey;
ALTER TABLE public.clinic_working_days ADD CONSTRAINT clinic_working_days_pkey PRIMARY KEY (day);
ALTER TABLE public.clinic_working_days DROP COLUMN id;

COMMIT;
