-- Rollback of migration 20261208100000_patient_scope_clinical_read_deny (#84).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the policy catalog exactly as it was before: the patient arm of the
-- 15 parents' `_read` policies, the four lab_* children and
-- patient_chronic_conditions without the patient-scope term, and lab_orders
-- without `hospital_id IS NOT NULL`. Catalog only (ALTER POLICY). Exactness is
-- asserted by test/rls-patient-scope-read-deny.e2e-spec.ts (pg_policies
-- snapshot before == after rollback).
--
-- WARNING: rolling back reopens the patient-scope read path on the 15 parents
-- (it stays closed only by the RESTRICTIVE `<t>_deny_patient_scope` policies
-- for 14 of them) and OPENS hospital_medical_records and
-- patient_chronic_conditions to a patient's own rows again.

BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.lab_orders, public.lab_results, public.lab_specimens, public.lab_attachments,
  public.lab_timeline_events, public.patient_chronic_conditions,
  public.hospital_medical_records, public.hospital_medical_record_conditions, public.medical_records,
  public.patient_allergies, public.patient_clinical_alerts, public.patient_doctor_assignments,
  public.patient_documents, public.patient_medical_history, public.patient_medications,
  public.patient_notes, public.patient_studies, public.patient_vital_signs, public.prescriptions,
  public.queue_entries, public.waiting_room_entries IN ACCESS EXCLUSIVE MODE;

-- 1. Patient arm back on the 15 parents (before ELSE false END).
DO $restore_parents$
DECLARE
  t text;
  r record;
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
    IF NOT FOUND THEN RAISE EXCEPTION 'rollback: % has no _read policy', t; END IF;
    IF r.qual !~ 'current_patient_id' THEN
      q := regexp_replace(r.qual, '\s+ELSE false\s+END\s*$',
        ' WHEN ''patient''::text THEN (patient_id = ( SELECT app_rls.current_patient_id() AS current_patient_id)) ELSE false END');
      IF q IS NOT DISTINCT FROM r.qual THEN
        RAISE EXCEPTION 'rollback: %.% has an unrecognised shape: %', t, r.policyname, r.qual;
      END IF;
      EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.policyname, t, q);
    END IF;
  END LOOP;
END
$restore_parents$;

-- 2./3. lab_orders children and patient_chronic_conditions: as 20261124130000
-- created them (EXISTS parent only).
ALTER POLICY lab_results_read ON public.lab_results USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_results.lab_order_id));
ALTER POLICY lab_specimens_read ON public.lab_specimens USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_specimens.lab_order_id));
ALTER POLICY lab_attachments_read ON public.lab_attachments USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_attachments.lab_order_id));
ALTER POLICY lab_timeline_events_read ON public.lab_timeline_events USING (
  EXISTS (SELECT 1 FROM public.lab_orders p WHERE p.id = lab_timeline_events.lab_order_id));
ALTER POLICY patient_chronic_conditions_read ON public.patient_chronic_conditions USING (
  EXISTS (SELECT 1 FROM public.patients p WHERE p.id = patient_chronic_conditions.patient_id));

-- 4. lab_orders: NULL-hospital rows visible to the owning patient again.
DO $restore_lab_orders$
DECLARE
  r record;
  q text;
BEGIN
  SELECT * INTO r FROM pg_policies
   WHERE schemaname = 'public' AND tablename = 'lab_orders' AND policyname = 'lab_orders_read';
  IF NOT FOUND THEN RAISE EXCEPTION 'rollback: lab_orders_read missing'; END IF;
  q := regexp_replace(r.qual,
    'WHEN ''patient''::text THEN \(\(patient_id = \( SELECT app_rls\.current_patient_id\(\) AS current_patient_id\)\) AND \(hospital_id IS NOT NULL\)\)',
    'WHEN ''patient''::text THEN (patient_id = ( SELECT app_rls.current_patient_id() AS current_patient_id))',
    'g');
  IF q IS DISTINCT FROM r.qual THEN
    EXECUTE format('ALTER POLICY lab_orders_read ON public.lab_orders USING (%s)', q);
  ELSIF r.qual ~ 'hospital_id IS NOT NULL' THEN
    RAISE EXCEPTION 'rollback: lab_orders_read has an unrecognised patient arm: %', r.qual;
  END IF;
END
$restore_lab_orders$;

COMMIT;
