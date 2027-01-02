-- Rollback of 20270102100100_assessed_risk_and_hospital_notes.
--
-- NOT a migration: Prisma never reads this folder (see
-- docs/multi-hospital/DATABASE_ROLES.md §5). Roll back the application first.
--
-- REFUSES while the old shape cannot hold what was written since: a patient
-- whose risk nobody assessed, which the previous release would show as an error,
-- or a note that a hospital wrote or changed, which would be every hospital's
-- again. Names and dates of assessments are lost; the audit trail keeps them.
-- The enum value of 20270102100000 stays: PostgreSQL cannot remove one.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.patients, public.hospital_medical_records, public.hospital_patient_states,
  public.retired_patient_notes IN ACCESS EXCLUSIVE MODE;
SET LOCAL row_security = off;

DO $guard$
DECLARE
  unassessed bigint;
  notes bigint;
BEGIN
  SELECT (SELECT count(*) FROM public.hospital_patient_states WHERE risk_level = 'not_assessed')
       + (SELECT count(*) FROM public.patients WHERE risk_level = 'not_assessed') INTO unassessed;
  SELECT count(*) INTO notes FROM public.hospital_patient_states s
    LEFT JOIN public.retired_patient_notes n ON n.hospital_medical_record_id = s.hospital_medical_record_id
   WHERE s.medical_notes IS DISTINCT FROM n.note;
  IF unassessed + notes > 0 THEN
    RAISE EXCEPTION '% risk level(s) that nobody assessed and % note(s) of one hospital do not fit the previous release', unassessed, notes
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

ALTER TABLE public.patients DISABLE TRIGGER USER;
UPDATE public.patients p SET medical_notes = n.note FROM public.retired_patient_notes n WHERE n.patient_id = p.id;
ALTER TABLE public.patients ENABLE TRIGGER USER;

DROP TRIGGER patients_a_shared_state_guard ON public.patients;
CREATE OR REPLACE FUNCTION public.patients_shared_state_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status::text <> 'active' OR NEW.risk_level::text <> 'low' OR NEW.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION 'status, risk level and removal belong to one hospital, not to the patient'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW.risk_level IS DISTINCT FROM OLD.risk_level
       OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
      RAISE EXCEPTION 'status, risk level and removal belong to one hospital, not to the patient'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER patients_a_shared_state_guard
  BEFORE INSERT OR UPDATE OF status, risk_level, deleted_at ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.patients_shared_state_guard();

DROP TRIGGER hospital_patient_states_risk_guard ON public.hospital_patient_states;
DROP FUNCTION public.hospital_patient_states_risk_guard();
ALTER TABLE public.hospital_patient_states
  ALTER COLUMN risk_level SET DEFAULT 'low',
  DROP CONSTRAINT hospital_patient_states_risk_assessed_check,
  DROP COLUMN risk_assessed_by, DROP COLUMN risk_assessed_at, DROP COLUMN medical_notes;
ALTER TABLE public.patients ALTER COLUMN risk_level SET DEFAULT 'low';
DROP TABLE public.retired_patient_notes;
COMMIT;
