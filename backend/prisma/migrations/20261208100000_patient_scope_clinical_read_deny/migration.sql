-- #84 — Patient-scope SELECT reaches only what the approved patient features read.
--
-- State on main before this migration (re-derived from the catalog of a fresh
-- deploy, not from the old 20261124130000 text):
--   * 31 clinical tables already carry `<t>_deny_patient_scope`, a RESTRICTIVE
--     FOR ALL policy (20261205100000, P-1/F-05). It already makes them
--     unreadable under scope `patient`. But their PERMISSIVE `<t>_read` policy
--     still ADMITS the patient's own rows: the denial rests on a single
--     RESTRICTIVE policy, and anything that dropped or narrowed it (a rollback,
--     a refactor) would silently reopen every clinical column.
--   * `hospital_medical_records_read` admits a patient's own HMR rows. No
--     patient-scope reader exists (booking reads it under the slot hospital's
--     `hospital` scope, account linking runs as `system`).
--   * `patient_chronic_conditions_read` (EXISTS own `patients` row) admits the
--     patient's own chronic conditions, which are clinical history. It has no
--     deny policy.
--   * `lab_results`, `lab_specimens`, `lab_attachments`, `lab_timeline_events`
--     are readable whenever their parent `lab_orders` row is, and `lab_orders`
--     stays patient-readable (status reads). They are denied today only by
--     their RESTRICTIVE `_deny_patient_scope`.
--   * `lab_orders_read` admits a patient's own rows with `hospital_id IS NULL`
--     (#17 legacy rows) although the application never serves them
--     (patient-lab-status.repository.ts, patient-ai-context.repository.ts).
--
-- What this migration does (catalog only: ALTER POLICY, no table, no data, no
-- function). Every statement narrows PATIENT scope; the `system`, `hospital`
-- and controlled-access branches, every other policy and every function are
-- byte-for-byte unchanged (proved by a before/after catalog snapshot).
--
--  1. The patient branch is removed from the PERMISSIVE `_read` policy of the
--     15 denied parents, so the denial no longer depends on the RESTRICTIVE
--     policy alone (defence in depth; the RESTRICTIVE policies are kept):
--       medical_records, prescriptions, patient_allergies, patient_medications,
--       patient_clinical_alerts, patient_doctor_assignments, patient_documents,
--       patient_medical_history, patient_notes, patient_studies,
--       patient_vital_signs, hospital_medical_record_conditions, queue_entries,
--       waiting_room_entries, hospital_medical_records.
--     A scope-specific function was not needed: each policy inlines
--     `CASE scope WHEN ... WHEN 'patient' THEN ...` (20261205191000), so the
--     patient WHEN arm is simply deleted (ELSE false). `app_rls.clinical_visible`
--     is NOT redefined and `conversations_read`, its only other consumer, is
--     not touched.
--     Their children (record_*, prescription_*) inherit through the parent's
--     SELECT policy (EXISTS), so they are denied through it as well.
--  2. The four children of `lab_orders` (lab_results, lab_specimens,
--     lab_attachments, lab_timeline_events) cannot inherit denial from a parent
--     that stays readable, so their `_read` policy gains an explicit
--     `scope IS DISTINCT FROM 'patient'` term.
--  3. `patient_chronic_conditions_read` gains the same term.
--  4. `lab_orders_read` admits the patient branch only for rows with a
--     hospital: NULL-hospital rows are denied at the database to match what
--     the application serves. DECISION (NULL-hospital rows): `appointments` is
--     left admitting a patient's own NULL-hospital rows because
--     `GET /me/appointments`, the detail, cancel and the personal AI context
--     all return them today (hospital_id is nullable on appointments and the
--     service handles `hospitalId: null`); changing that would change API
--     behaviour.
--
-- Unchanged on purpose (allowed, own rows only): appointments,
-- appointment_events, appointment_reschedule_requests,
-- appointment_reschedule_proposals, lab_orders (see 4), patients,
-- patient_insurance. `patient_emergency_contacts` is not in the issue's denied
-- list and is left as is (reported to the owner).
--
-- PENDING OWNER CONFIRMATION (restrictive defaults taken, issue #84):
--   (a) hospital_medical_records is denied under patient scope;
--   (b) patient_allergies / patient_medications stay denied until ADR-031
--       RA-031.1 decides otherwise;
--   (c) lab_orders NULL-hospital rows denied; appointments NULL-hospital rows
--       kept (matches the application).
-- Not done, decided in review: column restriction for patient reads of
-- appointments / lab_orders (column GRANTs cannot differ by scope: one runtime
-- role serves every scope).
--
-- Locking: ALTER POLICY takes ACCESS EXCLUSIVE on its table, and this migration
-- alters 21 hot tables in one transaction. `lock_timeout = 5s` makes it fail
-- (and roll back, nothing changed) rather than queue behind a long query and
-- stall every request behind it. All 21 locks are taken up front, in one
-- fixed order, so lock acquisition cannot interleave with the policy edits:
-- `lab_orders` first, then its children (the patient app's read path:
-- lab_orders, lab_*), then the denied parents alphabetically.
--
-- Behavioural change to a policy this migration does NOT edit
-- (`domain_events_publish`, 20261205124000): its patient arm admits
-- `hospital_id IS NULL OR EXISTS (SELECT 1 FROM hospital_medical_records ...)`.
-- With `hospital_medical_records` unreadable under patient scope, that arm is
-- NULL-hospital-only. Nothing breaks today (PrismaOutbox never sets
-- hospitalId); a future patient-scope publisher that sets hospital_id is
-- refused, fail-closed. The policy is left as is.
--
-- `patient_emergency_contacts` stays readable by the patient (own rows),
-- pending the owner's decision; #84 does not name it.
--
-- Own transaction (Prisma does not wrap). Pre-apply check:
-- prisma/roles/patient-read-deny-preapply-check.sql. Rollback:
-- prisma/rollbacks/20261208100000_patient_scope_clinical_read_deny.down.sql.
-- Idempotent: a policy already rewritten is left alone.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.lab_orders, public.lab_results, public.lab_specimens, public.lab_attachments,
  public.lab_timeline_events, public.patient_chronic_conditions,
  public.hospital_medical_records, public.hospital_medical_record_conditions, public.medical_records,
  public.patient_allergies, public.patient_clinical_alerts, public.patient_doctor_assignments,
  public.patient_documents, public.patient_medical_history, public.patient_medications,
  public.patient_notes, public.patient_studies, public.patient_vital_signs, public.prescriptions,
  public.queue_entries, public.waiting_room_entries IN ACCESS EXCLUSIVE MODE;

-- ── 1. Patient arm removed from the 15 denied parents ───────────────────
DO $deny_parents$
DECLARE
  t text;
  r record;
  arm constant text :=
    '\s+WHEN ''patient''::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\) AS current_patient_id\)\)';
  q text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'medical_records', 'prescriptions', 'patient_allergies', 'patient_medications',
    'patient_clinical_alerts', 'patient_doctor_assignments', 'patient_documents',
    'patient_medical_history', 'patient_notes', 'patient_studies', 'patient_vital_signs',
    'hospital_medical_record_conditions', 'queue_entries', 'waiting_room_entries',
    'hospital_medical_records']
  LOOP
    SELECT * INTO r FROM pg_policies
     WHERE schemaname = 'public' AND tablename = t AND policyname = t || '_read';
    IF NOT FOUND THEN RAISE EXCEPTION 'patient_read_deny: % has no _read policy', t; END IF;
    q := regexp_replace(r.qual, arm, '', 'g');
    IF q IS DISTINCT FROM r.qual THEN
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.policyname, t, q);
    ELSIF r.qual ~ 'current_patient_id' THEN
      RAISE EXCEPTION 'patient_read_deny: %.% has an unrecognised patient arm: %', t, r.policyname, r.qual;
    END IF;
  END LOOP;
END
$deny_parents$;

-- ── 2./3. lab_orders children and patient_chronic_conditions ────────────
ALTER POLICY lab_results_read ON public.lab_results USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_results.lab_order_id)
  AND (SELECT app_rls.scope()) IS DISTINCT FROM 'patient');
ALTER POLICY lab_specimens_read ON public.lab_specimens USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_specimens.lab_order_id)
  AND (SELECT app_rls.scope()) IS DISTINCT FROM 'patient');
ALTER POLICY lab_attachments_read ON public.lab_attachments USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_attachments.lab_order_id)
  AND (SELECT app_rls.scope()) IS DISTINCT FROM 'patient');
ALTER POLICY lab_timeline_events_read ON public.lab_timeline_events USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_timeline_events.lab_order_id)
  AND (SELECT app_rls.scope()) IS DISTINCT FROM 'patient');
ALTER POLICY patient_chronic_conditions_read ON public.patient_chronic_conditions USING (
  EXISTS (SELECT 1 FROM public.patients p WHERE p.id = patient_chronic_conditions.patient_id)
  AND (SELECT app_rls.scope()) IS DISTINCT FROM 'patient');

-- ── 4. lab_orders: no NULL-hospital rows for a patient ──────────────────
DO $lab_orders$
DECLARE
  r record;
  q text;
BEGIN
  SELECT * INTO r FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'lab_orders' AND policyname = 'lab_orders_read';
  IF NOT FOUND THEN RAISE EXCEPTION 'patient_read_deny: lab_orders_read missing'; END IF;
  q := regexp_replace(r.qual,
    'WHEN ''patient''::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\) AS current_patient_id\)\)',
    'WHEN ''patient''::text THEN ((patient_id = ( SELECT app_rls.current_patient_id() AS current_patient_id)) AND (hospital_id IS NOT NULL))',
    'g');
  IF q IS DISTINCT FROM r.qual THEN
    EXECUTE format('ALTER POLICY lab_orders_read ON public.lab_orders USING (%s)', q);
  ELSIF r.qual !~ 'hospital_id IS NOT NULL' THEN
    RAISE EXCEPTION 'patient_read_deny: lab_orders_read has an unrecognised patient arm: %', r.qual;
  END IF;
END
$lab_orders$;

-- ── Asserts ──────────────────────────────────────────────────────────────
DO $assert$
DECLARE
  bad text;
  n integer;
BEGIN
  -- no patient arm left on the 15 parents
  SELECT string_agg(tablename, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public' AND policyname = tablename || '_read'
     AND tablename IN ('medical_records', 'prescriptions', 'patient_allergies', 'patient_medications',
       'patient_clinical_alerts', 'patient_doctor_assignments', 'patient_documents', 'patient_medical_history',
       'patient_notes', 'patient_studies', 'patient_vital_signs', 'hospital_medical_record_conditions',
       'queue_entries', 'waiting_room_entries', 'hospital_medical_records')
     AND (qual ~ 'current_patient_id' OR qual ~ '''patient''');
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'patient_read_deny: patient arm still present on %', bad; END IF;

  -- the 15 keep their system and hospital arms
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND policyname = tablename || '_read'
     AND tablename IN ('medical_records', 'prescriptions', 'patient_allergies', 'patient_medications',
       'patient_clinical_alerts', 'patient_doctor_assignments', 'patient_documents', 'patient_medical_history',
       'patient_notes', 'patient_studies', 'patient_vital_signs', 'hospital_medical_record_conditions',
       'queue_entries', 'waiting_room_entries', 'hospital_medical_records')
     AND qual ~ 'WHEN ''system''::text THEN true' AND qual ~ 'WHEN ''hospital''::text THEN' AND qual ~ 'ELSE false\s+END';
  IF n <> 15 THEN RAISE EXCEPTION 'patient_read_deny: expected 15 rewritten parents, found %', n; END IF;

  -- the RESTRICTIVE deny policies are still there
  SELECT count(*) INTO n FROM pg_policies WHERE schemaname = 'public' AND policyname LIKE '%\_deny\_patient\_scope';
  IF n < 31 THEN RAISE EXCEPTION 'patient_read_deny: expected >= 31 _deny_patient_scope policies, found %', n; END IF;

  -- the allowed tables still admit the patient
  SELECT string_agg(tablename, ', ') INTO bad FROM (
    SELECT t AS tablename FROM unnest(ARRAY['appointments', 'lab_orders', 'patients']) t
     WHERE NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t
                         AND p.policyname = t || '_read' AND p.qual ~ 'current_patient_id')) x;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'patient_read_deny: patient arm lost on an allowed table: %', bad; END IF;

  -- conversations_read (the other consumer of the patient arm) is untouched
  SELECT count(*) INTO n FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'conversations' AND policyname = 'conversations_read'
     AND qual ~ 'WHEN ''patient''::text THEN \(patient_id = \( SELECT app_rls\.current_patient_id\(\)';
  IF n <> 1 THEN RAISE EXCEPTION 'patient_read_deny: conversations_read changed'; END IF;

  -- 20261205192000's catalog checks still hold
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'current_setting\(''app\.';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'patient_read_deny: policies read a setting directly: %', bad; END IF;
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
         ~ '(?<!SELECT )app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'patient_read_deny: policies call a context getter per row: %', bad; END IF;
END
$assert$;

COMMIT;
