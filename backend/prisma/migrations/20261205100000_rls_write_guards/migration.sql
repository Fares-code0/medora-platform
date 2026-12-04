-- Row-Level Security: write guards the existing policies promise but did not
-- enforce (database security audit 2026-11-28, findings F-03, F-04, F-05 and
-- patient-app audit P-1).
--
-- Purely additive. Every policy below is RESTRICTIVE: it is ANDed with the
-- permissive policies already in place, so it can only take access away. No
-- existing policy is dropped or renamed, and no data is touched. Rollback is
-- `DROP POLICY` of the names created here (see the down note at the end).
--
-- Policies call the context helpers through a scalar sub-select —
-- `(SELECT app_rls.scope())` — so PostgreSQL evaluates them once per
-- statement (an InitPlan) rather than once per row.
--
-- ── 1. Read-only controlled access stays read-only on child tables (F-03) ──
--
-- 20261124130000_rls_enforcement states "controlled access is read-only":
-- `clinical_writable()` admits only the row's own hospital (or system). The
-- parents (medical_records, lab_orders, prescriptions, appointments) honour
-- that, but their children were created `FOR ALL USING (EXISTS parent)`, and
-- the parent's SELECT policy admits an exceptional-access grant or an approved
-- information request. A doctor of hospital B holding a read grant on a
-- hospital-A patient could therefore UPDATE hospital A's lab_results, INSERT a
-- fabricated result, or edit record notes. A child write now also requires its
-- parent to be writable.
DO $child_guards$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('lab_results','lab_order_id','lab_orders'),('lab_specimens','lab_order_id','lab_orders'),
    ('lab_attachments','lab_order_id','lab_orders'),('lab_timeline_events','lab_order_id','lab_orders'),
    ('record_allergies','record_id','medical_records'),('record_attachments','record_id','medical_records'),
    ('record_diagnoses','record_id','medical_records'),('record_issue_reports','record_id','medical_records'),
    ('record_medications','record_id','medical_records'),('record_notes','record_id','medical_records'),
    ('record_timeline_events','record_id','medical_records'),('record_treatment_plan_items','record_id','medical_records'),
    ('record_versions','record_id','medical_records'),
    ('prescription_history_entries','prescription_id','prescriptions'),('prescription_notes','prescription_id','prescriptions'),
    ('prescription_safety_warnings','prescription_id','prescriptions'),('prescription_timeline_events','prescription_id','prescriptions'),
    ('appointment_events','appointment_id','appointments'),('appointment_reschedule_proposals','appointment_id','appointments')
  ) AS m(child, fk, parent)
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_writable(p.hospital_id, p.patient_id)))',
      r.child || '_guard_insert', r.child, r.parent, r.child, r.fk);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_writable(p.hospital_id, p.patient_id))) WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_writable(p.hospital_id, p.patient_id)))',
      r.child || '_guard_update', r.child, r.parent, r.child, r.fk, r.parent, r.child, r.fk);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_writable(p.hospital_id, p.patient_id)))',
      r.child || '_guard_delete', r.child, r.parent, r.child, r.fk);
  END LOOP;
END
$child_guards$;

-- Children of `patients` (no hospital_id of their own): written under the same
-- rule `patients_update` already applies to the parent — system, the patient
-- themselves, or a hospital that holds a record for the patient. Read access
-- through a grant no longer becomes write access.
CREATE OR REPLACE FUNCTION app_rls.patient_writable(p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE app_rls.scope()
           WHEN 'system'   THEN true
           WHEN 'patient'  THEN p_patient = app_rls.current_patient_id()
           WHEN 'hospital' THEN EXISTS (
             SELECT 1 FROM public.hospital_medical_records h
              WHERE h.patient_id = p_patient AND h.hospital_id = app_rls.current_hospital_id())
           ELSE false
         END
$fn$;
REVOKE ALL ON FUNCTION app_rls.patient_writable(uuid) FROM PUBLIC;
-- Policies run with the caller's privileges, so every role that can evaluate
-- the existing context helpers (the provisioned runtime role) needs this one
-- too — granted here, so an already-provisioned environment does not start
-- failing writes on deploy. prisma/roles/provision-runtime-role.sql grants it
-- on fresh provisioning (GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls).
DO $grant_existing$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> 0
       AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.patient_writable(uuid) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

DO $identity_guards$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_insurance','patient_emergency_contacts','patient_chronic_conditions'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK (app_rls.patient_writable(patient_id))',
      t || '_guard_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE USING (app_rls.patient_writable(patient_id)) WITH CHECK (app_rls.patient_writable(patient_id))',
      t || '_guard_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (app_rls.patient_writable(patient_id))',
      t || '_guard_delete', t);
  END LOOP;
END
$identity_guards$;

-- ── 2. Patient scope never reaches the internal clinical record (P-1, F-05) ──
--
-- ADR-031 (results release) is still Proposed, and until it is decided no
-- patient-readable clinical route may ship (docs/DECISIONS.md). No patient
-- code path reads or writes any table below: patient-scope code reads
-- appointments, appointment_events, patients, notifications and its own
-- account rows. Yet `clinical_visible` / `clinical_writable` admit the patient
-- to every clinical row of their own — private doctor notes, unreleased lab
-- values — for read AND write. The database now denies it outright; a future,
-- approved patient-visible projection gets its own explicit policy.
DO $deny_patient$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'medical_records','record_allergies','record_attachments','record_diagnoses','record_issue_reports',
    'record_medications','record_notes','record_timeline_events','record_treatment_plan_items','record_versions',
    'lab_results','lab_specimens','lab_attachments','lab_timeline_events',
    'prescriptions','prescription_history_entries','prescription_notes','prescription_safety_warnings',
    'prescription_timeline_events',
    'patient_notes','patient_clinical_alerts','patient_documents','patient_studies','patient_vital_signs',
    'patient_allergies','patient_medications','patient_medical_history','hospital_medical_record_conditions',
    'patient_doctor_assignments','queue_entries','waiting_room_entries']
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR ALL USING ((SELECT app_rls.scope()) IS DISTINCT FROM ''patient'') WITH CHECK ((SELECT app_rls.scope()) IS DISTINCT FROM ''patient'')',
      t || '_deny_patient_scope', t);
  END LOOP;
END
$deny_patient$;

-- Status / identity rows a patient may read (their own, under the existing
-- permissive policies) but never write. `patient_chronic_conditions` is
-- clinical history, so it is read-only for the patient too.
DO $patient_read_only$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['lab_orders','hospital_medical_records','patients','patient_insurance','patient_chronic_conditions'] LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK ((SELECT app_rls.scope()) IS DISTINCT FROM ''patient'')',
      t || '_patient_no_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE USING ((SELECT app_rls.scope()) IS DISTINCT FROM ''patient'')',
      t || '_patient_no_update', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING ((SELECT app_rls.scope()) IS DISTINCT FROM ''patient'')',
      t || '_patient_no_delete', t);
  END LOOP;
END
$patient_read_only$;

-- A patient cancels an appointment (an UPDATE); nothing lets them erase one.
CREATE POLICY appointments_patient_no_delete ON public.appointments AS RESTRICTIVE FOR DELETE
  USING ((SELECT app_rls.scope()) IS DISTINCT FROM 'patient');

-- ── 3. Communication-content access is never self-approved (F-04) ──────────
--
-- ADR-006 / F-12: a request is created `pending` and approved by a different
-- administrator (oversight.service.ts). The table's only database check was
-- `approved_by <> requested_by`, so a requester could insert an already
-- `approved` row naming any other user. Outside system scope:
--   * a request is inserted pending, unapproved, by the context user;
--   * a row can only become / stay `approved` with the context user as the
--     approver, and the approver is never the requester. Terminating or
--     expiring a request (any other status) is unaffected.
CREATE POLICY communication_access_requests_guard_insert ON public.communication_access_requests AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR (status = 'pending' AND approved_by IS NULL AND granted_at IS NULL
        AND requested_by = (SELECT app_rls.current_user_id())));
CREATE POLICY communication_access_requests_guard_update ON public.communication_access_requests AS RESTRICTIVE
  FOR UPDATE USING (true) WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR status <> 'approved'
    OR (approved_by = (SELECT app_rls.current_user_id())
        AND requested_by <> (SELECT app_rls.current_user_id())));

-- Down (manual, if ever needed): DROP POLICY each name created above
-- (`<table>_guard_insert|update|delete`, `<table>_deny_patient_scope`,
-- `<table>_patient_no_insert|update|delete`, `appointments_patient_no_delete`)
-- and DROP FUNCTION app_rls.patient_writable(uuid).
