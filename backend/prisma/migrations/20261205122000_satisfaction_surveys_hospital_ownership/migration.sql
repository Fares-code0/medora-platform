-- satisfaction_surveys: hospital ownership and Row-Level Security (D-07;
-- patient-app audit P-7, RLS_DESIGN §9).
--
-- A survey is a patient's rating (and optional free-text comment — PHI) of
-- one appointment. It had no hospital_id and no RLS: any context, or none,
-- could read every comment of every patient.
--
-- Ownership: the hospital of the appointment it rates (Direct, like the
-- appointment itself). Expand-only:
--   1. add nullable `hospital_id`, backfilled from `appointments.hospital_id`
--      (no row is changed otherwise, none removed; a legacy appointment with
--      no hospital leaves its survey unowned and visible to no hospital,
--      §2.12);
--   2. a BEFORE INSERT OR UPDATE trigger derives `hospital_id` from the
--      appointment on every write (a writer can neither omit nor forge it)
--      and refuses a survey whose patient or doctor is not the appointment's.
--      No FK on hospital_id: the appointment's own FK already guarantees it,
--      and the Prisma model keeps it a plain column (no back-relation on
--      Hospital).
--
-- Access (consumers today: only the doctor dashboard's own-rating histogram,
-- `DashboardRepository.satisfaction`, a groupBy on rating — no patient
-- identifier or comment leaves the database; no write path, no patient path
-- exists — appointments.jobs.ts records the survey dispatch as blocked):
--   read    system; hospital scope for its own hospital's surveys. No
--           platform (no PHI by default), no cross-hospital grant (a survey
--           is not part of the clinical record a grant covers), no patient
--           scope (no patient route exists — a later one must add a policy
--           deliberately).
--   write   system only, until a submission path is specified.
--
-- Rollback: DROP POLICY satisfaction_surveys_*; DISABLE ROW LEVEL SECURITY;
-- DROP TRIGGER satisfaction_surveys_derive_hospital; the column may stay.

BEGIN;

ALTER TABLE public.satisfaction_surveys ADD COLUMN IF NOT EXISTS hospital_id uuid;

UPDATE public.satisfaction_surveys s
   SET hospital_id = a.hospital_id
  FROM public.appointments a
 WHERE a.id = s.appointment_id
   AND s.hospital_id IS DISTINCT FROM a.hospital_id;

CREATE INDEX IF NOT EXISTS satisfaction_surveys_hospital_submitted_idx
  ON public.satisfaction_surveys (hospital_id, submitted_at DESC);

CREATE OR REPLACE FUNCTION public.satisfaction_surveys_derive_hospital() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_hospital uuid;
  v_patient uuid;
  v_doctor uuid;
BEGIN
  SELECT a.hospital_id, a.patient_id, a.doctor_id INTO v_hospital, v_patient, v_doctor
    FROM public.appointments a WHERE a.id = NEW.appointment_id;
  IF NOT FOUND THEN
    RETURN NEW; -- the appointment FK reports it
  END IF;
  IF NEW.patient_id IS DISTINCT FROM v_patient OR NEW.doctor_id IS DISTINCT FROM v_doctor THEN
    RAISE EXCEPTION 'satisfaction_surveys: patient and doctor must be those of the rated appointment'
      USING ERRCODE = '23514', CONSTRAINT = 'satisfaction_surveys_matches_appointment';
  END IF;
  NEW.hospital_id := v_hospital;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.satisfaction_surveys_derive_hospital() FROM PUBLIC;

DROP TRIGGER IF EXISTS satisfaction_surveys_derive_hospital ON public.satisfaction_surveys;
CREATE TRIGGER satisfaction_surveys_derive_hospital
  BEFORE INSERT OR UPDATE ON public.satisfaction_surveys
  FOR EACH ROW EXECUTE FUNCTION public.satisfaction_surveys_derive_hospital();

ALTER TABLE public.satisfaction_surveys ENABLE ROW LEVEL SECURITY;

CREATE POLICY satisfaction_surveys_read ON public.satisfaction_surveys FOR SELECT USING (
     (SELECT app_rls.scope()) = 'system'
  OR ((SELECT app_rls.scope()) = 'hospital' AND hospital_id = (SELECT app_rls.current_hospital_id())));

CREATE POLICY satisfaction_surveys_write ON public.satisfaction_surveys FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) = 'system');
CREATE POLICY satisfaction_surveys_update ON public.satisfaction_surveys FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');
CREATE POLICY satisfaction_surveys_delete ON public.satisfaction_surveys FOR DELETE
  USING ((SELECT app_rls.scope()) = 'system');

COMMIT;
