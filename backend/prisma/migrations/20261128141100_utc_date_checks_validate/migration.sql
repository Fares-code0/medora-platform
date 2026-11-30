-- H1, second step: validate the UTC date checks re-added NOT VALID by
-- 20261128141000, in a transaction of its own.
--
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE — reads and writes go on
-- during the scan — whereas the previous migration's ALTER … ADD needed
-- ACCESS EXCLUSIVE; keeping them in separate transactions means the strong
-- lock is held only for the catalog change. A detection query runs first; if a
-- violating row exists the constraint stays NOT VALID (still enforced for new
-- and updated rows) and a NOTICE gives the query to find the rows.
BEGIN;

DO $validate$
DECLARE bad bigint;
BEGIN
  SELECT count(*) INTO bad FROM public.medical_records
   WHERE follow_up_date < (visit_date AT TIME ZONE 'UTC')::date;
  IF bad = 0 THEN
    ALTER TABLE public.medical_records VALIDATE CONSTRAINT medical_records_follow_up_after_visit;
  ELSE
    RAISE NOTICE 'H1: % medical_records rows have follow_up_date before the UTC visit date; medical_records_follow_up_after_visit left NOT VALID. Find them with: SELECT id, visit_date, follow_up_date FROM public.medical_records WHERE follow_up_date < (visit_date AT TIME ZONE ''UTC'')::date', bad;
  END IF;

  SELECT count(*) INTO bad FROM public.patients
   WHERE date_of_birth > (now() AT TIME ZONE 'UTC')::date;
  IF bad = 0 THEN
    ALTER TABLE public.patients VALIDATE CONSTRAINT patients_date_of_birth_past;
  ELSE
    RAISE NOTICE 'H1: % patients rows have a date_of_birth after the current UTC date; patients_date_of_birth_past left NOT VALID. Find them with: SELECT id, date_of_birth FROM public.patients WHERE date_of_birth > (now() AT TIME ZONE ''UTC'')::date', bad;
  END IF;
END
$validate$;

COMMIT;
