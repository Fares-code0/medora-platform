-- migration-risk: reviewed
-- risk: adds one function and one trigger; no row changes
-- lock-impact: SHARE ROW EXCLUSIVE on hospital_medical_records for the trigger, without a scan (lock_timeout 5s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback and re-apply (test/post-563-migrations.e2e-spec.ts)
--
-- A hospital does not remove a patient whose critical result waits for a review.
--
-- The application refuses every removal today (PATIENT_REMOVAL_POLICY). This is
-- the rule underneath, for the day it does not: a critical value that nobody has
-- reviewed keeps the patient in the hospital's list, whichever code asks. The
-- value counts as not reviewed as in `critical-lab-recipient.repository.ts`.
--
-- Rollback: prisma/rollbacks/20270102100400_removal_keeps_critical_results.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- With the rights of the owner: not everybody who may remove a patient reads
-- laboratory orders. Nobody may call it, so it tells no one about them; whether
-- it binds the caller is asked in the WHEN clause, which runs as the caller.
CREATE FUNCTION public.hospital_medical_records_removal_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.lab_orders o
     WHERE o.patient_id = NEW.patient_id AND o.hospital_id = NEW.hospital_id
       AND o.has_critical_result AND o.deleted_at IS NULL
       AND (o.reviewed_at IS NULL OR EXISTS (
         SELECT 1 FROM public.lab_results r
          WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL
            AND r.flag IN ('critical-low', 'critical-high') AND r.resulted_at > o.reviewed_at))) THEN
    RAISE EXCEPTION 'a critical laboratory result of this patient waits for a review'
      USING ERRCODE = '23514', CONSTRAINT = 'hospital_medical_records_removal_critical_result';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.hospital_medical_records_removal_guard() FROM PUBLIC;

CREATE TRIGGER hospital_medical_records_removal_guard
  BEFORE UPDATE OF deleted_at ON public.hospital_medical_records
  FOR EACH ROW
  WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL
        AND pg_catalog.row_security_active('public.hospital_medical_records'::regclass))
  EXECUTE FUNCTION public.hospital_medical_records_removal_guard();

DO $owner$
DECLARE
  o regrole := (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.patients'::regclass);
BEGIN
  IF o <> current_user::regrole THEN
    EXECUTE format('ALTER FUNCTION public.hospital_medical_records_removal_guard() OWNER TO %s', o);
  END IF;
END
$owner$;

COMMIT;
