-- ════════════════════════════════════════════════════════════════════════
-- Pre-apply check: run BEFORE migration
-- 20261212100000_soft_delete_partial_uniques (#271, #278) in every environment.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role:
--
--   psql "<owner connection>" -v ON_ERROR_STOP=1 \
--     -f prisma/roles/soft-delete-partial-uniques-preapply-check.sql
--
-- Raises (psql exits non-zero) unless each of the five indexes the migration
-- rewrites exists with exactly the pre-migration definition (the migration
-- repeats this assertion and fails closed). It then REPORTS, never fails on,
-- how many soft-deleted rows currently hold a key (the rows that will stop
-- blocking a re-create), and confirms no live-row duplicate exists (which the
-- old full indexes already forbade, so the count must be 0).

DO $soft_delete_uniques_check$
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
  n bigint;
BEGIN
  FOR i IN 1 .. array_length(expected, 1) LOOP
    SELECT pg_get_indexdef(c.oid) INTO actual
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relname = expected[i][1] AND c.relkind = 'i';
    IF actual IS DISTINCT FROM expected[i][2] THEN
      RAISE EXCEPTION 'index % is not the expected pre-migration definition: %', expected[i][1], coalesce(actual, '<missing>')
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  -- Live-row duplicates: impossible under the old indexes; must be 0.
  SELECT count(*) INTO n FROM (
    SELECT 1 FROM public.patient_allergies WHERE deleted_at IS NULL AND hospital_medical_record_id IS NOT NULL
     GROUP BY hospital_medical_record_id, allergen HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM public.patient_allergies WHERE deleted_at IS NULL AND hospital_medical_record_id IS NULL
     GROUP BY patient_id, allergen HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM public.patient_insurance WHERE deleted_at IS NULL
     GROUP BY patient_id, policy_number HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM public.patient_insurance WHERE deleted_at IS NULL AND is_active
     GROUP BY patient_id HAVING count(*) > 1
    UNION ALL
    SELECT 1 FROM public.record_treatment_plan_items WHERE deleted_at IS NULL
     GROUP BY record_id, position HAVING count(*) > 1
  ) d;
  IF n <> 0 THEN
    RAISE EXCEPTION '% live-row duplicate key group(s) exist; the partial indexes would fail to build', n
      USING ERRCODE = '23505';
  END IF;

  FOR actual, n IN
    SELECT 'patient_allergies', count(*) FROM public.patient_allergies WHERE deleted_at IS NOT NULL
    UNION ALL SELECT 'patient_insurance', count(*) FROM public.patient_insurance WHERE deleted_at IS NOT NULL
    UNION ALL SELECT 'record_treatment_plan_items', count(*) FROM public.record_treatment_plan_items WHERE deleted_at IS NOT NULL
  LOOP
    RAISE NOTICE 'soft-deleted rows in % (stop blocking their key): %', actual, n;
  END LOOP;
END
$soft_delete_uniques_check$;
