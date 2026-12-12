-- Rollback of migration 20261212100000_soft_delete_partial_uniques (#271, #278).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the five full (soft-delete-blind) unique indexes exactly as they
-- were. WARNING: this FAILS (23505, the transaction rolls back, nothing is
-- changed) if, while the partial indexes were in place, the application
-- re-created a key whose earlier row is soft-deleted - two rows (one removed,
-- one live, or two removed) now share a key. Detect them first:
--
--   SELECT 'patient_allergies_hospital' AS idx, hospital_medical_record_id::text AS k1, allergen AS k2, count(*)
--     FROM public.patient_allergies WHERE hospital_medical_record_id IS NOT NULL
--    GROUP BY 2, 3 HAVING count(*) > 1
--   UNION ALL
--   SELECT 'patient_allergies_legacy', patient_id::text, allergen, count(*)
--     FROM public.patient_allergies WHERE hospital_medical_record_id IS NULL
--    GROUP BY 2, 3 HAVING count(*) > 1
--   UNION ALL
--   SELECT 'patient_insurance_policy', patient_id::text, policy_number, count(*)
--     FROM public.patient_insurance GROUP BY 2, 3 HAVING count(*) > 1
--   UNION ALL
--   SELECT 'patient_insurance_one_active', patient_id::text, '', count(*)
--     FROM public.patient_insurance WHERE is_active GROUP BY 2 HAVING count(*) > 1
--   UNION ALL
--   SELECT 'record_treatment_plan_items', record_id::text, position::text, count(*)
--     FROM public.record_treatment_plan_items GROUP BY 2, 3 HAVING count(*) > 1;
--
-- Any row returned must be resolved (hard-delete or re-key the soft-deleted
-- duplicate - a clinical-data decision for the data owner) before rolling back.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP INDEX public.patient_allergies_hospital_unique;
CREATE UNIQUE INDEX patient_allergies_hospital_unique
  ON public.patient_allergies (hospital_medical_record_id, allergen)
  WHERE hospital_medical_record_id IS NOT NULL;

DROP INDEX public.patient_allergies_legacy_unique;
CREATE UNIQUE INDEX patient_allergies_legacy_unique
  ON public.patient_allergies (patient_id, allergen)
  WHERE hospital_medical_record_id IS NULL;

DROP INDEX public.patient_insurance_patient_id_policy_number_key;
CREATE UNIQUE INDEX patient_insurance_patient_id_policy_number_key
  ON public.patient_insurance (patient_id, policy_number);

DROP INDEX public.patient_insurance_one_active;
CREATE UNIQUE INDEX patient_insurance_one_active
  ON public.patient_insurance (patient_id)
  WHERE is_active;

DROP INDEX public.record_treatment_plan_items_record_id_position_key;
CREATE UNIQUE INDEX record_treatment_plan_items_record_id_position_key
  ON public.record_treatment_plan_items (record_id, position);

COMMIT;
