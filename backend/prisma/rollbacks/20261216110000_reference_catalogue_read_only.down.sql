-- Rollback of 20261216110000_reference_catalogue_read_only (G-7).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Returns the twelve reference catalogues to "no RLS": the runtime role can
-- write them again through its table privileges. Safe at any time: no row is
-- touched.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $undo$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ai_prompt_templates', 'chronic_conditions', 'doctor_specialties', 'drug_interactions',
    'icd_codes', 'lab_analyte_specs', 'lab_test_catalogue', 'medication_monographs',
    'medication_strengths', 'medications', 'specialties', 'visit_types']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS signed_tenant_context ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
  END LOOP;
END
$undo$;

COMMIT;
