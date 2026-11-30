-- WS4-M6 - `validate_scoped_clinical_links` checked patient equality only when
-- one side of a link carried a Hospital Medical Record, so a legacy
-- (hospital-less) encounter could cite another patient's legacy appointment
-- (probe X4), and likewise for medications->prescriptions, studies->lab orders,
-- vitals->records and prescriptions->records. Every one of those tables has
-- `patient_id NOT NULL` and the trigger's own messages already state the rule
-- ("must belong to the same patient"); it now holds for every row.
--
-- Unchanged: the `notifications` branch (its patient_id is nullable - a
-- staff-only notification has none), the trigger definitions (they still fire
-- only on INSERT and on UPDATE OF the link / scope columns, so this applies to
-- NEW writes only: an existing mismatched row is not touched, and fails only if
-- someone re-points its link or scope), and the hospital/record checks.
--
-- Detection first: the NOTICE reports existing cross-patient links per table
-- (they are left as they are - a data repair is a clinical decision). The
-- same queries are in test/db-clinical-integrity.e2e-spec.ts.
--
-- Not covered (needs owner approval, WS4-M6 Fix B): a parent's patient_id
-- changing after a child cited it (X10), and satisfaction_surveys (X5).
BEGIN;

DO $detect$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT 'medical_records->appointments' AS link, count(*) AS n FROM public.medical_records c JOIN public.appointments p ON p.id = c.appointment_id WHERE c.patient_id <> p.patient_id
    UNION ALL SELECT 'patient_medications->prescriptions', count(*) FROM public.patient_medications c JOIN public.prescriptions p ON p.id = c.prescription_id WHERE c.patient_id <> p.patient_id
    UNION ALL SELECT 'patient_studies->lab_orders', count(*) FROM public.patient_studies c JOIN public.lab_orders p ON p.id = c.lab_order_id WHERE c.patient_id <> p.patient_id
    UNION ALL SELECT 'patient_vital_signs->medical_records', count(*) FROM public.patient_vital_signs c JOIN public.medical_records p ON p.id = c.record_id WHERE c.patient_id <> p.patient_id
    UNION ALL SELECT 'prescriptions->medical_records', count(*) FROM public.prescriptions c JOIN public.medical_records p ON p.id = c.record_id WHERE c.patient_id <> p.patient_id
  LOOP
    IF r.n > 0 THEN
      RAISE NOTICE 'M6 detection: % existing cross-patient links on % (left unchanged; they fail only if their link is rewritten)', r.n, r.link;
    END IF;
  END LOOP;
END
$detect$;

CREATE OR REPLACE FUNCTION public.validate_scoped_clinical_links()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  new_row jsonb := to_jsonb(NEW);
  target_scope record;
  target_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'patient_medications' AND new_row ->> 'prescription_id' IS NOT NULL THEN
    SELECT hospital_id, hospital_medical_record_id, patient_id
      INTO target_scope FROM public.prescriptions
     WHERE id = (new_row ->> 'prescription_id')::uuid;
    -- WS4-M6: the patient must match ALWAYS, legacy (hospital-less) rows included.
    IF NOT FOUND OR
       target_scope.patient_id::text IS DISTINCT FROM new_row ->> 'patient_id' OR
       ((target_scope.hospital_medical_record_id IS NOT NULL OR new_row ->> 'hospital_medical_record_id' IS NOT NULL) AND
        (target_scope.hospital_id::text IS DISTINCT FROM new_row ->> 'hospital_id' OR
         target_scope.hospital_medical_record_id::text IS DISTINCT FROM new_row ->> 'hospital_medical_record_id')) THEN
      RAISE EXCEPTION 'Medication prescription must belong to the same patient and hospital medical record'
        USING ERRCODE = '23514', CONSTRAINT = 'patient_medications_prescription_scope_check';
    END IF;
  ELSIF TG_TABLE_NAME = 'patient_studies' AND new_row ->> 'lab_order_id' IS NOT NULL THEN
    SELECT hospital_id, hospital_medical_record_id, patient_id
      INTO target_scope FROM public.lab_orders
     WHERE id = (new_row ->> 'lab_order_id')::uuid;
    -- WS4-M6: the patient must match ALWAYS, legacy (hospital-less) rows included.
    IF NOT FOUND OR
       target_scope.patient_id::text IS DISTINCT FROM new_row ->> 'patient_id' OR
       ((target_scope.hospital_medical_record_id IS NOT NULL OR new_row ->> 'hospital_medical_record_id' IS NOT NULL) AND
        (target_scope.hospital_id::text IS DISTINCT FROM new_row ->> 'hospital_id' OR
         target_scope.hospital_medical_record_id::text IS DISTINCT FROM new_row ->> 'hospital_medical_record_id')) THEN
      RAISE EXCEPTION 'Study lab order must belong to the same patient and hospital medical record'
        USING ERRCODE = '23514', CONSTRAINT = 'patient_studies_lab_order_scope_check';
    END IF;
  ELSIF TG_TABLE_NAME = 'medical_records' AND new_row ->> 'appointment_id' IS NOT NULL THEN
    SELECT hospital_id, hospital_medical_record_id, patient_id
      INTO target_scope FROM public.appointments
     WHERE id = (new_row ->> 'appointment_id')::uuid;
    -- WS4-M6: the patient must match ALWAYS, legacy (hospital-less) rows included.
    IF NOT FOUND OR
       target_scope.patient_id::text IS DISTINCT FROM new_row ->> 'patient_id' OR
       ((target_scope.hospital_medical_record_id IS NOT NULL OR new_row ->> 'hospital_medical_record_id' IS NOT NULL) AND
        (target_scope.hospital_id::text IS DISTINCT FROM new_row ->> 'hospital_id' OR
         target_scope.hospital_medical_record_id::text IS DISTINCT FROM new_row ->> 'hospital_medical_record_id')) THEN
      RAISE EXCEPTION 'Encounter appointment must belong to the same patient and hospital medical record'
        USING ERRCODE = '23514', CONSTRAINT = 'medical_records_appointment_scope_check';
    END IF;
  ELSIF TG_TABLE_NAME = 'patient_vital_signs' AND new_row ->> 'record_id' IS NOT NULL THEN
    SELECT hospital_id, hospital_medical_record_id, patient_id
      INTO target_scope FROM public.medical_records
     WHERE id = (new_row ->> 'record_id')::uuid;
    -- WS4-M6: the patient must match ALWAYS, legacy (hospital-less) rows included.
    IF NOT FOUND OR
       target_scope.patient_id::text IS DISTINCT FROM new_row ->> 'patient_id' OR
       ((target_scope.hospital_medical_record_id IS NOT NULL OR new_row ->> 'hospital_medical_record_id' IS NOT NULL) AND
        (target_scope.hospital_id::text IS DISTINCT FROM new_row ->> 'hospital_id' OR
         target_scope.hospital_medical_record_id::text IS DISTINCT FROM new_row ->> 'hospital_medical_record_id')) THEN
      RAISE EXCEPTION 'Vital sign encounter must belong to the same patient and hospital medical record'
        USING ERRCODE = '23514', CONSTRAINT = 'patient_vital_signs_record_scope_check';
    END IF;
  ELSIF TG_TABLE_NAME = 'prescriptions' AND new_row ->> 'record_id' IS NOT NULL THEN
    SELECT hospital_id, hospital_medical_record_id, patient_id
      INTO target_scope FROM public.medical_records
     WHERE id = (new_row ->> 'record_id')::uuid;
    -- WS4-M6: the patient must match ALWAYS, legacy (hospital-less) rows included.
    IF NOT FOUND OR
       target_scope.patient_id::text IS DISTINCT FROM new_row ->> 'patient_id' OR
       ((target_scope.hospital_medical_record_id IS NOT NULL OR new_row ->> 'hospital_medical_record_id' IS NOT NULL) AND
        (target_scope.hospital_id::text IS DISTINCT FROM new_row ->> 'hospital_id' OR
         target_scope.hospital_medical_record_id::text IS DISTINCT FROM new_row ->> 'hospital_medical_record_id')) THEN
      RAISE EXCEPTION 'Clinical order encounter must belong to the same patient and hospital medical record'
        USING ERRCODE = '23514', CONSTRAINT = 'clinical_order_record_scope_check';
    END IF;
  ELSIF TG_TABLE_NAME = 'notifications' THEN
    IF new_row ->> 'record_id' IS NOT NULL THEN
      target_id := (new_row ->> 'record_id')::uuid;
      SELECT hospital_id, hospital_medical_record_id, patient_id
        INTO target_scope FROM public.medical_records WHERE id = target_id;
    ELSIF new_row ->> 'lab_order_id' IS NOT NULL THEN
      target_id := (new_row ->> 'lab_order_id')::uuid;
      SELECT hospital_id, hospital_medical_record_id, patient_id
        INTO target_scope FROM public.lab_orders WHERE id = target_id;
    ELSIF new_row ->> 'prescription_id' IS NOT NULL THEN
      target_id := (new_row ->> 'prescription_id')::uuid;
      SELECT hospital_id, hospital_medical_record_id, patient_id
        INTO target_scope FROM public.prescriptions WHERE id = target_id;
    ELSIF new_row ->> 'appointment_id' IS NOT NULL THEN
      target_id := (new_row ->> 'appointment_id')::uuid;
      SELECT hospital_id, hospital_medical_record_id, patient_id
        INTO target_scope FROM public.appointments WHERE id = target_id;
    ELSE
      RETURN NEW;
    END IF;
    IF NOT FOUND OR
       ((target_scope.hospital_medical_record_id IS NOT NULL OR new_row ->> 'hospital_medical_record_id' IS NOT NULL) AND
        (target_scope.patient_id::text IS DISTINCT FROM new_row ->> 'patient_id' OR
         target_scope.hospital_id::text IS DISTINCT FROM new_row ->> 'hospital_id' OR
         target_scope.hospital_medical_record_id::text IS DISTINCT FROM new_row ->> 'hospital_medical_record_id')) THEN
      RAISE EXCEPTION 'Notification target must belong to the same patient and hospital medical record'
        USING ERRCODE = '23514', CONSTRAINT = 'notifications_target_scope_check';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;

COMMIT;
