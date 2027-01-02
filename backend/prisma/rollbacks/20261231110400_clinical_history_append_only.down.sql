-- Rollback of 20261231110400_clinical_history_append_only.
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- No data is involved. The previous release works with these policies in place,
-- so the application can be rolled back without this script.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guards$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'record_versions','record_timeline_events','lab_timeline_events',
    'prescription_timeline_events','prescription_history_entries','appointment_events']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_no_update', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY[
    'patient_notes','patient_allergies','patient_medications','patient_medical_history',
    'patient_vital_signs','patient_clinical_alerts','patient_documents','patient_studies',
    'hospital_medical_record_conditions','record_notes','record_allergies','record_medications',
    'record_attachments','lab_attachments','prescription_notes']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_no_hard_delete', t);
  END LOOP;
END
$guards$;

COMMIT;
