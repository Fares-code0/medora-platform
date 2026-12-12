-- #271 (and the database half of #278): unique indexes that ignore soft delete.
--
-- A soft-deleted row (`deleted_at IS NOT NULL`) is invisible to every read,
-- yet it still occupied its unique key, so the application could not record
-- the same thing again. For allergies that is a patient-safety defect: an
-- allergy removed by mistake could not be re-recorded and the prescribing
-- safety screen kept proceeding without it. This migration makes the unique
-- indexes of the clinical/patient tables whose rows the application
-- re-creates PARTIAL on `deleted_at IS NULL`, so a live row still cannot be
-- duplicated but a removed row no longer blocks its own replacement.
--
--   index                                             before                          after
--   patient_allergies_hospital_unique                 (hmr_id, allergen)              ... AND deleted_at IS NULL
--     WHERE hospital_medical_record_id IS NOT NULL
--   patient_allergies_legacy_unique                   (patient_id, allergen)          ... AND deleted_at IS NULL
--     WHERE hospital_medical_record_id IS NULL
--   patient_insurance_patient_id_policy_number_key    (patient_id, policy_number)     WHERE deleted_at IS NULL
--   patient_insurance_one_active                      (patient_id) WHERE is_active    WHERE is_active AND deleted_at IS NULL
--   record_treatment_plan_items_record_id_position_key (record_id, position)          WHERE deleted_at IS NULL
--
-- Each index keeps its name and its key columns; only the predicate changes.
--
-- Not changed here, deliberately:
--   * record_diagnoses_record_id_icd_code_id_key (and record_diagnoses_one_primary):
--     `record_diagnoses` has NO `deleted_at` column, so there is nothing to
--     exclude. #278 (diagnoses are hard-deleted on replace) needs a column
--     first; that is a schema decision for the Backend/clinical owner.
--   * record_allergies_record_id_allergen_key, lab_results_lab_order_id_analyte_key:
--     the application restores removed rows by upsert (#271 audit).
--   * patient_emergency_contacts_one_primary: not hit.
--   * Generated-identifier keys (patients_mrn_key, *_public_id_key,
--     appointments_id_hospital_key): never re-created.
--   * OUT OF SCOPE - identity/admin tables, an explicit owner/product
--     question (email and licence numbers may be meant to stay unique even
--     after deletion): users_email_key, users_username_key,
--     doctors_employee_id_key, doctors_license_number_key,
--     doctors_user_id_key, admin_profiles_user_id_key, staff_members_email_key,
--     staff_shift_assignments_hospital_unique / _legacy_unique,
--     departments_name_key, rooms_hospital_name_key, rooms_legacy_name_key
--     (#261), holidays_name_date_key, policies_title_version_key,
--     hospitals_email_key, hospital_locations_hospital_id_name_key,
--     clinics_hospital_id_name_key, hospital_departments_hospital_id_name_key.
--
-- Safety of the change: a partial unique index covers a subset of the rows the
-- old full index covered, so every state the old index admitted is admitted by
-- the new one; no data can violate it. `prisma/roles/soft-delete-partial-uniques-preapply-check.sql`
-- verifies the five old definitions are exactly what this migration expects
-- (the migration also asserts that itself, so it fails closed if a catalog
-- differs) and reports how many soft-deleted rows will newly stop blocking.
--
-- Locks: DROP INDEX + CREATE UNIQUE INDEX (not CONCURRENTLY, which cannot run
-- in a transaction) take ACCESS EXCLUSIVE on the table for the duration of the
-- index build; the tables are small (allergies, insurance, treatment-plan
-- items), `lock_timeout` bounds the wait. Row-level security is untouched.
--
-- Rollback: prisma/rollbacks/20261212100000_soft_delete_partial_uniques.down.sql
-- (fails if soft-deleted duplicates were created meanwhile; it carries the
-- detection query).

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Take all three tables up front in one fixed order, so a concurrent writer that
-- touches several of them cannot deadlock with the index swaps below.
LOCK TABLE public.patient_allergies, public.patient_insurance, public.record_treatment_plan_items
  IN ACCESS EXCLUSIVE MODE;

-- Fail closed if an index is not the one this migration was written against.
DO $soft_delete_uniques$
DECLARE
  expected CONSTANT text[][] := ARRAY[
    ARRAY['patient_allergies_hospital_unique',
          'CREATE UNIQUE INDEX patient_allergies_hospital_unique ON public.patient_allergies USING btree (hospital_medical_record_id, allergen) WHERE (hospital_medical_record_id IS NOT NULL)'],
    ARRAY['patient_allergies_legacy_unique',
          'CREATE UNIQUE INDEX patient_allergies_legacy_unique ON public.patient_allergies USING btree (patient_id, allergen) WHERE (hospital_medical_record_id IS NULL)'],
    ARRAY['patient_insurance_patient_id_policy_number_key',
          'CREATE UNIQUE INDEX patient_insurance_patient_id_policy_number_key ON public.patient_insurance USING btree (patient_id, policy_number)'],
    ARRAY['patient_insurance_one_active',
          'CREATE UNIQUE INDEX patient_insurance_one_active ON public.patient_insurance USING btree (patient_id) WHERE is_active'],
    ARRAY['record_treatment_plan_items_record_id_position_key',
          'CREATE UNIQUE INDEX record_treatment_plan_items_record_id_position_key ON public.record_treatment_plan_items USING btree (record_id, "position")']
  ];
  i int;
  actual text;
BEGIN
  FOR i IN 1 .. array_length(expected, 1) LOOP
    SELECT pg_get_indexdef(c.oid) INTO actual
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = expected[i][1] AND c.relkind = 'i';
    IF actual IS DISTINCT FROM expected[i][2] THEN
      RAISE EXCEPTION 'index % is not the expected definition: %', expected[i][1], coalesce(actual, '<missing>')
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$soft_delete_uniques$;

DROP INDEX public.patient_allergies_hospital_unique;
CREATE UNIQUE INDEX patient_allergies_hospital_unique
  ON public.patient_allergies (hospital_medical_record_id, allergen)
  WHERE hospital_medical_record_id IS NOT NULL AND deleted_at IS NULL;

DROP INDEX public.patient_allergies_legacy_unique;
CREATE UNIQUE INDEX patient_allergies_legacy_unique
  ON public.patient_allergies (patient_id, allergen)
  WHERE hospital_medical_record_id IS NULL AND deleted_at IS NULL;

DROP INDEX public.patient_insurance_patient_id_policy_number_key;
CREATE UNIQUE INDEX patient_insurance_patient_id_policy_number_key
  ON public.patient_insurance (patient_id, policy_number)
  WHERE deleted_at IS NULL;

DROP INDEX public.patient_insurance_one_active;
CREATE UNIQUE INDEX patient_insurance_one_active
  ON public.patient_insurance (patient_id)
  WHERE is_active AND deleted_at IS NULL;

DROP INDEX public.record_treatment_plan_items_record_id_position_key;
CREATE UNIQUE INDEX record_treatment_plan_items_record_id_position_key
  ON public.record_treatment_plan_items (record_id, position)
  WHERE deleted_at IS NULL;

COMMIT;
