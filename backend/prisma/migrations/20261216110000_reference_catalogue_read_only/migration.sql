-- G-7 (database readiness audit, 2026-12-16): the global reference catalogues
-- are read-only for the runtime role, as docs/multi-hospital/RLS_DESIGN.md
-- (Appendix A) already says they are — "read-only reference for the runtime
-- role" — but no RLS backed that: the runtime role holds INSERT / UPDATE /
-- DELETE on them through provision-runtime-role.sql.
--
-- The twelve tables below have NO application writer (no create / update /
-- upsert / delete, nested or raw, anywhere in src/): they are written only by
-- migrations and seeds, which run as the table owner. They carry no
-- hospital_id / patient_id: their rows are global, and reading them is
-- unchanged.
--
-- Per table:
--   * ENABLE ROW LEVEL SECURITY (not FORCE: the owner — migrations, seeds,
--     the reference-cache seed bump — is exempt, as everywhere else);
--   * <table>_read: permissive FOR SELECT USING (true) — every reader that
--     could read before still can;
--   * signed_tenant_context: the same restrictive policy every RLS table
--     carries (global-hospital-policy-rls asserts it). context_ok() is true
--     for a session with no tenant context at all and for a correctly signed
--     one, so the only reads it removes are those under a forged context.
--   * No INSERT / UPDATE / DELETE policy: for a role bound by RLS, INSERT is
--     refused (42501) and UPDATE / DELETE affect no row.
--
-- Not covered here, by design: the seven global tables the application DOES
-- write (announcements, policies, document_templates, holidays,
-- clinic_working_days, departments, insurance_providers). Who may write them
-- is an ownership decision (audit G-7a), not a policy this migration may
-- invent.
--
-- Rollback: prisma/rollbacks/20261216110000_reference_catalogue_read_only.down.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $read_only$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'ai_prompt_templates', 'chronic_conditions', 'doctor_specialties', 'drug_interactions',
    'icd_codes', 'lab_analyte_specs', 'lab_test_catalogue', 'medication_monographs',
    'medication_strengths', 'medications', 'specialties', 'visit_types']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND c.relname = t AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'reference_catalogue_read_only: public.% already has Row-Level Security', t;
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT USING (true)', t || '_read', t);
    EXECUTE format(
      'CREATE POLICY signed_tenant_context ON public.%I AS RESTRICTIVE FOR ALL '
      'USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL) '
      'WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)', t);
  END LOOP;
END
$read_only$;

COMMIT;
