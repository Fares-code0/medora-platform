-- Rollback of migration 20261204130000_rls_clinical_write_policies (#69, #85).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores exactly the policies of 20261124130000_rls_enforcement/migration.sql
-- (:140-160 parents, :181-207 children, :235-253 patients_update and identity
-- children; the generating statements are repeated verbatim), and removes the
-- helper function, the guard function and its trigger. `clinical_writable` was
-- never modified. `patients_read` and `appointment_reschedule_requests` are
-- untouched by the migration and by this file.
--
-- WARNING: rolling back reopens patient-scope writes to the clinical tree and
-- controlled-access writes to the children (#69, #85).

BEGIN;

DROP TRIGGER appointments_a_patient_cancel_guard ON public.appointments;
DROP FUNCTION app_rls.appointments_patient_cancel_guard();
DROP TRIGGER appointment_reschedule_proposals_a_patient_guard ON public.appointment_reschedule_proposals;
DROP FUNCTION app_rls.appointment_reschedule_proposals_patient_guard();

-- Parents
DO $clinical$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'appointments','lab_orders','medical_records','patient_doctor_assignments','prescriptions',
    'hospital_medical_record_conditions',
    'patient_allergies','patient_clinical_alerts','patient_documents','patient_medical_history',
    'patient_medications','patient_notes','patient_studies','patient_vital_signs',
    'hospital_medical_records','queue_entries','waiting_room_entries']
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_insert', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_update', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_delete', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (app_rls.clinical_writable(hospital_id, patient_id))',
      t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (app_rls.clinical_writable(hospital_id, patient_id)) WITH CHECK (app_rls.clinical_writable(hospital_id, patient_id))',
      t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (app_rls.clinical_writable(hospital_id, patient_id))',
      t || '_delete', t);
  END LOOP;
END
$clinical$;

-- Children
DO $children$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('record_allergies','record_id','medical_records'),('record_attachments','record_id','medical_records'),
    ('record_diagnoses','record_id','medical_records'),('record_issue_reports','record_id','medical_records'),
    ('record_medications','record_id','medical_records'),('record_notes','record_id','medical_records'),
    ('record_timeline_events','record_id','medical_records'),('record_treatment_plan_items','record_id','medical_records'),
    ('record_versions','record_id','medical_records'),
    ('lab_results','lab_order_id','lab_orders'),('lab_specimens','lab_order_id','lab_orders'),
    ('lab_attachments','lab_order_id','lab_orders'),('lab_timeline_events','lab_order_id','lab_orders'),
    ('prescription_history_entries','prescription_id','prescriptions'),('prescription_notes','prescription_id','prescriptions'),
    ('prescription_safety_warnings','prescription_id','prescriptions'),('prescription_timeline_events','prescription_id','prescriptions'),
    ('appointment_events','appointment_id','appointments'),('appointment_reschedule_proposals','appointment_id','appointments')
  ) AS m(child, fk, parent)
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.child || '_read', r.child);
    EXECUTE format('DROP POLICY %I ON public.%I', r.child || '_insert', r.child);
    EXECUTE format('DROP POLICY %I ON public.%I', r.child || '_update', r.child);
    EXECUTE format('DROP POLICY %I ON public.%I', r.child || '_delete', r.child);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I)) WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I))',
      r.child || '_via_' || r.parent, r.child, r.parent, r.child, r.fk, r.parent, r.child, r.fk);
  END LOOP;
END
$children$;

-- patients_update: the patient branch returns (verbatim from :235-240).
DROP POLICY patients_update ON public.patients;
CREATE POLICY patients_update ON public.patients FOR UPDATE USING (
  app_rls.scope() = 'system'
  OR (app_rls.scope() = 'patient' AND id = app_rls.current_patient_id())
  OR (app_rls.scope() = 'hospital'
      AND EXISTS (SELECT 1 FROM public.hospital_medical_records h
                   WHERE h.patient_id = patients.id AND h.hospital_id = app_rls.current_hospital_id())));

-- Identity children
DO $identity_children$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_emergency_contacts','patient_insurance','patient_chronic_conditions'] LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_read', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_insert', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_update', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_delete', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (EXISTS (SELECT 1 FROM public.patients p WHERE p.id = %I.patient_id)) WITH CHECK (EXISTS (SELECT 1 FROM public.patients p WHERE p.id = %I.patient_id))',
      t || '_via_patient', t, t, t);
  END LOOP;
END
$identity_children$;

DROP FUNCTION app_rls.clinical_staff_writable(uuid, uuid);

COMMIT;
