-- ════════════════════════════════════════════════════════════════════════
-- Pre-apply checks: run BEFORE migration
-- 20261204130000_rls_clinical_write_policies (#69, #85) in every environment.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role:
--
--   psql "<owner connection>" -v ON_ERROR_STOP=1 \
--     -f prisma/roles/rls-clinical-write-preapply-check.sql
--
-- It raises on the first failed check, so psql exits non-zero, and prints
-- "RLS clinical write pre-apply checks passed" otherwise. A failure means STOP:
-- do not apply the migration and do not weaken the check. It verifies that the
-- policies the migration drops exist with the expected names, commands and
-- expressions, and that nothing it creates exists yet.
--
-- 1. Each of the 17 clinical parents carries exactly `<t>_read` (SELECT) and
--    `<t>_insert`, `<t>_update`, `<t>_delete`, all four built on
--    `app_rls.clinical_writable(hospital_id, patient_id)` (reads: `clinical_visible`).
-- 2. Each of the 19 clinical children and 3 identity children carries exactly
--    one policy, `<child>_via_<parent>` (FOR ALL), with the full USING and
--    WITH CHECK expression the original migration created.
-- 3. `patients` carries `patients_read`, `patients_insert`, `patients_update`
--    and `patients_delete`; `patients_update` has the full original expression
--    (with its patient branch).
-- 4. None of the objects the migration creates exists, `app_rls.clinical_writable`
--    exists, and the runtime-role tables are owned by the caller without FORCE RLS.
-- 5. (#169 review L-c) Every table above exists with row level security ENABLED,
--    and every policy on them applies TO PUBLIC (`polroles` = {0}), as the
--    original migration created them. Checks 1-3 compare names, commands and
--    expressions only: a policy drifted to `TO <role>`, or RLS switched off,
--    would have passed them.

DO $rls_write_check$
DECLARE
  t text;
  child text;
  parent text;
  fk text;
  found text;
  expected text;
  tables text[];
BEGIN
  -- 1 ─────────────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY ARRAY[
    'appointments','lab_orders','medical_records','patient_doctor_assignments','prescriptions',
    'hospital_medical_record_conditions','patient_allergies','patient_clinical_alerts','patient_documents',
    'patient_medical_history','patient_medications','patient_notes','patient_studies','patient_vital_signs',
    'hospital_medical_records','queue_entries','waiting_room_entries']
  LOOP
    SELECT string_agg(polname::text || ':' || polcmd::text || ':' || polpermissive::text || ':'
                      || coalesce(pg_get_expr(polqual, polrelid), '') || ':'
                      || coalesce(pg_get_expr(polwithcheck, polrelid), ''),
                      ',' ORDER BY polname)
      INTO found FROM pg_policy WHERE polrelid = format('public.%I', t)::regclass;
    expected :=
         t || '_delete:d:true:app_rls.clinical_writable(hospital_id, patient_id):,'
      || t || '_insert:a:true::app_rls.clinical_writable(hospital_id, patient_id),'
      || t || '_read:r:true:app_rls.clinical_visible(hospital_id, patient_id):,'
      || t || '_update:w:true:app_rls.clinical_writable(hospital_id, patient_id):app_rls.clinical_writable(hospital_id, patient_id)';
    IF found IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'RLS write check 1 failed: policies on public.% are [%]', t, found;
    END IF;
  END LOOP;

  -- 2 ─────────────────────────────────────────────────────────────────────
  -- Name, command, and the full USING / WITH CHECK expression (as pg_get_expr prints them).
  FOR child, parent, fk IN SELECT * FROM (VALUES
    ('record_allergies','medical_records','record_id'),('record_attachments','medical_records','record_id'),
    ('record_diagnoses','medical_records','record_id'),('record_issue_reports','medical_records','record_id'),
    ('record_medications','medical_records','record_id'),('record_notes','medical_records','record_id'),
    ('record_timeline_events','medical_records','record_id'),('record_treatment_plan_items','medical_records','record_id'),
    ('record_versions','medical_records','record_id'),
    ('lab_results','lab_orders','lab_order_id'),('lab_specimens','lab_orders','lab_order_id'),
    ('lab_attachments','lab_orders','lab_order_id'),('lab_timeline_events','lab_orders','lab_order_id'),
    ('prescription_history_entries','prescriptions','prescription_id'),('prescription_notes','prescriptions','prescription_id'),
    ('prescription_safety_warnings','prescriptions','prescription_id'),('prescription_timeline_events','prescriptions','prescription_id'),
    ('appointment_events','appointments','appointment_id'),('appointment_reschedule_proposals','appointments','appointment_id'),
    ('patient_emergency_contacts','patients','patient_id'),('patient_insurance','patients','patient_id'),
    ('patient_chronic_conditions','patients','patient_id')) AS m(c, p, f)
  LOOP
    expected := format(E'(EXISTS ( SELECT 1\n   FROM %s p\n  WHERE (p.id = %s.%s)))', parent, child, fk);
    SELECT string_agg(polname::text || ':' || polcmd::text || ':' || polpermissive::text || ':'
                      || coalesce(pg_get_expr(polqual, polrelid), '') || ':'
                      || coalesce(pg_get_expr(polwithcheck, polrelid), ''), ',' ORDER BY polname)
      INTO found FROM pg_policy WHERE polrelid = format('public.%I', child)::regclass;
    expected := child || '_via_' || (CASE parent WHEN 'patients' THEN 'patient' ELSE parent END)
                || ':*:true:' || expected || ':' || expected;
    IF found IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'RLS write check 2 failed: policies on public.% are [%]', child, found;
    END IF;
  END LOOP;

  -- 3 ─────────────────────────────────────────────────────────────────────
  SELECT string_agg(polname::text || ':' || polcmd::text || ':' || polpermissive::text, ',' ORDER BY polname)
    INTO found FROM pg_policy WHERE polrelid = 'public.patients'::regclass;
  IF found IS DISTINCT FROM
     'patients_delete:d:true,patients_insert:a:true,patients_read:r:true,patients_update:w:true' THEN
    RAISE EXCEPTION 'RLS write check 3 failed: policies on public.patients are [%]', found;
  END IF;
  SELECT pg_get_expr(polqual, polrelid) || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '') INTO found
    FROM pg_policy WHERE polrelid = 'public.patients'::regclass AND polname = 'patients_update';
  IF found IS DISTINCT FROM
     E'((app_rls.scope() = ''system''::text) OR ((app_rls.scope() = ''patient''::text) AND (id = app_rls.current_patient_id())) OR ((app_rls.scope() = ''hospital''::text) AND (EXISTS ( SELECT 1\n   FROM hospital_medical_records h\n  WHERE ((h.patient_id = patients.id) AND (h.hospital_id = app_rls.current_hospital_id()))))))|' THEN
    RAISE EXCEPTION 'RLS write check 3 failed: patients_update is not the expected expression: [%]', found;
  END IF;

  -- 4 ─────────────────────────────────────────────────────────────────────
  IF to_regprocedure('app_rls.clinical_writable(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'RLS write check 4 failed: app_rls.clinical_writable(uuid, uuid) is missing';
  END IF;
  IF to_regprocedure('app_rls.clinical_staff_writable(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('app_rls.appointments_patient_cancel_guard()') IS NOT NULL
     OR to_regprocedure('app_rls.appointment_reschedule_proposals_patient_guard()') IS NOT NULL THEN
    RAISE EXCEPTION 'RLS write check 4 failed: a function this migration creates already exists';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.appointments'::regclass
                AND tgname = 'appointments_a_patient_cancel_guard') THEN
    RAISE EXCEPTION 'RLS write check 4 failed: trigger appointments_a_patient_cancel_guard already exists';
  END IF;
  SELECT string_agg(c.oid::regclass::text || ' (owner ' || c.relowner::regrole::text
                    || CASE WHEN c.relforcerowsecurity THEN ', FORCE RLS' ELSE '' END || ')', ', ')
    INTO found
    FROM pg_class c
   WHERE c.oid = ANY (ARRAY['public.appointments'::regclass, 'public.patients'::regclass])
     AND (c.relowner <> current_user::regrole OR c.relforcerowsecurity);
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'RLS write check 4 failed: not owned by the running role without FORCE RLS: %', found;
  END IF;

  -- 5 ─────────────────────────────────────────────────────────────────────
  tables := ARRAY[
    'appointments','lab_orders','medical_records','patient_doctor_assignments','prescriptions',
    'hospital_medical_record_conditions','patient_allergies','patient_clinical_alerts','patient_documents',
    'patient_medical_history','patient_medications','patient_notes','patient_studies','patient_vital_signs',
    'hospital_medical_records','queue_entries','waiting_room_entries',
    'record_allergies','record_attachments','record_diagnoses','record_issue_reports','record_medications',
    'record_notes','record_timeline_events','record_treatment_plan_items','record_versions',
    'lab_results','lab_specimens','lab_attachments','lab_timeline_events',
    'prescription_history_entries','prescription_notes','prescription_safety_warnings','prescription_timeline_events',
    'appointment_events','appointment_reschedule_proposals',
    'patient_emergency_contacts','patient_insurance','patient_chronic_conditions','patients'];
  SELECT string_agg(m.t, ', ' ORDER BY m.t) INTO found
    FROM unnest(tables) AS m(t)
   WHERE NOT EXISTS (SELECT 1 FROM pg_class c
                      WHERE c.relnamespace = 'public'::regnamespace AND c.relname = m.t AND c.relrowsecurity);
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'RLS write check 5 failed: missing, or row level security not enabled: %', found;
  END IF;
  SELECT string_agg(format('%s.%s TO %s', c.relname, p.polname,
                           (SELECT string_agg(CASE r WHEN 0 THEN 'PUBLIC' ELSE r::regrole::text END, ',')
                              FROM unnest(p.polroles) AS r)),
                    ', ' ORDER BY c.relname, p.polname)
    INTO found
    FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
   WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY (tables)
     AND p.polroles <> ARRAY[0]::oid[];
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'RLS write check 5 failed: policies not applying TO PUBLIC: %', found;
  END IF;

  RAISE NOTICE 'RLS clinical write pre-apply checks passed';
END
$rls_write_check$;
