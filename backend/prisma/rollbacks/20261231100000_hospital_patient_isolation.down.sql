-- Rollback of 20261231100000_hospital_patient_isolation (DR-03).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Roll back the application first. The old shape has one status, one risk
-- level, one removal and one list of conditions for all hospitals of a
-- patient, so this REFUSES while the hospitals of a patient disagree about any
-- of them: one hospital's answer would overwrite, or be shown to, another. For
-- such a patient no rollback keeps both. Where they agree, or there is only
-- one hospital, the value goes back to the patient. The rows of
-- `hospital_medical_record_conditions` stay. A patient whom every hospital had
-- removed is removed as a person afterwards, and stays so if the migration is
-- applied again.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the checks, so that nothing changes after them.
LOCK TABLE public.patients, public.hospital_medical_records, public.hospital_patient_states,
  public.patient_chronic_conditions, public.hospital_medical_record_conditions, public.patient_insurance,
  public.patient_emergency_contacts, public.patient_access_grants IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT patient_id FROM public.hospital_patient_states
     GROUP BY patient_id HAVING count(DISTINCT (status, risk_level)) > 1) AS differ;
  IF n > 0 THEN
    RAISE EXCEPTION '% patient(s) have a different status or risk level at two hospitals', n USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO n FROM (
    SELECT patient_id FROM public.hospital_medical_records
     GROUP BY patient_id HAVING count(deleted_at) > 0 AND count(deleted_at) < count(*)) AS differ;
  IF n > 0 THEN
    RAISE EXCEPTION '% patient(s) are removed at one hospital and not at another', n USING ERRCODE = '55000';
  END IF;

  -- Every hospital with a record of the patient would read the old list. That
  -- is no news only where all of them have the condition themselves. An old row
  -- goes away only where every one of them has taken the condition back: as long
  -- as one never decided about it, the old row may be its only trace.
  SELECT count(*) INTO n FROM (
    SELECT c.patient_id, c.condition_id FROM public.hospital_medical_record_conditions c WHERE c.deleted_at IS NULL
    UNION
    SELECT o.patient_id, o.condition_id FROM public.patient_chronic_conditions o
     WHERE (SELECT count(DISTINCT c.hospital_id) FROM public.hospital_medical_record_conditions c
             WHERE c.patient_id = o.patient_id AND c.condition_id = o.condition_id)
         < (SELECT count(*) FROM public.hospital_medical_records h WHERE h.patient_id = o.patient_id)) AS shown
   WHERE (SELECT count(*) FROM public.hospital_medical_record_conditions c
           WHERE c.patient_id = shown.patient_id AND c.condition_id = shown.condition_id AND c.deleted_at IS NULL)
       < (SELECT count(*) FROM public.hospital_medical_records h WHERE h.patient_id = shown.patient_id);
  IF n > 0 THEN
    RAISE EXCEPTION '% chronic condition(s) are not recorded by every hospital that would read them', n
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP TRIGGER IF EXISTS patients_a_shared_state_guard ON public.patients;
DROP FUNCTION IF EXISTS public.patients_shared_state_guard();

UPDATE public.patients p SET status = s.status, risk_level = s.risk_level
  FROM (SELECT DISTINCT patient_id, status, risk_level FROM public.hospital_patient_states) s
 WHERE s.patient_id = p.id AND (p.status, p.risk_level) IS DISTINCT FROM (s.status, s.risk_level);
UPDATE public.patients p SET deleted_at = h.removed_at
  FROM (SELECT patient_id, max(deleted_at) AS removed_at FROM public.hospital_medical_records
         WHERE deleted_at IS NOT NULL GROUP BY patient_id) h
 WHERE h.patient_id = p.id AND p.deleted_at IS NULL;
-- What every hospital took back stays taken back (see the check above). Their
-- own rows keep it.
DELETE FROM public.patient_chronic_conditions o
 WHERE EXISTS (SELECT 1 FROM public.hospital_medical_record_conditions c
                WHERE c.patient_id = o.patient_id AND c.condition_id = o.condition_id)
   AND NOT EXISTS (SELECT 1 FROM public.hospital_medical_record_conditions c
                    WHERE c.patient_id = o.patient_id AND c.condition_id = o.condition_id AND c.deleted_at IS NULL);
INSERT INTO public.patient_chronic_conditions (patient_id, condition_id, diagnosed_on, recorded_by, created_at)
SELECT DISTINCT ON (patient_id, condition_id) patient_id, condition_id, diagnosed_on, recorded_by, created_at
  FROM public.hospital_medical_record_conditions
 WHERE deleted_at IS NULL
 ORDER BY patient_id, condition_id, created_at
ON CONFLICT DO NOTHING;

DROP POLICY IF EXISTS patient_chronic_conditions_retired ON public.patient_chronic_conditions;

DROP TRIGGER IF EXISTS hospital_medical_records_opened ON public.hospital_medical_records;
DROP FUNCTION IF EXISTS public.hospital_medical_record_opened();
DROP TABLE IF EXISTS public.hospital_patient_states;

DROP POLICY IF EXISTS patient_access_grants_live_record_update ON public.patient_access_grants;
DROP POLICY IF EXISTS patient_access_grants_live_record_insert ON public.patient_access_grants;
DROP POLICY IF EXISTS patient_emergency_contacts_live_record_insert ON public.patient_emergency_contacts;
DROP POLICY IF EXISTS patient_emergency_contacts_live_record_delete ON public.patient_emergency_contacts;
DROP POLICY IF EXISTS patient_emergency_contacts_live_record_update ON public.patient_emergency_contacts;
DROP POLICY IF EXISTS patient_insurance_live_record_insert ON public.patient_insurance;
DROP POLICY IF EXISTS patient_insurance_live_record_delete ON public.patient_insurance;
DROP POLICY IF EXISTS patient_insurance_live_record_update ON public.patient_insurance;
DROP POLICY IF EXISTS patients_live_record_update ON public.patients;

CREATE OR REPLACE VIEW app_rls_private.care_team AS
  SELECT d.user_id, a.patient_id, a.hospital_id
    FROM public.patient_doctor_assignments a
    JOIN public.patients p ON p.id = a.patient_id
    JOIN public.doctors d ON d.id = a.doctor_id
    JOIN public.users u ON u.id = d.user_id
    JOIN public.roles r ON r.id = u.role_id
    JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
    JOIN public.hospitals h ON h.id = a.hospital_id
   WHERE a.revoked_at IS NULL AND p.deleted_at IS NULL
     AND d.deleted_at IS NULL
     AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
     AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'doctor'
     AND e.ended_at IS NULL
     AND h.status = 'ACTIVE' AND h.deleted_at IS NULL;
ALTER TABLE public.hospital_medical_records DROP COLUMN IF EXISTS deleted_at;

COMMIT;
