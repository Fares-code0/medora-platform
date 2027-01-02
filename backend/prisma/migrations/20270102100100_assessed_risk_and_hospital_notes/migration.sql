-- migration-risk: reviewed
-- risk: changes two defaults, adds four columns and one table, and moves every shared medical note: to the hospital when the patient has a record at one only and it was opened with the patient, and to a table that no hospital reads otherwise. No note and no risk level is lost or changed
-- lock-impact: ACCESS EXCLUSIVE on patients and hospital_patient_states for one pass over the patients with a note (lock_timeout 5s). Traffic is stopped for the release (docs/PRODUCTION_SETUP.md)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback and re-apply (test/post-563-migrations.e2e-spec.ts)
--
-- A risk level is somebody's assessment, and a medical note is one hospital's.
--
-- 1. A new patient had the risk level "low" that nobody had assessed. Now it is
--    "not assessed" until a person with access to the chart sets one, and the
--    database itself writes down who and when. The levels that exist stay as they
--    are. They have no name and date: nothing says whether somebody chose them.
-- 2. `patients.medical_notes` was one text for all hospitals, so each one
--    overwrote the other's. Now each hospital has its own. Nobody wrote down
--    when a note was written, so a record proves something only if it was there
--    before any note could be: opened when the patient was registered, which
--    writes the patient, the note and the record together. A note is that
--    hospital's when it is also the only record (records are never deleted, so
--    no other hospital ever reached the patient). An only record opened later
--    proves nothing: the note may be older, and another hospital's. Every such
--    note is kept in `retired_patient_notes`, which no hospital reads, until somebody
--    decides (docs/multi-hospital/LEGACY_RECORDS.md).
--
-- Rollback: prisma/rollbacks/20270102100100_assessed_risk_and_hospital_notes.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.patients, public.hospital_medical_records, public.hospital_patient_states IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would move only part of the notes.
SET LOCAL row_security = off;

-- ── 1. Risk level ────────────────────────────────────────────────────────
ALTER TABLE public.patients ALTER COLUMN risk_level SET DEFAULT 'not_assessed';
ALTER TABLE public.hospital_patient_states
  ALTER COLUMN risk_level SET DEFAULT 'not_assessed',
  ADD COLUMN risk_assessed_by uuid,
  ADD COLUMN risk_assessed_at timestamptz(3),
  ADD COLUMN medical_notes text,
  ADD CONSTRAINT hospital_patient_states_risk_assessed_by_fkey
    FOREIGN KEY (risk_assessed_by) REFERENCES public.users (id) ON UPDATE CASCADE ON DELETE SET NULL,
  ADD CONSTRAINT hospital_patient_states_risk_assessed_check CHECK (
    (risk_assessed_at IS NOT NULL OR risk_assessed_by IS NULL)
    AND (risk_level <> 'not_assessed' OR risk_assessed_at IS NULL));

-- The database stamps the assessment: the caller cannot name somebody else, or
-- set a level without a stamp. Setting the same level again confirms it.
CREATE FUNCTION public.hospital_patient_states_risk_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NOT row_security_active(TG_RELID) OR app_rls.scope() = 'system' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.risk_level::text <> 'not_assessed' OR NEW.risk_assessed_at IS NOT NULL THEN
      RAISE EXCEPTION 'a new record has no risk assessment' USING ERRCODE = '42501';
    END IF;
  ELSIF NEW.risk_level IS DISTINCT FROM OLD.risk_level
     OR NEW.risk_assessed_by IS DISTINCT FROM OLD.risk_assessed_by
     OR NEW.risk_assessed_at IS DISTINCT FROM OLD.risk_assessed_at THEN
    IF NEW.risk_level::text = 'not_assessed' THEN
      RAISE EXCEPTION 'an assessment is replaced by another one, not withdrawn' USING ERRCODE = '42501';
    END IF;
    IF app_rls.non_clinical_actor_ctx(app_rls.scope(), app_rls.current_user_id()) IS NOT FALSE THEN
      RAISE EXCEPTION 'administration and reception do not assess a risk level' USING ERRCODE = '42501';
    END IF;
    NEW.risk_assessed_by := app_rls.current_user_id();
    NEW.risk_assessed_at := clock_timestamp();
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.hospital_patient_states_risk_guard() FROM PUBLIC;
CREATE TRIGGER hospital_patient_states_risk_guard
  BEFORE INSERT OR UPDATE OF risk_level, risk_assessed_by, risk_assessed_at ON public.hospital_patient_states
  FOR EACH ROW EXECUTE FUNCTION public.hospital_patient_states_risk_guard();

-- ── 2. Medical notes ─────────────────────────────────────────────────────
CREATE TABLE public.retired_patient_notes (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  patient_id uuid NOT NULL,
  note text NOT NULL,
  -- The hospital whose note it is, when the evidence or a person said so.
  hospital_medical_record_id uuid,
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT retired_patient_notes_pkey PRIMARY KEY (id),
  CONSTRAINT retired_patient_notes_patient_id_fkey FOREIGN KEY (patient_id)
    REFERENCES public.patients (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT retired_patient_notes_record_fkey FOREIGN KEY (hospital_medical_record_id)
    REFERENCES public.hospital_medical_records (id) ON UPDATE CASCADE ON DELETE RESTRICT
);
CREATE UNIQUE INDEX retired_patient_notes_patient_id_key ON public.retired_patient_notes (patient_id);
ALTER TABLE public.retired_patient_notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY signed_tenant_context ON public.retired_patient_notes AS RESTRICTIVE
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);
-- No permissive policy: no context of the application reads or writes it.

-- Five seconds: the application gives the two rows of one registration their
-- times one after the other. Too short a time only means that a person decides.
INSERT INTO public.retired_patient_notes (patient_id, note, hospital_medical_record_id)
SELECT p.id, p.medical_notes,
       CASE WHEN count(h.id) = 1 AND min(h.created_at) <= p.created_at + interval '5 seconds' THEN (array_agg(h.id))[1] END
  FROM public.patients p
  LEFT JOIN public.hospital_medical_records h ON h.patient_id = p.id
 WHERE btrim(p.medical_notes) <> ''
 GROUP BY p.id;

-- Nobody changed these charts today: they keep their date, which is their version too.
ALTER TABLE public.hospital_patient_states DISABLE TRIGGER hospital_patient_states_set_updated_at;
UPDATE public.hospital_patient_states s SET medical_notes = n.note
  FROM public.retired_patient_notes n WHERE n.hospital_medical_record_id = s.hospital_medical_record_id;
ALTER TABLE public.hospital_patient_states ENABLE TRIGGER hospital_patient_states_set_updated_at;

ALTER TABLE public.patients DISABLE TRIGGER patients_set_updated_at;
UPDATE public.patients SET medical_notes = NULL WHERE medical_notes IS NOT NULL;
ALTER TABLE public.patients ENABLE TRIGGER patients_set_updated_at;

DO $report$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.retired_patient_notes WHERE hospital_medical_record_id IS NULL;
  IF n > 0 THEN
    RAISE WARNING '% shared medical note(s) belong to no hospital on the evidence and are shown to none', n;
  END IF;
END
$report$;

-- The shared columns are closed to every hospital, the note now among them.
-- 'low' is the default that the previous release still sends with a new patient.
CREATE OR REPLACE FUNCTION public.patients_shared_state_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) THEN
    IF NEW.medical_notes IS NOT NULL THEN
      RAISE EXCEPTION 'a medical note belongs to one hospital, not to the patient' USING ERRCODE = '42501';
    END IF;
    IF app_rls.scope() IS DISTINCT FROM 'system' THEN
      IF TG_OP = 'INSERT' THEN
        IF NEW.status::text <> 'active' OR NEW.risk_level::text NOT IN ('not_assessed', 'low') OR NEW.deleted_at IS NOT NULL THEN
          RAISE EXCEPTION 'status, risk level and removal belong to one hospital, not to the patient'
            USING ERRCODE = '42501';
        END IF;
      ELSIF NEW.status IS DISTINCT FROM OLD.status OR NEW.risk_level IS DISTINCT FROM OLD.risk_level
         OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
        RAISE EXCEPTION 'status, risk level and removal belong to one hospital, not to the patient'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
DROP TRIGGER patients_a_shared_state_guard ON public.patients;
CREATE TRIGGER patients_a_shared_state_guard
  BEFORE INSERT OR UPDATE OF status, risk_level, deleted_at, medical_notes ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.patients_shared_state_guard();

-- Deployed by another role than the owner of the tables: the new objects are
-- the owner's all the same.
DO $owner$
DECLARE
  o regrole := (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.patients'::regclass);
BEGIN
  IF o <> current_user::regrole THEN
    EXECUTE format('ALTER TABLE public.retired_patient_notes OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION public.hospital_patient_states_risk_guard() OWNER TO %s', o);
  END IF;
END
$owner$;

COMMIT;
