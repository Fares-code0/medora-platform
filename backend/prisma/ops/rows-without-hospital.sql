-- After the migrations 20261231100000, 20261231100100 and 20261231100200: which
-- chronic conditions, conversations between colleagues and emergency contacts
-- have no hospital, and are therefore shown to none. `prisma migrate deploy` does
-- not print the warning that counts them, so this is the step that tells.
--
--   psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f backend/prisma/ops/rows-without-hospital.sql
--
-- As the owner. Reads only; prints ids, no names and no text. Ends with an error
-- (psql exit status 3) while a row is left. What to do with each:
-- docs/multi-hospital/DATA_MODEL_CHANGES.md §6.
\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;
-- A role that Row-Level Security filters would find nothing: refuse instead.
SET LOCAL row_security = off;

-- `records` = 0: the patient has a record at no hospital, so there is no chart
-- that the condition is missing from. Listed, but it does not fail the step.
SELECT c.patient_id, c.condition_id, c.recorded_by, c.created_at,
       (SELECT count(*) FROM public.hospital_medical_records r WHERE r.patient_id = c.patient_id) AS records
  FROM public.patient_chronic_conditions c
 WHERE NOT EXISTS (SELECT 1 FROM public.hospital_medical_record_conditions h
                    WHERE h.patient_id = c.patient_id AND h.condition_id = c.condition_id)
 ORDER BY c.patient_id, c.condition_id;

SELECT id, created_at FROM public.conversations WHERE NOT with_patient AND staff_hospital_id IS NULL ORDER BY created_at, id;

-- As for the conditions, `records` = 0 is listed and does not fail the step.
SELECT c.id, c.patient_id, c.created_by, c.created_at,
       (SELECT count(*) FROM public.hospital_medical_records r WHERE r.patient_id = c.patient_id) AS records
  FROM public.patient_emergency_contacts c
 WHERE c.hospital_id IS NULL AND c.deleted_at IS NULL
 ORDER BY c.patient_id, c.id;

DO $check$
DECLARE
  conditions bigint;
  threads bigint;
  contacts bigint;
BEGIN
  SELECT count(*) INTO conditions FROM public.patient_chronic_conditions c
   WHERE NOT EXISTS (SELECT 1 FROM public.hospital_medical_record_conditions h
                      WHERE h.patient_id = c.patient_id AND h.condition_id = c.condition_id)
     AND EXISTS (SELECT 1 FROM public.hospital_medical_records r WHERE r.patient_id = c.patient_id);
  SELECT count(*) INTO threads FROM public.conversations WHERE NOT with_patient AND staff_hospital_id IS NULL;
  SELECT count(*) INTO contacts FROM public.patient_emergency_contacts c
   WHERE c.hospital_id IS NULL AND c.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM public.hospital_medical_records r WHERE r.patient_id = c.patient_id);
  IF conditions + threads + contacts > 0 THEN
    RAISE EXCEPTION '% chronic condition(s), % conversation(s) and % emergency contact(s) have no hospital and are shown to none', conditions, threads, contacts
      USING ERRCODE = '55000';
  END IF;
  RAISE NOTICE 'every chronic condition and emergency contact of a patient with a record, and every conversation, has its hospital';
END
$check$;
COMMIT;
