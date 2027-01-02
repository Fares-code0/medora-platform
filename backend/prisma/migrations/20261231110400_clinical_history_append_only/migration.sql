-- migration-risk: reviewed
-- risk: additive restrictive policies only; no data or constraint changes. They narrow what the runtime role may do on twenty-one clinical tables: no UPDATE on six history tables, no DELETE on fifteen tables. No statement of the application does either (see below), so the previous release runs unchanged
-- lock-impact: brief ACCESS EXCLUSIVE on each table for CREATE POLICY (catalog only, no scan), held together until the commit; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback and re-apply (test/rls-clinical-write-policies.e2e-spec.ts, test/db-privilege-signed-context.e2e-spec.ts)
--
-- The history of a clinical row is written once, and a clinical row is retired,
-- not removed (docs/multi-hospital/OWNER_DECISIONS.md, "soft delete", #278).
-- 20261205110100 put the second rule into the database for the clinical roots
-- and their history. This migration extends it to the tables below, in the same
-- way:
--
--   A. `<table>_no_update` on the history tables: an entry that can be changed
--      is not a history. The application only inserts there (searched in src/,
--      raw SQL included, 2027-01-01).
--   B. `<table>_no_hard_delete` on the clinical rows that hang on a patient, a
--      medical record, a lab order or a prescription. The application sets
--      `deleted_at` or a status (same search: no `.delete(`, `.deleteMany(` or
--      `DELETE FROM` on them).
--
-- Left out of B on purpose, because the application does delete there:
-- `prescription_safety_warnings`, which a signature replaces
-- (prescription.repository.ts, writeWarnings).
--
-- As in 20261205110100: RESTRICTIVE with USING (false), so no scope, `system`
-- included, passes as a role bound by RLS; a refused statement affects 0 rows.
-- The table owner (migrations, maintenance) is exempt, and so are foreign key
-- actions: a removed account still leaves its entries without its id.
--
-- Rollback: prisma/rollbacks/20261231110400_clinical_history_append_only.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guards$
DECLARE
  g record;
BEGIN
  FOR g IN
    SELECT t, 'no_update' AS suffix, 'UPDATE' AS command FROM unnest(ARRAY[
      'record_versions','record_timeline_events','lab_timeline_events',
      'prescription_timeline_events','prescription_history_entries','appointment_events']) t
    UNION ALL
    SELECT t, 'no_hard_delete', 'DELETE' FROM unnest(ARRAY[
      -- of a patient at one hospital
      'patient_notes','patient_allergies','patient_medications','patient_medical_history',
      'patient_vital_signs','patient_clinical_alerts','patient_documents','patient_studies',
      'hospital_medical_record_conditions',
      -- of a medical record, a lab order, a prescription
      'record_notes','record_allergies','record_medications','record_attachments',
      'lab_attachments','prescription_notes']) t
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c
                    WHERE c.oid = to_regclass(format('public.%I', g.t)) AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'clinical_history_append_only: public.% has no Row-Level Security', g.t;
    END IF;
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR %s USING (false)',
                   g.t || '_' || g.suffix, g.t, g.command);
  END LOOP;
END
$guards$;

COMMIT;
