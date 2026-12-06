-- ════════════════════════════════════════════════════════════════════════
-- Global Hospital Policy pre-apply checks: run BEFORE migrations
-- 20261206100000_global_hospital_policy and 20261206101000_remaining_rls
-- in every environment (D1 / D9, ADR-053).
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role, tokens replaced, e.g.:
--
--   sed -e 's/__RUNTIME_ROLE__/medora_app/g' \
--     ghp-preapply-check.sql | psql "<owner connection>" -v ON_ERROR_STOP=1
--
-- It raises on the first failed check, so psql exits non-zero, and prints
-- "Global Hospital Policy pre-apply checks passed" otherwise. A failure means
-- STOP: do not apply the migrations and do not weaken the check — the data or
-- the catalog differs from what the migrations were reviewed against.
--
-- 1. No stored grant already breaks the global policy: every custom role
--    derives from doctor / nurse / reception / laboratory / pharmacy and holds
--    only permissions inside that category's ceiling, and no non-admin system
--    role holds roles.manage / settings.manageSystem / integrations.manage.
--    (The triggers would refuse any later UPDATE of such a row; the resolver
--    already ignores it. Clean it up through the API first.)
-- 2. The clinical-content tables the migration guards exist with Row-Level
--    Security, carry hospital_id / patient_id (roots) or their parent key
--    (children), and have no policy named like the ones it creates.
-- 3. The eight D9 tables have no Row-Level Security and no policy yet.
-- 4. The helpers the new policies call exist with the expected signatures.
-- 5. __RUNTIME_ROLE__ evaluates policies today (EXECUTE on app_rls.scope()),
--    holds SELECT on the D9 tables, and neither is a superuser nor bypasses
--    RLS.
-- 6. Informational: accounts whose hospital-scope database access to clinical
--    content ends (admin / reception, incl. custom roles derived from them).

DO $ghp_check$
DECLARE
  found text;
  n bigint;
  ceiling constant jsonb := '{
    "doctor": ["patients.view","patients.revealIdentity","records.view","records.edit","prescriptions.create","labs.review","appointments.manageOwn","messages.send","communications.viewMetadata","ai.use"],
    "nurse": ["patients.view","records.view","appointments.manageOwn","messages.send","communications.viewMetadata"],
    "reception": ["patients.view","appointments.manageOwn","appointments.reassign","appointments.cancelAdministratively","messages.send","communications.viewMetadata"],
    "laboratory": ["patients.view","records.view","labs.review","messages.send","communications.viewMetadata"],
    "pharmacy": ["patients.view","messages.send","communications.viewMetadata"]}';
BEGIN
  -- 1 ─────────────────────────────────────────────────────────────────────
  SELECT string_agg(r.code, ', ') INTO found
    FROM public.roles r LEFT JOIN public.roles b ON b.id = r.base_role_id
   WHERE NOT r.is_system AND (b.id IS NULL OR NOT b.is_system OR NOT ceiling ? b.code);
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 1 failed: custom roles without a staff/clinical base role: %', found;
  END IF;
  SELECT string_agg(r.code || ':' || p.code, ', ') INTO found
    FROM public.role_permissions rp
    JOIN public.roles r ON r.id = rp.role_id
    JOIN public.roles b ON b.id = r.base_role_id
    JOIN public.permissions p ON p.id = rp.permission_id
   WHERE NOT r.is_system AND NOT (ceiling -> b.code) ? p.code;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 1 failed: custom-role grants beyond the category ceiling: %', found;
  END IF;
  SELECT string_agg(r.code || ':' || p.code, ', ') INTO found
    FROM public.role_permissions rp
    JOIN public.roles r ON r.id = rp.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
   WHERE r.is_system AND r.code <> 'admin'
     AND p.code IN ('roles.manage', 'settings.manageSystem', 'integrations.manage');
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 1 failed: platform-only capabilities on non-admin system roles: %', found;
  END IF;

  -- 2 ─────────────────────────────────────────────────────────────────────
  SELECT string_agg(t, ', ') INTO found FROM unnest(ARRAY['medical_records', 'patient_allergies',
      'patient_clinical_alerts', 'patient_documents', 'patient_medical_history', 'patient_medications',
      'patient_notes', 'patient_studies', 'patient_vital_signs', 'hospital_medical_record_conditions',
      'lab_orders', 'prescriptions']) t
   WHERE to_regclass('public.' || t) IS NULL
      OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t))
      OR (SELECT count(*) FROM information_schema.columns c
           WHERE c.table_schema = 'public' AND c.table_name = t AND c.column_name IN ('hospital_id', 'patient_id')) <> 2;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 2 failed: clinical root tables missing, without RLS or without hospital_id/patient_id: %', found;
  END IF;
  SELECT string_agg(x.t, ', ') INTO found FROM (VALUES
      ('record_allergies', 'record_id'), ('record_attachments', 'record_id'), ('record_diagnoses', 'record_id'),
      ('record_medications', 'record_id'), ('record_notes', 'record_id'), ('record_timeline_events', 'record_id'),
      ('record_treatment_plan_items', 'record_id'), ('record_versions', 'record_id'),
      ('lab_results', 'lab_order_id'), ('lab_specimens', 'lab_order_id'), ('lab_attachments', 'lab_order_id'),
      ('lab_timeline_events', 'lab_order_id'), ('prescription_history_entries', 'prescription_id'),
      ('prescription_notes', 'prescription_id'), ('prescription_safety_warnings', 'prescription_id'),
      ('prescription_timeline_events', 'prescription_id')) AS x(t, k)
   WHERE to_regclass('public.' || x.t) IS NULL
      OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || x.t))
      OR NOT EXISTS (SELECT 1 FROM information_schema.columns c
                      WHERE c.table_schema = 'public' AND c.table_name = x.t AND c.column_name = x.k);
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 2 failed: clinical child tables missing, without RLS or without the parent key: %', found;
  END IF;
  SELECT string_agg(polrelid::regclass::text || '.' || polname, ', ') INTO found
    FROM pg_policy WHERE polname ~ '_clinical_actor_(read|write|update|delete)$';
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 2 failed: policies already named like the migration''s: %', found;
  END IF;

  -- 3 ─────────────────────────────────────────────────────────────────────
  SELECT string_agg(c.relname, ', ') INTO found FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('job_dead_letters', 'job_schedule_leases', 'platform_integrations', 'platform_settings',
                       'admin_profiles', 'doctor_verification_documents', 'doctors', 'staff_members')
     AND (c.relrowsecurity OR EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid));
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 3 failed: D9 tables already carry RLS or policies: %', found;
  END IF;
  SELECT count(*) INTO n FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('job_dead_letters', 'job_schedule_leases', 'platform_integrations', 'platform_settings',
                       'admin_profiles', 'doctor_verification_documents', 'doctors', 'staff_members');
  IF n <> 8 THEN
    RAISE EXCEPTION 'GHP check 3 failed: expected 8 D9 tables, found %', n;
  END IF;

  -- 4 ─────────────────────────────────────────────────────────────────────
  IF to_regprocedure('app_rls.has_controlled_access_ctx(uuid, uuid, uuid)') IS NULL
     OR to_regprocedure('app_rls.scope()') IS NULL OR to_regprocedure('app_rls.current_user_id()') IS NULL
     OR to_regprocedure('app_rls_private.ensure_signed_context_policies()') IS NULL THEN
    RAISE EXCEPTION 'GHP check 4 failed: 20261205190000 / 20261205192000 helpers are missing';
  END IF;

  -- 5 ─────────────────────────────────────────────────────────────────────
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__RUNTIME_ROLE__') THEN
    RAISE EXCEPTION 'GHP check 5 failed: role __RUNTIME_ROLE__ does not exist';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__RUNTIME_ROLE__' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'GHP check 5 failed: __RUNTIME_ROLE__ is a superuser or bypasses RLS';
  END IF;
  IF NOT has_function_privilege('__RUNTIME_ROLE__', 'app_rls.scope()', 'EXECUTE') THEN
    RAISE EXCEPTION 'GHP check 5 failed: __RUNTIME_ROLE__ cannot execute app_rls.scope()';
  END IF;
  SELECT string_agg(t, ', ') INTO found FROM unnest(ARRAY['job_dead_letters', 'job_schedule_leases',
      'platform_integrations', 'platform_settings', 'admin_profiles', 'doctor_verification_documents', 'doctors',
      'staff_members']) t
   WHERE NOT has_table_privilege('__RUNTIME_ROLE__', 'public.' || t, 'SELECT');
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'GHP check 5 failed: __RUNTIME_ROLE__ lacks SELECT on %', found;
  END IF;

  -- 6 ─────────────────────────────────────────────────────────────────────
  SELECT count(*) INTO n FROM public.users u
    JOIN public.roles r ON r.id = u.role_id LEFT JOIN public.roles b ON b.id = r.base_role_id
   WHERE u.deleted_at IS NULL AND (CASE WHEN r.is_system THEN r.code ELSE b.code END) IN ('admin', 'reception');
  RAISE NOTICE 'GHP info: % admin/reception accounts lose database-level clinical access in hospital scope', n;

  RAISE NOTICE 'Global Hospital Policy pre-apply checks passed';
END
$ghp_check$;
