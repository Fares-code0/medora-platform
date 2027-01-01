-- migration-risk: reviewed
-- risk: adds two columns, three constraints, one trigger and one restrictive policy to patient_emergency_contacts, and replaces its unique index by two; fills the new columns, deletes and overwrites nothing. After it the application must be the version that writes them
-- lock-impact: ACCESS EXCLUSIVE on patient_emergency_contacts and SHARE ROW EXCLUSIVE on hospital_medical_records, for the catalogue change and one UPDATE (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback (clean and refused) and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- An emergency contact belongs to the hospital that recorded it (ADR-065).
--
-- Contacts were one list for all hospitals of a patient. Now each belongs to a
-- Hospital Medical Record, as an allergy does, and each hospital has its own
-- primary contact. The patient still reads their own contacts, whichever
-- hospital recorded them: `patient_emergency_contacts_read` does not change.
--
-- An existing contact goes to a hospital only on evidence, in this order: the
-- patient has one Hospital Medical Record; or whoever wrote it worked at that
-- time at exactly one of the hospitals that have a record; or exactly one of
-- the records existed then. A contact with no such answer keeps no hospital:
-- the patient reads it, and no hospital does until somebody assigns it.
-- docs/multi-hospital/DATA_MODEL_CHANGES.md §6 says how.
--
-- Rollback: prisma/rollbacks/20261231100200_emergency_contact_hospital.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.hospital_medical_records IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.patient_emergency_contacts IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would fill only part of the rows.
SET LOCAL row_security = off;

ALTER TABLE public.patient_emergency_contacts
  ADD COLUMN hospital_id uuid,
  ADD COLUMN hospital_medical_record_id uuid;

-- `updated_at` says when a person changed the contact, not when this ran.
ALTER TABLE public.patient_emergency_contacts DISABLE TRIGGER patient_emergency_contacts_set_updated_at;

WITH held AS (
  SELECT c.id, h.id AS record_id, h.hospital_id,
         count(*) OVER w AS records,
         worked.here,
         count(*) FILTER (WHERE worked.here) OVER w AS worked_at,
         h.created_at <= c.created_at AS existed,
         count(*) FILTER (WHERE h.created_at <= c.created_at) OVER w AS existed_then
    FROM public.patient_emergency_contacts c
    JOIN public.hospital_medical_records h ON h.patient_id = c.patient_id
    CROSS JOIN LATERAL (SELECT
         EXISTS (SELECT 1 FROM public.doctor_employments e JOIN public.doctors d ON d.id = e.doctor_id
                  WHERE d.user_id = c.created_by AND e.hospital_id = h.hospital_id
                    AND e.started_at <= c.created_at AND (e.ended_at IS NULL OR e.ended_at > c.created_at))
      OR EXISTS (SELECT 1 FROM public.hospital_staff_affiliations a JOIN public.staff_members s ON s.id = a.staff_id
                  WHERE s.user_id = c.created_by AND a.hospital_id = h.hospital_id
                    AND a.started_at <= c.created_at AND (a.ended_at IS NULL OR a.ended_at > c.created_at)) AS here) worked
  WINDOW w AS (PARTITION BY c.id)
)
UPDATE public.patient_emergency_contacts c
   SET hospital_id = held.hospital_id, hospital_medical_record_id = held.record_id
  FROM held
 WHERE held.id = c.id
   AND CASE WHEN held.records = 1 THEN true
            WHEN held.worked_at = 1 THEN held.here
            WHEN held.worked_at = 0 AND held.existed_then = 1 THEN held.existed
            ELSE false END;

ALTER TABLE public.patient_emergency_contacts ENABLE TRIGGER patient_emergency_contacts_set_updated_at;

DO $report$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.patient_emergency_contacts c
   WHERE c.hospital_id IS NULL AND c.deleted_at IS NULL
     AND EXISTS (SELECT 1 FROM public.hospital_medical_records r WHERE r.patient_id = c.patient_id);
  IF n > 0 THEN
    RAISE WARNING '% emergency contact(s) belong to no hospital on the evidence and are shown to none', n;
  END IF;
END
$report$;

ALTER TABLE public.patient_emergency_contacts
  ADD CONSTRAINT patient_emergency_contacts_hospital_scope_pair_check
    CHECK ((hospital_id IS NULL) = (hospital_medical_record_id IS NULL)),
  ADD CONSTRAINT patient_emergency_contacts_hospital_medical_record_fkey
    FOREIGN KEY (hospital_medical_record_id, hospital_id, patient_id)
    REFERENCES public.hospital_medical_records (id, hospital_id, patient_id) ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE INDEX patient_emergency_contacts_hospital_scope_idx
  ON public.patient_emergency_contacts (hospital_id, hospital_medical_record_id) WHERE hospital_id IS NOT NULL;

-- One primary contact per hospital, not per patient: naming one must neither
-- fail on, nor change, another hospital's.
DROP INDEX public.patient_emergency_contacts_one_primary;
CREATE UNIQUE INDEX patient_emergency_contacts_one_primary
  ON public.patient_emergency_contacts (hospital_medical_record_id)
  WHERE is_primary AND hospital_medical_record_id IS NOT NULL;
CREATE UNIQUE INDEX patient_emergency_contacts_legacy_one_primary
  ON public.patient_emergency_contacts (patient_id)
  WHERE is_primary AND hospital_medical_record_id IS NULL;

CREATE TRIGGER hospitalscope_patient_emergency_contacts_trg
  BEFORE UPDATE OF hospital_id, hospital_medical_record_id ON public.patient_emergency_contacts
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('hospital_id', 'hospital_medical_record_id');

-- On top of every existing policy: a hospital reads and writes its own rows only.
CREATE POLICY patient_emergency_contacts_one_hospital ON public.patient_emergency_contacts AS RESTRICTIVE
  USING ((SELECT app_rls.scope()) IS DISTINCT FROM 'hospital'
         OR hospital_id = (SELECT app_rls.current_hospital_id()))
  WITH CHECK ((SELECT app_rls.scope()) IS DISTINCT FROM 'hospital'
         OR hospital_id = (SELECT app_rls.current_hospital_id()));

COMMIT;
