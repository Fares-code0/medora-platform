-- ════════════════════════════════════════════════════════════════════════
-- Patient-scope post-apply checks (#84 #85 #86): run AFTER `db:deploy` in
-- every environment, then run the runtime-role smoke.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role, token replaced, e.g.:
--
--   sed -e 's/__RUNTIME_ROLE__/medora_app/g' \
--     patient-scope-postapply-check.sql | psql "<owner connection>" -v ON_ERROR_STOP=1
--
-- It raises on the first failed check, so psql exits non-zero, and prints
-- "patient-scope post-apply checks passed (#84 #85 #86)" otherwise. A failure
-- means the patient-scope boundary is NOT in the intended state (a migration is
-- missing, was rolled back, or a later change reopened it): do not proceed to
-- the smoke test. It asserts the CURRENT catalog of a database migrated to main,
-- not the text of the original migrations: policies the InitPlan rewrite
-- (20261205191000) re-expressed are matched by form, not by byte.
--
-- Pre-apply counterparts (run BEFORE db:deploy): rls-clinical-write-preapply-check.sql,
-- patient-read-deny-preapply-check.sql, reschedule-request-guards-preapply-check.sql.
-- Rollbacks: prisma/rollbacks/20261204130000_*, 20261204140000_*, 20261208100000_*,
-- 20261208110000_*. Runbook: docs/multi-hospital/DATABASE_ROLES.md §5.
--
-- 0. _prisma_migrations: the four migrations are recorded, finished, not rolled back.
-- #85 (20261204130000 write policies, 20261204140000 cancel attribution):
-- 1. app_rls.clinical_staff_writable (and the statement-stable _ctx twin the
--    policies call) exist; the 16 clinical parents and appointments have
--    _insert/_update/_delete built on it; the 19 clinical children likewise.
-- 2. No PERMISSIVE write policy on a clinical parent, child, patients or an
--    identity child has a patient arm, except the three documented cancel
--    paths (appointments_update, appointment_events_insert,
--    appointment_reschedule_proposals_update); no PERMISSIVE FOR ALL policy
--    survives on them.
-- 3. The 31 RESTRICTIVE `<t>_deny_patient_scope` policies exist, FOR ALL, and
--    deny scope 'patient'.
-- 4. Cancel attribution: appointments_update pins updated_by to the caller (no
--    NULL escape); appointment_events_insert requires actor = caller,
--    detail.by = 'patient' and no earlier CANCEL event; the proposal expiry
--    needs the parent cancelled by the caller; the SECURITY DEFINER helper
--    own_appointment_has_cancel_event (and _ctx) exist, pin search_path, are
--    not executable by PUBLIC and are executable by the runtime role; the two
--    BEFORE UPDATE column-limit triggers exist and are enabled.
-- #84 (20261208100000):
-- 5. The 15 denied parents' `_read` policies have no patient arm and keep the
--    system and hospital arms.
-- 6. The 4 lab children and patient_chronic_conditions read policies exclude
--    scope 'patient'. lab_orders: once 20261231030200 (#236) is applied, no
--    patient arm, a RESTRICTIVE deny policy, and the patient reads the view
--    patient_lab_order_status (security barrier, the approved columns only);
--    before it, a patient arm that requires hospital_id IS NOT NULL.
--    With 20261231090000: the view's rule holds for every role; its owner owns
--    lab_orders, which is not under FORCE; the runtime role is no member of that
--    owner and may only SELECT the view, PUBLIC nothing; no other view reads
--    lab data, and no SECURITY DEFINER function the runtime role may execute
--    names a lab table except the three that answer yes or no about one file.
--    The view, the staff-category policies of lab_orders, its four children and
--    files, and app_rls.lab_actor_ctx are compared as whole texts; the view is
--    not security_invoker. A migration that changes one updates this file too.
-- 7. appointments, patients and conversations keep their patient read arm;
--    app_rls.clinical_visible keeps its patient branch.
-- 8. patient_emergency_contacts: readable through the caller's own `patients`
--    row only (owner decision 2026-12-09), no patient-scope write path, no deny.
-- #86 (20261208110000):
-- 9. appointment_reschedule_requests_insert carries the patient-scope term
--    (pending, undecided, requested_by NULL or the caller).
-- 10. Both guard triggers exist (BEFORE UPDATE, row-level) and are enabled; both
--    functions exist, are SECURITY INVOKER with search_path pinned to
--    pg_catalog, and PUBLIC cannot execute them.

DO $patient_scope_post$
DECLARE
  m          text;
  t          text;
  n          integer;
  bad        text;
  expr       text;
  expr2      text;
  fn         text;
  checked    text[];
  parents15  constant text[] := ARRAY[
    'medical_records', 'prescriptions', 'patient_allergies', 'patient_medications',
    'patient_clinical_alerts', 'patient_doctor_assignments', 'patient_documents',
    'patient_medical_history', 'patient_notes', 'patient_studies', 'patient_vital_signs',
    'hospital_medical_record_conditions', 'queue_entries', 'waiting_room_entries',
    'hospital_medical_records'];
  -- the 16 write-policy parents of 20261204130000 (appointments is handled apart)
  parents16  constant text[] := ARRAY[
    'lab_orders', 'medical_records', 'patient_doctor_assignments', 'prescriptions',
    'hospital_medical_record_conditions', 'patient_allergies', 'patient_clinical_alerts',
    'patient_documents', 'patient_medical_history', 'patient_medications', 'patient_notes',
    'patient_studies', 'patient_vital_signs', 'hospital_medical_records', 'queue_entries',
    'waiting_room_entries'];
  children19 constant text[] := ARRAY[
    'record_allergies', 'record_attachments', 'record_diagnoses', 'record_issue_reports',
    'record_medications', 'record_notes', 'record_timeline_events', 'record_treatment_plan_items',
    'record_versions', 'lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events',
    'prescription_history_entries', 'prescription_notes', 'prescription_safety_warnings',
    'prescription_timeline_events', 'appointment_events', 'appointment_reschedule_proposals'];
  identity3  constant text[] := ARRAY[
    'patient_emergency_contacts', 'patient_insurance', 'patient_chronic_conditions'];
  deny31     constant text[] := ARRAY[
    'hospital_medical_record_conditions', 'lab_attachments', 'lab_results', 'lab_specimens',
    'lab_timeline_events', 'medical_records', 'patient_allergies', 'patient_clinical_alerts',
    'patient_doctor_assignments', 'patient_documents', 'patient_medical_history',
    'patient_medications', 'patient_notes', 'patient_studies', 'patient_vital_signs',
    'prescription_history_entries', 'prescription_notes', 'prescription_safety_warnings',
    'prescription_timeline_events', 'prescriptions', 'queue_entries', 'record_allergies',
    'record_attachments', 'record_diagnoses', 'record_issue_reports', 'record_medications',
    'record_notes', 'record_timeline_events', 'record_treatment_plan_items', 'record_versions',
    'waiting_room_entries'];
BEGIN
  -- 0 ─────────────────────────────────────────────────────────────────────
  FOREACH m IN ARRAY ARRAY[
    '20261204130000_rls_clinical_write_policies',
    '20261204140000_rls_patient_cancel_attribution',
    '20261208100000_patient_scope_clinical_read_deny',
    '20261208110000_reschedule_request_patient_guards']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM public._prisma_migrations
                    WHERE migration_name = m AND finished_at IS NOT NULL AND rolled_back_at IS NULL) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 0 failed: migration % is not recorded as applied and finished in _prisma_migrations', m;
    END IF;
  END LOOP;

  -- 1 (#85) ───────────────────────────────────────────────────────────────
  FOREACH fn IN ARRAY ARRAY['app_rls.clinical_staff_writable(uuid,uuid)',
                            'app_rls.clinical_staff_writable_ctx(text,uuid,uuid,uuid)']
  LOOP
    IF to_regprocedure(fn) IS NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 1 failed (#85): % does not exist', fn;
    END IF;
    IF NOT has_function_privilege('__RUNTIME_ROLE__', to_regprocedure(fn), 'EXECUTE') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 1 failed (#85): __RUNTIME_ROLE__ lacks EXECUTE on %', fn;
    END IF;
  END LOOP;
  FOREACH t IN ARRAY parents16 || ARRAY['appointments'] || children19 LOOP
    FOREACH m IN ARRAY ARRAY['insert', 'update', 'delete'] LOOP
      SELECT coalesce(qual, '') || ' ' || coalesce(with_check, '') INTO expr
        FROM pg_policies
       WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_' || m
         AND permissive = 'PERMISSIVE' AND cmd = upper(m);
      IF expr IS NULL THEN
        RAISE EXCEPTION 'patient-scope post-apply check 1 failed (#85): PERMISSIVE policy %_% does not exist on public.%', t, m, t;
      END IF;
      IF expr !~ 'clinical_staff_writable(_ctx)?\(' THEN
        RAISE EXCEPTION 'patient-scope post-apply check 1 failed (#85): policy %_% on public.% is not built on clinical_staff_writable (20261204130000 not in effect)', t, m, t;
      END IF;
    END LOOP;
  END LOOP;

  -- 2 (#85) ───────────────────────────────────────────────────────────────
  SELECT string_agg(tablename || '.' || policyname, ', ' ORDER BY tablename, policyname) INTO bad
    FROM pg_policies
   WHERE schemaname = 'public' AND permissive = 'PERMISSIVE' AND cmd <> 'SELECT'
     AND tablename = ANY (parents16 || children19 || identity3 || ARRAY['patients', 'appointments'])
     AND policyname NOT IN ('appointments_update', 'appointment_events_insert',
                            'appointment_reschedule_proposals_update')
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '(''patient''|current_patient_id)';
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'patient-scope post-apply check 2 failed (#85): write policy with a patient-scope path: %', bad;
  END IF;
  SELECT string_agg(tablename || '.' || policyname, ', ' ORDER BY tablename, policyname) INTO bad
    FROM pg_policies
   WHERE schemaname = 'public' AND permissive = 'PERMISSIVE' AND cmd = 'ALL'
     AND tablename = ANY (parents16 || children19 || identity3 || ARRAY['patients', 'appointments']);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'patient-scope post-apply check 2 failed (#85): PERMISSIVE FOR ALL policy still on a clinical table: %', bad;
  END IF;
  -- the three cancel paths must still be patient-scope-only paths (not broader)
  FOREACH t IN ARRAY ARRAY['appointments_update', 'appointment_events_insert', 'appointment_reschedule_proposals_update'] LOOP
    SELECT coalesce(qual, '') || ' ' || coalesce(with_check, '') INTO expr
      FROM pg_policies WHERE schemaname = 'public' AND policyname = t;
    IF expr !~ '''patient''::text' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 2 failed (#85): policy % lost its patient cancel arm', t;
    END IF;
  END LOOP;
  -- patients_update: staff only (the patient branch of #69 is gone)
  SELECT coalesce(qual, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'patients' AND policyname = 'patients_update';
  IF expr IS NULL OR expr ~ '(''patient''|current_patient_id)' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 2 failed (#85): patients_update is missing or has a patient arm';
  END IF;

  -- 3 (#85) ───────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY deny31 LOOP
    SELECT coalesce(qual, '') INTO expr FROM pg_policies
     WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_deny_patient_scope'
       AND permissive = 'RESTRICTIVE' AND cmd = 'ALL';
    IF expr IS NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 3 failed (#85): RESTRICTIVE FOR ALL policy %_deny_patient_scope does not exist on public.%', t, t;
    END IF;
    IF expr !~ 'IS DISTINCT FROM ''patient''' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 3 failed (#85): %_deny_patient_scope no longer denies scope patient: %', t, expr;
    END IF;
  END LOOP;
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND policyname LIKE '%\_deny\_patient\_scope';
  IF n < 31 THEN
    RAISE EXCEPTION 'patient-scope post-apply check 3 failed (#85): expected >= 31 _deny_patient_scope policies, found %', n;
  END IF;

  -- 4 (#85) ───────────────────────────────────────────────────────────────
  SELECT coalesce(with_check, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND policyname = 'appointments_update';
  IF expr !~ 'updated_by = \(\s*SELECT app_rls\.current_user_id\(\)' OR expr ~ 'updated_by IS NULL' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): appointments_update does not pin updated_by to the caller (20261204140000 not in effect)';
  END IF;
  SELECT coalesce(with_check, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND policyname = 'appointment_events_insert';
  IF expr !~ 'actor_id = \(\s*SELECT app_rls\.current_user_id\(\)' OR expr ~ 'actor_id IS NULL' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): appointment_events_insert does not require actor_id = the caller';
  END IF;
  IF expr !~ 'detail ->> ''by''::text\) = ''patient''' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): appointment_events_insert does not require detail.by = patient';
  END IF;
  IF expr !~ 'NOT app_rls\.own_appointment_has_cancel_event(_ctx)?\(' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): appointment_events_insert does not refuse a second CANCEL event';
  END IF;
  SELECT coalesce(qual, ''), coalesce(with_check, '') INTO expr, expr2 FROM pg_policies
   WHERE schemaname = 'public' AND policyname = 'appointment_reschedule_proposals_update';
  IF expr !~ 'status = ''cancelled''' OR expr !~ 'updated_by = \(\s*SELECT app_rls\.current_user_id\(\)'
     OR expr2 !~ 'status = ''cancelled''' OR expr2 !~ 'updated_by = \(\s*SELECT app_rls\.current_user_id\(\)' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): appointment_reschedule_proposals_update does not require the parent cancelled by the caller';
  END IF;

  checked := ARRAY['app_rls.own_appointment_has_cancel_event(uuid)'];
  IF to_regprocedure('app_rls.own_appointment_has_cancel_event_ctx(uuid,uuid)') IS NOT NULL THEN
    checked := array_append(checked, 'app_rls.own_appointment_has_cancel_event_ctx(uuid,uuid)');
  END IF;
  SELECT coalesce(with_check, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND policyname = 'appointment_events_insert';
  IF expr ~ 'own_appointment_has_cancel_event_ctx\(' AND array_length(checked, 1) = 1 THEN
    RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): appointment_events_insert calls app_rls.own_appointment_has_cancel_event_ctx(uuid,uuid), which does not exist';
  END IF;
  FOREACH fn IN ARRAY checked LOOP
    IF to_regprocedure(fn) IS NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): % does not exist', fn;
    END IF;
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure(fn)) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): % is not SECURITY DEFINER', fn;
    END IF;
    IF NOT (SELECT coalesce(proconfig, '{}') && ARRAY['search_path=pg_catalog, pg_temp']
              FROM pg_proc WHERE oid = to_regprocedure(fn)) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): % does not pin search_path to pg_catalog, pg_temp', fn;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p,
             LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.oid = to_regprocedure(fn) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): PUBLIC can execute %', fn;
    END IF;
    IF NOT has_function_privilege('__RUNTIME_ROLE__', to_regprocedure(fn), 'EXECUTE') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): __RUNTIME_ROLE__ lacks EXECUTE on % (appointment_events inserts would fail)', fn;
    END IF;
  END LOOP;
  FOR t, m IN SELECT * FROM (VALUES
      ('appointments', 'appointments_a_patient_cancel_guard'),
      ('appointment_reschedule_proposals', 'appointment_reschedule_proposals_a_patient_guard')) v(a, b)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger g
       WHERE g.tgrelid = ('public.' || t)::regclass AND g.tgname = m AND NOT g.tgisinternal
         AND g.tgenabled IN ('O', 'A')
         AND (g.tgtype & 1) = 1 AND (g.tgtype & 2) = 2 AND (g.tgtype & 16) = 16) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 4 failed (#85): BEFORE UPDATE row trigger % on public.% is missing or disabled', m, t;
    END IF;
  END LOOP;

  -- 5 (#84) ───────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY parents15 LOOP
    SELECT coalesce(qual, '') INTO expr FROM pg_policies
     WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_read'
       AND permissive = 'PERMISSIVE' AND cmd = 'SELECT';
    IF expr IS NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 5 failed (#84): PERMISSIVE policy %_read does not exist on public.%', t, t;
    END IF;
    IF expr ~ 'current_patient_id' OR expr ~ '''patient''' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 5 failed (#84): %_read still has a patient arm', t;
    END IF;
    IF expr !~ 'WHEN ''system''::text THEN true' OR expr !~ 'WHEN ''hospital''::text THEN' OR expr !~ 'ELSE false\s+END' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 5 failed (#84): %_read lost its system or hospital arm', t;
    END IF;
  END LOOP;

  -- 6 (#84) ───────────────────────────────────────────────────────────────
  FOREACH t IN ARRAY ARRAY['lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events',
                           'patient_chronic_conditions'] LOOP
    SELECT coalesce(qual, '') INTO expr FROM pg_policies
     WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_read'
       AND permissive = 'PERMISSIVE' AND cmd = 'SELECT';
    IF expr IS NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#84): PERMISSIVE policy %_read does not exist on public.%', t, t;
    END IF;
    IF expr !~ 'IS DISTINCT FROM ''patient''::text' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#84): %_read does not exclude scope patient: %', t, expr;
    END IF;
  END LOOP;
  SELECT coalesce(qual, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'lab_orders' AND policyname = 'lab_orders_read';
  IF to_regclass('public.patient_lab_order_status') IS NULL THEN
    IF expr !~ 'WHEN ''patient''::text THEN \(\(patient_id = \( SELECT app_rls\.current_patient_id\(\) AS current_patient_id\)\) AND \(hospital_id IS NOT NULL\)\)' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#84): lab_orders_read patient arm does not require hospital_id IS NOT NULL';
    END IF;
  ELSE
    IF expr = '' OR expr ~ 'current_patient_id' OR expr ~ '''patient''' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): lab_orders_read is missing or still has a patient arm';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies
                    WHERE schemaname = 'public' AND tablename = 'lab_orders' AND policyname = 'lab_orders_deny_patient_scope'
                      AND permissive = 'RESTRICTIVE' AND cmd = 'ALL' AND qual ~ 'IS DISTINCT FROM ''patient''') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): lab_orders_deny_patient_scope is missing or changed';
    END IF;
    IF NOT (SELECT coalesce(reloptions, '{}') && ARRAY['security_barrier=true', 'security_barrier=on']
              FROM pg_class WHERE oid = 'public.patient_lab_order_status'::regclass) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status is not a security barrier view';
    END IF;
    IF pg_get_viewdef('public.patient_lab_order_status'::regclass)
         !~ 'context_ok\(\)[\s\S]*scope\(\)[\s\S]*''patient''[\s\S]*patient_id = \( SELECT app_rls\.current_patient_id\(\)' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status is not limited to the signed patient''s own rows';
    END IF;
    IF pg_get_viewdef('public.patient_lab_order_status'::regclass) ~* 'row_security_active|\mor\M' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status has a second way in: its rule must hold for every role (20261231090000)';
    END IF;
    IF (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
         WHERE attrelid = 'public.patient_lab_order_status'::regclass AND attnum > 0 AND NOT attisdropped)
       IS DISTINCT FROM ARRAY['id', 'public_id', 'patient_id', 'hospital_id', 'status', 'requested_at',
                              'collected_at', 'completed_at', 'test_name', 'test_category', 'specimen_type'] THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status has other columns than the approved ones';
    END IF;
    IF (SELECT v.relowner <> o.relowner OR NOT o.relrowsecurity OR o.relforcerowsecurity FROM pg_class v, pg_class o
         WHERE v.oid = 'public.patient_lab_order_status'::regclass AND o.oid = 'public.lab_orders'::regclass) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status and lab_orders must have one owner, with Row-Level Security on lab_orders enabled and not forced';
    END IF;
    SELECT string_agg(relname, ', ' ORDER BY relname) INTO bad FROM pg_class
     WHERE oid IN ('public.lab_results'::regclass, 'public.lab_specimens'::regclass, 'public.lab_attachments'::regclass,
                   'public.lab_timeline_events'::regclass, 'public.files'::regclass) AND NOT relrowsecurity;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): Row-Level Security is off on: %', bad;
    END IF;
    IF pg_has_role('__RUNTIME_ROLE__', (SELECT relowner FROM pg_class WHERE oid = 'public.lab_orders'::regclass), 'MEMBER') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): __RUNTIME_ROLE__ is a member of the owner of lab_orders';
    END IF;
    SELECT string_agg(CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type, ', ')
      INTO bad FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.patient_lab_order_status'::regclass AND a.grantee <> c.relowner
       AND (a.grantee = 0 OR a.privilege_type <> 'SELECT');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status is granted more than SELECT to named roles: %', bad;
    END IF;
    IF NOT has_table_privilege('__RUNTIME_ROLE__', 'public.patient_lab_order_status', 'SELECT') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): __RUNTIME_ROLE__ cannot read patient_lab_order_status';
    END IF;
    SELECT string_agg(DISTINCT r.ev_class::regclass::text, ', ') INTO bad
      FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
     WHERE d.classid = 'pg_rewrite'::regclass AND d.refclassid = 'pg_class'::regclass AND r.ev_class <> d.refobjid
       AND d.refobjid IN ('public.lab_orders'::regclass, 'public.lab_results'::regclass, 'public.lab_specimens'::regclass,
                          'public.lab_attachments'::regclass, 'public.lab_timeline_events'::regclass,
                          'public.patient_lab_order_status'::regclass)
       AND r.ev_class <> 'public.patient_lab_order_status'::regclass;
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): another view reads lab data: %', bad;
    END IF;
    SELECT string_agg(p.oid::regprocedure::text, ', ') INTO bad FROM pg_proc p
     WHERE p.prosecdef AND p.prokind = 'f' AND has_function_privilege('__RUNTIME_ROLE__', p.oid, 'EXECUTE')
       AND pg_get_functiondef(p.oid) ~ '\m(lab_orders|lab_results|lab_specimens|lab_attachments|lab_timeline_events|patient_lab_order_status)\M'
       AND p.oid::regprocedure::text NOT IN ('app_rls.file_denied_to_patient(uuid,text)',
             'app_rls.file_denied_to_patient_ctx(text,uuid,uuid,text)', 'app_rls.file_of_current_patient(uuid)');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): __RUNTIME_ROLE__ may execute a SECURITY DEFINER function that reads lab data: %', bad;
    END IF;
    -- The whole text, white space aside, the same on PostgreSQL 16 and 19: a
    -- rule can keep its function's name and still be always true.
    IF regexp_replace(replace(pg_get_viewdef('public.patient_lab_order_status'::regclass), 'public.', ''), '\s+', '', 'g')
       <> 'SELECTo.id,o.public_id,o.patient_id,o.hospital_id,o.status,o.requested_at,o.collected_at,o.completed_at,'
          || 't.nameAStest_name,t.categoryAStest_category,t.specimen_type'
          || 'FROM(lab_ordersoJOINlab_test_cataloguetON((t.id=o.test_id)))'
          || 'WHERE((o.deleted_atISNULL)AND(o.hospital_idISNOTNULL)AND(SELECTapp_rls.context_ok()AScontext_ok)'
          || 'AND((SELECTapp_rls.scope()ASscope)=''patient''::text)'
          || 'AND(o.patient_id=(SELECTapp_rls.current_patient_id()AScurrent_patient_id)));' THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status is not the view of 20261231090000';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c, unnest(c.reloptions) o
                WHERE c.oid = 'public.patient_lab_order_status'::regclass
                  AND split_part(o, '=', 1) = 'security_invoker' AND split_part(o, '=', 2)::boolean) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): patient_lab_order_status is a security_invoker view: a patient would see no row';
    END IF;
    SELECT string_agg(w.t || '.' || w.p, ', ' ORDER BY w.t, w.p) INTO bad
      FROM (SELECT '(SELECTapp_rls.lab_actor_ctx((SELECTapp_rls.scope()ASscope),(SELECTapp_rls.current_user_id()AScurrent_user_id))ASlab_actor_ctx)' AS actor) a,
           LATERAL (
             SELECT 'lab_orders' AS t, 'lab_orders_staff_category' AS p, 'ALL' AS cmd,
                    '(' || a.actor || 'ORapp_rls.has_controlled_category_access_ctx((SELECTapp_rls.current_user_id()AScurrent_user_id),patient_id,hospital_id,''labs''::text))' AS q,
                    a.actor AS c
             UNION ALL
             SELECT 'files', 'files_lab_attachment_category', 'ALL',
                    '(((kind)::text<>''lab_attachment''::text)OR((SELECTapp_rls.scope()ASscope)=''system''::text)'
                    || 'OR(uploaded_by=(SELECTapp_rls.current_user_id()AScurrent_user_id))'
                    || 'OR(((SELECTapp_rls.scope()ASscope)=''hospital''::text)AND' || a.actor || '))', NULL
             UNION ALL
             SELECT x, x || '_staff_category_' || lower(k), k,
                    CASE WHEN k <> 'INSERT' THEN a.actor END, CASE WHEN k <> 'DELETE' THEN a.actor END
               FROM unnest(ARRAY['lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events']) x,
                    unnest(ARRAY['INSERT', 'UPDATE', 'DELETE']) k) w
     WHERE NOT EXISTS (
       SELECT 1 FROM pg_policies pol
        WHERE pol.schemaname = 'public' AND pol.tablename = w.t AND pol.policyname = w.p
          AND pol.permissive = 'RESTRICTIVE' AND pol.cmd = w.cmd AND pol.roles = '{public}'
          AND regexp_replace(pol.qual, '\s+', '', 'g') IS NOT DISTINCT FROM w.q
          AND regexp_replace(pol.with_check, '\s+', '', 'g') IS NOT DISTINCT FROM w.c);
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): staff-category policy missing or changed: %', bad;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
       WHERE p.oid = to_regprocedure('app_rls.lab_actor_ctx(text,uuid)')
         AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=pg_catalog']
         AND p.proowner = (SELECT relowner FROM pg_class WHERE oid = 'public.lab_orders'::regclass)
         AND regexp_replace(p.prosrc, '\s+', '', 'g') =
             'SELECTctx_scopeISDISTINCTFROM''hospital''OREXISTS('
             || 'SELECT1FROMpublic.usersuJOINpublic.rolesrONr.id=u.role_idLEFTJOINpublic.rolesbONb.id=r.base_role_id'
             || 'WHEREu.id=ctx_userANDu.status=''active''ANDu.deleted_atISNULL'
             || 'AND(CASEWHENr.is_systemTHENr.codeELSEb.codeEND)IN(''doctor'',''laboratory''))') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): app_rls.lab_actor_ctx is missing or not the function of 20261231090000';
    END IF;
    IF NOT has_function_privilege('__RUNTIME_ROLE__', 'app_rls.lab_actor_ctx(text,uuid)', 'EXECUTE')
       OR has_function_privilege('public', 'app_rls.lab_actor_ctx(text,uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 6 failed (#236): EXECUTE on app_rls.lab_actor_ctx must be held by __RUNTIME_ROLE__ and not by PUBLIC';
    END IF;
  END IF;

  -- 7 (#84) ───────────────────────────────────────────────────────────────
  SELECT string_agg(x, ', ') INTO bad FROM unnest(ARRAY['appointments', 'patients']) x
   WHERE NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = x
                       AND p.policyname = x || '_read' AND p.qual ~ 'current_patient_id');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'patient-scope post-apply check 7 failed (#84): patient read arm lost on an allowed table: %', bad;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'conversations' AND policyname = 'conversations_read'
       AND qual ~ 'WHEN ''patient''::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\)') THEN
    RAISE EXCEPTION 'patient-scope post-apply check 7 failed (#84): conversations_read changed (patient arm gone)';
  END IF;
  IF to_regprocedure('app_rls.clinical_visible(uuid,uuid)') IS NULL
     OR pg_get_functiondef(to_regprocedure('app_rls.clinical_visible(uuid,uuid)'))
        !~ 'WHEN ''patient''\s+THEN p_patient = app_rls\.current_patient_id\(\)' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 7 failed (#84): app_rls.clinical_visible is missing or lost its patient branch';
  END IF;

  -- 8 (#84, owner decision 2026-12-09) ────────────────────────────────────
  SELECT coalesce(qual, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'patient_emergency_contacts'
     AND policyname = 'patient_emergency_contacts_read' AND permissive = 'PERMISSIVE' AND cmd = 'SELECT';
  IF expr = '' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 8 failed (#84): PERMISSIVE policy patient_emergency_contacts_read does not exist';
  END IF;
  IF expr !~ 'FROM patients p' OR expr !~ 'p\.id = patient_emergency_contacts\.patient_id' OR expr ~ 'scope' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 8 failed (#84): patient_emergency_contacts_read is not "readable through the caller''s own patients row": %', expr;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'patient_emergency_contacts'
                AND policyname = 'patient_emergency_contacts_deny_patient_scope') THEN
    RAISE EXCEPTION 'patient-scope post-apply check 8 failed (#84): patient_emergency_contacts has a deny_patient_scope policy (owner decision 2026-12-09 lets a patient read their own contacts)';
  END IF;
  SELECT coalesce(qual, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'patients' AND policyname = 'patients_read';
  IF expr !~ '''patient''::text\) AND \(id = \( SELECT app_rls\.current_patient_id\(\)' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 8 failed (#84): patients_read no longer limits a patient to their own row (emergency-contact cross-patient read would open)';
  END IF;

  -- 9 (#86) ───────────────────────────────────────────────────────────────
  SELECT coalesce(with_check, '') INTO expr FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'appointment_reschedule_requests'
     AND policyname = 'appointment_reschedule_requests_insert' AND cmd = 'INSERT';
  IF expr = '' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 9 failed (#86): policy appointment_reschedule_requests_insert does not exist';
  END IF;
  IF expr !~ 'IS DISTINCT FROM ''patient''::text\)\s+OR' OR expr !~ 'status\)::text = ''pending''::text'
     OR expr !~ 'decided_at IS NULL' OR expr !~ 'decided_by IS NULL' OR expr !~ 'decision_reason IS NULL'
     OR expr !~ 'requested_by IS NULL\) OR \(requested_by = \( SELECT app_rls\.current_user_id\(\)' THEN
    RAISE EXCEPTION 'patient-scope post-apply check 9 failed (#86): appointment_reschedule_requests_insert lacks the patient-scope term (pending, undecided, requested_by NULL or the caller)';
  END IF;

  -- 10 (#86) ──────────────────────────────────────────────────────────────
  FOR t, m IN SELECT * FROM (VALUES
      ('appointment_reschedule_requests_a_patient_guard', 'appointment_reschedule_requests_patient_guard'),
      ('appointment_reschedule_requests_b_transition_guard', 'appointment_reschedule_requests_transition_guard')) v(a, b)
  LOOP
    fn := 'app_rls.' || m || '()';
    IF NOT EXISTS (
      SELECT 1 FROM pg_trigger g
       WHERE g.tgrelid = 'public.appointment_reschedule_requests'::regclass AND g.tgname = t
         AND NOT g.tgisinternal AND g.tgfoid = to_regprocedure(fn)
         AND g.tgenabled IN ('O', 'A')
         AND (g.tgtype & 1) = 1 AND (g.tgtype & 2) = 2 AND (g.tgtype & 16) = 16) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 10 failed (#86): BEFORE UPDATE row trigger % on public.appointment_reschedule_requests is missing, disabled, or does not call %', t, fn;
    END IF;
    IF to_regprocedure(fn) IS NULL THEN
      RAISE EXCEPTION 'patient-scope post-apply check 10 failed (#86): function % does not exist', fn;
    END IF;
    IF (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure(fn)) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 10 failed (#86): % is SECURITY DEFINER (must be SECURITY INVOKER)', fn;
    END IF;
    IF NOT (SELECT coalesce(proconfig, '{}') && ARRAY['search_path=pg_catalog']
              FROM pg_proc WHERE oid = to_regprocedure(fn)) THEN
      RAISE EXCEPTION 'patient-scope post-apply check 10 failed (#86): % does not pin search_path to pg_catalog', fn;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p,
             LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.oid = to_regprocedure(fn) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'patient-scope post-apply check 10 failed (#86): PUBLIC can execute %', fn;
    END IF;
  END LOOP;

  RAISE NOTICE 'patient-scope post-apply checks passed (#84 #85 #86)';
END
$patient_scope_post$;
