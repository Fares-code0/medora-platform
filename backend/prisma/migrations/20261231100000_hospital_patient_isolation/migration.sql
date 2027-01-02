-- migration-risk: reviewed
-- risk: adds one column, one table, its policies and three triggers, and restrictive policies on five tables; copies rows, deletes and overwrites none. After it the application must be the version that reads the new places
-- lock-impact: ACCESS EXCLUSIVE on patients, hospital_medical_records, patient_chronic_conditions, hospital_medical_record_conditions and the patient tables below, for the catalogue change and two INSERT ... SELECT (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback (clean and refused) and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- What one hospital decides about a patient belongs to that hospital (DR-03).
--
--  1. Removing a patient. `hospital_medical_records.deleted_at`: the hospital
--     removed this patient from its own list. `patients.deleted_at` removed the
--     person at every hospital, so a hospital can no longer set it. Rows that
--     already have it keep it.
--  2. Status and risk level. `hospital_patient_states`, one row per Hospital
--     Medical Record. Every existing record starts with the value it shows
--     today. `patients.status` and `patients.risk_level` keep their last value
--     and are not used any more.
--     It is a table of its own, not two columns: the holder of an approved
--     grant for `identity` can read another hospital's record row, and the
--     grant does not cover a clinical judgement.
--  3. Chronic conditions. `hospital_medical_record_conditions` holds them.
--     `patient_chronic_conditions` keeps its rows, and only `system` reads it.
--
-- A condition moves to a hospital only on evidence, in this order: the patient
-- has one Hospital Medical Record; or whoever recorded it worked at that time
-- at exactly one of the hospitals that have a record; or exactly one of the
-- records existed then. A condition with no such answer stays where it was and
-- no hospital sees it: docs/multi-hospital/DATA_MODEL_CHANGES.md says how to
-- list and assign it.
--
-- Rollback: prisma/rollbacks/20261231100000_hospital_patient_isolation.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.patients, public.hospital_medical_records, public.patient_chronic_conditions,
  public.hospital_medical_record_conditions, public.patient_insurance, public.patient_emergency_contacts,
  public.patient_access_grants IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would copy only part of the rows.
SET LOCAL row_security = off;

-- ── 1. A hospital removes a patient from its own list ────────────────────
ALTER TABLE public.hospital_medical_records ADD COLUMN deleted_at timestamptz(3);

-- The care team of a patient that a hospital removed is nobody there.
CREATE OR REPLACE VIEW app_rls_private.care_team AS
  SELECT d.user_id, a.patient_id, a.hospital_id
    FROM public.patient_doctor_assignments a
    JOIN public.patients p ON p.id = a.patient_id
    JOIN public.hospital_medical_records m ON m.patient_id = a.patient_id AND m.hospital_id = a.hospital_id
    JOIN public.doctors d ON d.id = a.doctor_id
    JOIN public.users u ON u.id = d.user_id
    JOIN public.roles r ON r.id = u.role_id
    JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
    JOIN public.hospitals h ON h.id = a.hospital_id
   WHERE a.revoked_at IS NULL AND p.deleted_at IS NULL
     AND m.deleted_at IS NULL
     AND d.deleted_at IS NULL
     AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
     AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'doctor'
     AND e.ended_at IS NULL
     AND h.status = 'ACTIVE' AND h.deleted_at IS NULL;

-- What the hospitals of a patient share (name and contact details, contacts,
-- insurance) is changed only by a hospital that still has the patient.
CREATE POLICY patients_live_record_update ON public.patients AS RESTRICTIVE FOR UPDATE USING (
  (SELECT app_rls.scope()) IS DISTINCT FROM 'hospital'
  OR EXISTS (SELECT 1 FROM public.hospital_medical_records h
              WHERE h.patient_id = patients.id AND h.hospital_id = (SELECT app_rls.current_hospital_id())
                AND h.deleted_at IS NULL));

DO $policies$
DECLARE
  t text;
  c text;
  rule constant text := '((SELECT app_rls.scope()) IS DISTINCT FROM ''hospital'''
    ' OR EXISTS (SELECT 1 FROM public.hospital_medical_records h'
    ' WHERE h.patient_id = %1$I.patient_id AND h.hospital_id = (SELECT app_rls.current_hospital_id())'
    ' AND h.deleted_at IS NULL))';
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_insurance', 'patient_emergency_contacts'] LOOP
    FOREACH c IN ARRAY ARRAY['update', 'delete'] LOOP
      EXECUTE format('CREATE POLICY %1$s_live_record_%2$s ON public.%1$I AS RESTRICTIVE FOR %2$s USING ' || rule, t, c);
    END LOOP;
  END LOOP;
  -- A grant is ended by a hospital that still has the patient; nobody deletes one.
  EXECUTE format('CREATE POLICY %1$s_live_record_update ON public.%1$I AS RESTRICTIVE FOR UPDATE USING ' || rule,
    'patient_access_grants');
  FOREACH t IN ARRAY ARRAY['patient_insurance', 'patient_emergency_contacts', 'patient_access_grants'] LOOP
    EXECUTE format('CREATE POLICY %1$s_live_record_insert ON public.%1$I AS RESTRICTIVE FOR INSERT WITH CHECK ' || rule, t);
  END LOOP;
END
$policies$;

-- ── 2. Status and risk level, per hospital ───────────────────────────────
CREATE TABLE public.hospital_patient_states (
  hospital_medical_record_id uuid NOT NULL,
  hospital_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  status public."patient_status" NOT NULL DEFAULT 'active',
  risk_level public."risk_level" NOT NULL DEFAULT 'low',
  created_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT hospital_patient_states_pkey PRIMARY KEY (hospital_medical_record_id, hospital_id, patient_id),
  CONSTRAINT hospital_patient_states_record_fkey
    FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id)
    REFERENCES public.hospital_medical_records (id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE CASCADE
);

INSERT INTO public.hospital_patient_states (hospital_medical_record_id, hospital_id, patient_id, status, risk_level)
SELECT h.id, h.hospital_id, h.patient_id, p.status, p.risk_level
  FROM public.hospital_medical_records h
  JOIN public.patients p ON p.id = h.patient_id;

CREATE TRIGGER hospital_patient_states_set_updated_at BEFORE UPDATE ON public.hospital_patient_states
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER hospitalscope_patient_state_trg
  BEFORE UPDATE OF hospital_medical_record_id, hospital_id, patient_id ON public.hospital_patient_states
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('hospital_medical_record_id', 'hospital_id', 'patient_id');

-- Every record has its state, whoever opens it. A new record starts with the
-- defaults, never with what another hospital decided.
CREATE FUNCTION public.hospital_medical_record_opened()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  INSERT INTO public.hospital_patient_states (hospital_medical_record_id, hospital_id, patient_id)
  VALUES (NEW.id, NEW.hospital_id, NEW.patient_id);
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION public.hospital_medical_record_opened() FROM PUBLIC;
CREATE TRIGGER hospital_medical_records_opened AFTER INSERT ON public.hospital_medical_records
  FOR EACH ROW EXECUTE FUNCTION public.hospital_medical_record_opened();

ALTER TABLE public.hospital_patient_states ENABLE ROW LEVEL SECURITY;
CREATE POLICY signed_tenant_context ON public.hospital_patient_states AS RESTRICTIVE
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);
CREATE POLICY hospital_patient_states_read ON public.hospital_patient_states FOR SELECT USING (
  CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
    ELSE false
  END);
CREATE POLICY hospital_patient_states_insert ON public.hospital_patient_states FOR INSERT WITH CHECK (
  CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
    ELSE false
  END);
CREATE POLICY hospital_patient_states_update ON public.hospital_patient_states FOR UPDATE USING (
  CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
    ELSE false
  END);
-- No DELETE policy: a state lives as long as its record.

-- Whoever may use the records may use their state.
DO $grant$
DECLARE
  g record;
BEGIN
  FOR g IN
    SELECT a.grantee::regrole AS who, string_agg(a.privilege_type, ', ') AS what
      FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.hospital_medical_records'::regclass
       AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE')
       AND a.grantee <> 0 AND a.grantee <> c.relowner
     GROUP BY a.grantee
  LOOP
    EXECUTE format('GRANT %s ON public.hospital_patient_states TO %s', g.what, g.who);
  END LOOP;
END
$grant$;

-- The shared columns are closed to every hospital: a value written there would
-- be every hospital's again.
CREATE FUNCTION public.patients_shared_state_guard()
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
REVOKE ALL ON FUNCTION public.patients_shared_state_guard() FROM PUBLIC;
CREATE TRIGGER patients_a_shared_state_guard
  BEFORE INSERT OR UPDATE OF status, risk_level, deleted_at ON public.patients
  FOR EACH ROW EXECUTE FUNCTION public.patients_shared_state_guard();

-- ── 3. Chronic conditions, per hospital ──────────────────────────────────
WITH held AS (
  SELECT c.patient_id, c.condition_id, h.id AS record_id, h.hospital_id,
         count(*) OVER w AS records,
         worked.here,
         count(*) FILTER (WHERE worked.here) OVER w AS worked_at,
         h.created_at <= c.created_at AS existed,
         count(*) FILTER (WHERE h.created_at <= c.created_at) OVER w AS existed_then
    FROM public.patient_chronic_conditions c
    JOIN public.hospital_medical_records h ON h.patient_id = c.patient_id
    CROSS JOIN LATERAL (SELECT
         EXISTS (SELECT 1 FROM public.doctor_employments e JOIN public.doctors d ON d.id = e.doctor_id
                  WHERE d.user_id = c.recorded_by AND e.hospital_id = h.hospital_id
                    AND e.started_at <= c.created_at AND (e.ended_at IS NULL OR e.ended_at > c.created_at))
      OR EXISTS (SELECT 1 FROM public.hospital_staff_affiliations a JOIN public.staff_members s ON s.id = a.staff_id
                  WHERE s.user_id = c.recorded_by AND a.hospital_id = h.hospital_id
                    AND a.started_at <= c.created_at AND (a.ended_at IS NULL OR a.ended_at > c.created_at)) AS here) worked
  WINDOW w AS (PARTITION BY c.patient_id, c.condition_id)
), chosen AS (
  SELECT patient_id, condition_id, record_id, hospital_id FROM held
   WHERE CASE WHEN records = 1 THEN true
              WHEN worked_at = 1 THEN here
              WHEN worked_at = 0 AND existed_then = 1 THEN existed
              ELSE false END
)
INSERT INTO public.hospital_medical_record_conditions
  (hospital_medical_record_id, hospital_id, patient_id, condition_id, diagnosed_on, recorded_by, created_at)
SELECT ch.record_id, ch.hospital_id, ch.patient_id, ch.condition_id, c.diagnosed_on, c.recorded_by, c.created_at
  FROM chosen ch
  JOIN public.patient_chronic_conditions c ON c.patient_id = ch.patient_id AND c.condition_id = ch.condition_id
ON CONFLICT (hospital_medical_record_id, condition_id) WHERE deleted_at IS NULL DO NOTHING;

DO $report$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.patient_chronic_conditions c
   WHERE NOT EXISTS (SELECT 1 FROM public.hospital_medical_record_conditions h
                      WHERE h.patient_id = c.patient_id AND h.condition_id = c.condition_id);
  IF n > 0 THEN
    RAISE WARNING '% chronic condition(s) belong to no hospital on the evidence and are shown to none', n;
  END IF;
END
$report$;

CREATE POLICY patient_chronic_conditions_retired ON public.patient_chronic_conditions AS RESTRICTIVE
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');

-- Deployed by another role than the owner of the tables: the new objects are
-- the owner's all the same, as every other object of the schema.
DO $owner$
DECLARE
  o regrole := (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.patients'::regclass);
BEGIN
  IF o <> current_user::regrole THEN
    EXECUTE format('ALTER TABLE public.hospital_patient_states OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION public.hospital_medical_record_opened() OWNER TO %s', o);
    EXECUTE format('ALTER FUNCTION public.patients_shared_state_guard() OWNER TO %s', o);
  END IF;
END
$owner$;

COMMIT;
