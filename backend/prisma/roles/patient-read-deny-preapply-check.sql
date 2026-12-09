-- ════════════════════════════════════════════════════════════════════════
-- #84 pre-apply checks: run BEFORE migration
-- 20261208100000_patient_scope_clinical_read_deny in every environment.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role, tokens replaced, e.g.:
--
--   sed -e 's/__RUNTIME_ROLE__/medora_app/g' -e 's/__OWNER_ROLE__/medora/g' \
--     patient-read-deny-preapply-check.sql | psql "<owner connection>" -v ON_ERROR_STOP=1
--
-- It raises on the first failed check, so psql exits non-zero, and prints
-- "patient-read-deny pre-apply checks passed" otherwise. A failure means STOP:
-- do not apply the migration and do not weaken the check.
--
-- 1. The 15 parents the migration rewrites each have exactly one PERMISSIVE
--    SELECT policy, `<t>_read`, whose patient arm is the one the migration
--    removes (or already removed: the migration is idempotent), and no other
--    permissive SELECT/ALL policy that would still admit a patient.
-- 2. The four lab_orders children, patient_chronic_conditions and lab_orders
--    have their single `_read` policy in the shape the migration expects.
-- 3. The 31 RESTRICTIVE `<t>_deny_patient_scope` policies of 20261205100000
--    are present (the migration relies on them staying; it does not recreate
--    them).
-- 4. `conversations_read`, the other consumer of the patient arm, still has
--    its patient arm (the migration must leave it alone) and
--    app_rls.clinical_visible exists unchanged in shape.
-- 5. The runtime role neither bypasses RLS nor is a superuser; the owner runs
--    this and owns the tables.
-- Informational (NOTICE, not a failure): how many lab_orders rows have a
-- patient and no hospital (#17). After the migration a patient scope no longer
-- sees them (the application never served them).

DO $pr_check$
DECLARE
  found text;
  n integer;
  parents constant text[] := ARRAY[
    'medical_records', 'prescriptions', 'patient_allergies', 'patient_medications',
    'patient_clinical_alerts', 'patient_doctor_assignments', 'patient_documents',
    'patient_medical_history', 'patient_notes', 'patient_studies', 'patient_vital_signs',
    'hospital_medical_record_conditions', 'queue_entries', 'waiting_room_entries',
    'hospital_medical_records'];
  t text;
  r record;
BEGIN
  -- 1 ─────────────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY parents LOOP
    SELECT string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) INTO found
      FROM pg_policies
     WHERE schemaname = 'public' AND tablename = t AND permissive = 'PERMISSIVE' AND cmd IN ('SELECT', 'ALL');
    IF found IS DISTINCT FROM t || '_read:SELECT' THEN
      RAISE EXCEPTION 'patient-read-deny check 1 failed: permissive SELECT/ALL policies on % are [%]', t, found;
    END IF;
    SELECT qual INTO r FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_read';
    IF r.qual !~ 'WHEN ''system''::text THEN true' OR r.qual !~ 'WHEN ''hospital''::text THEN' THEN
      RAISE EXCEPTION 'patient-read-deny check 1 failed: %_read has no system/hospital arms: %', t, r.qual;
    END IF;
    IF r.qual ~ 'current_patient_id' AND r.qual !~
       'WHEN ''patient''::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\) AS current_patient_id\)\)' THEN
      RAISE EXCEPTION 'patient-read-deny check 1 failed: %_read has an unrecognised patient arm: %', t, r.qual;
    END IF;
  END LOOP;

  -- 2 ─────────────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY ARRAY['lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events',
                           'patient_chronic_conditions', 'lab_orders'] LOOP
    SELECT string_agg(policyname || ':' || cmd, ',' ORDER BY policyname) INTO found
      FROM pg_policies
     WHERE schemaname = 'public' AND tablename = t AND permissive = 'PERMISSIVE' AND cmd IN ('SELECT', 'ALL');
    IF found IS DISTINCT FROM t || '_read:SELECT' THEN
      RAISE EXCEPTION 'patient-read-deny check 2 failed: permissive SELECT/ALL policies on % are [%]', t, found;
    END IF;
  END LOOP;
  SELECT qual INTO r FROM pg_policies WHERE schemaname = 'public' AND policyname = 'lab_orders_read';
  IF r.qual !~ 'WHEN ''patient''::text THEN \(\(?patient_id = \( SELECT app_rls\.current_patient_id\(\) AS current_patient_id\)\)' THEN
    RAISE EXCEPTION 'patient-read-deny check 2 failed: lab_orders_read has no recognisable patient arm: %', r.qual;
  END IF;

  -- 3 ─────────────────────────────────────────────────────────────────────
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND policyname LIKE '%\_deny\_patient\_scope' AND permissive = 'RESTRICTIVE' AND cmd = 'ALL';
  IF n < 31 THEN
    RAISE EXCEPTION 'patient-read-deny check 3 failed: % RESTRICTIVE _deny_patient_scope policies (expected >= 31); apply 20261205100000 first', n;
  END IF;

  -- 4 ─────────────────────────────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND policyname = 'conversations_read'
                    AND qual ~ 'WHEN ''patient''::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\)') THEN
    RAISE EXCEPTION 'patient-read-deny check 4 failed: conversations_read has no patient arm of the expected shape';
  END IF;
  IF to_regprocedure('app_rls.clinical_visible(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION 'patient-read-deny check 4 failed: app_rls.clinical_visible(uuid, uuid) is missing';
  END IF;

  -- 5 ─────────────────────────────────────────────────────────────────────
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__RUNTIME_ROLE__' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'patient-read-deny check 5 failed: __RUNTIME_ROLE__ is a superuser or bypasses RLS';
  END IF;
  IF current_user::regrole <> '__OWNER_ROLE__'::regrole THEN
    RAISE EXCEPTION 'patient-read-deny check 5 failed: run as the owner role __OWNER_ROLE__, not %', current_user;
  END IF;
  SELECT string_agg(c.oid::regclass::text, ', ') INTO found
    FROM pg_class c
   WHERE c.oid = ANY (SELECT format('public.%I', x)::regclass FROM unnest(parents || ARRAY[
           'lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events',
           'patient_chronic_conditions', 'lab_orders']) x)
     AND (c.relowner <> '__OWNER_ROLE__'::regrole OR NOT c.relrowsecurity);
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'patient-read-deny check 5 failed: not owned by __OWNER_ROLE__ or RLS not enabled: %', found;
  END IF;

  SELECT count(*) INTO n FROM public.lab_orders WHERE hospital_id IS NULL AND patient_id IS NOT NULL;
  RAISE NOTICE 'lab_orders rows with a patient and no hospital (patient scope will stop seeing them): %', n;
  RAISE NOTICE 'patient-read-deny pre-apply checks passed';
END
$pr_check$;
