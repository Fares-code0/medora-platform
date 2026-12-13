-- Rollback of 20261213100000_record_clinical_lists_soft_delete (#278).
--
-- Ship it as a NEW migration (DATABASE_ROLES.md section 5 step 8), never by
-- editing the applied one, and only with the owner's approval: it removes the
-- database guarantee that clinical list rows are never hard-deleted.
--
-- It REFUSES while any diagnosis is soft-deleted: dropping `deleted_at` would
-- turn every historical diagnosis back into an active one (and could violate
-- the full uniques). Restore or decide those rows first; this file never
-- deletes clinical data. Detection query:
--   SELECT record_id, icd_code_id, deleted_at FROM public.record_diagnoses WHERE deleted_at IS NOT NULL;
-- Treatment-plan items keep their `deleted_at` (it predates this migration).

BEGIN;

SET LOCAL lock_timeout = '5s';
LOCK TABLE public.record_diagnoses, public.record_treatment_plan_items IN ACCESS EXCLUSIVE MODE;

DO $rollback$
BEGIN
  IF EXISTS (SELECT 1 FROM public.record_diagnoses WHERE deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'soft-deleted diagnoses exist; dropping deleted_at would revive them (see the header)'
      USING ERRCODE = '55000';
  END IF;
END
$rollback$;

DROP POLICY IF EXISTS record_diagnoses_no_hard_delete ON public.record_diagnoses;
DROP POLICY IF EXISTS record_treatment_plan_items_no_hard_delete ON public.record_treatment_plan_items;

DROP INDEX public.record_diagnoses_one_primary;
CREATE UNIQUE INDEX record_diagnoses_one_primary ON public.record_diagnoses (record_id) WHERE is_primary;

DROP INDEX public.record_diagnoses_record_id_icd_code_id_key;
CREATE UNIQUE INDEX record_diagnoses_record_id_icd_code_id_key ON public.record_diagnoses (record_id, icd_code_id);

ALTER TABLE public.record_diagnoses DROP COLUMN deleted_at;

COMMIT;
