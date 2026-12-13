-- migration-risk: reviewed
-- risk: two unique indexes on record_diagnoses rebuilt as partial (deleted_at IS NULL) inside the transaction (blocking-index); both are WEAKER than before, so no existing row can violate them; ADD COLUMN is nullable with no default (catalog-only)
-- lock-impact: ACCESS EXCLUSIVE on record_diagnoses and record_treatment_plan_items, taken up front in a fixed order with lock_timeout 5s; held for the index builds on record_diagnoses (small: a few rows per medical record)
-- rehearsal: disposable PG19 copy of the data-carrying main database plus 200,000 synthetic diagnoses (20,000 records x 10, one primary each) and 100,000 plan lines: 416 ms; every row identical before and after (md5 of all columns), none soft-deleted; rollback refused while a diagnosis was soft-deleted, applied when none was, and re-applying restored the identical index fingerprint
--
-- Clinical list history is never hard-deleted (#278; the clinical data
-- retention policy: replaced or removed clinical data stays recoverable, soft
-- deletion removes it from active views, legal holds prevent deletion).
--
-- Until now an edit of a medical record HARD-deleted the previous diagnoses and
-- treatment-plan lines (`record.repository.ts` writeChildren, `deleteMany`) and
-- inserted the new ones. The old rows were recoverable from no table.
--
--   * record_diagnoses gains `deleted_at` (nullable; every existing row stays
--     active). Its two unique indexes become partial on `deleted_at IS NULL`, so
--     a replaced diagnosis no longer blocks recording the same ICD code again and
--     "one primary diagnosis" counts active rows only:
--       record_diagnoses_record_id_icd_code_id_key  (record_id, icd_code_id)  WHERE deleted_at IS NULL
--       record_diagnoses_one_primary                (record_id) WHERE is_primary AND deleted_at IS NULL
--     Each index keeps its name and key columns; only the predicate changes.
--   * record_treatment_plan_items already has `deleted_at` and a partial
--     (record_id, position) unique (20261212100000), so positions are reusable.
--   * Both tables get the `<table>_no_hard_delete` guard of
--     20261205110100_clinical_hard_delete_guard: a RESTRICTIVE DELETE policy
--     USING (false). No role bound by RLS (every application scope, `system`
--     included) can hard-delete a row; the table owner (migrations, operator
--     maintenance, retention tooling run as the owner) and FK referential
--     actions are exempt. A blocked DELETE affects 0 rows rather than raising,
--     the existing guard contract. Soft delete (UPDATE ... SET deleted_at) is
--     governed by the tables' existing UPDATE policies, so a removed row has
--     exactly the isolation of an active one (read through the parent record's
--     visibility; patient scope denied; writes need clinical-staff context).
--
-- No row is changed, moved or removed. Rollback:
-- prisma/rollbacks/20261213100000_record_clinical_lists_soft_delete.down.sql
-- (refuses while any diagnosis is soft-deleted: dropping the column would lose
-- that state).

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Both tables up front, in a fixed order, so a concurrent record edit (which
-- writes both) cannot deadlock with this migration.
LOCK TABLE public.record_diagnoses, public.record_treatment_plan_items IN ACCESS EXCLUSIVE MODE;

-- Fail closed if an index is not the one this migration was written against.
DO $record_lists_soft_delete$
DECLARE
  expected CONSTANT text[][] := ARRAY[
    ARRAY['record_diagnoses_record_id_icd_code_id_key',
          'CREATE UNIQUE INDEX record_diagnoses_record_id_icd_code_id_key ON public.record_diagnoses USING btree (record_id, icd_code_id)'],
    ARRAY['record_diagnoses_one_primary',
          'CREATE UNIQUE INDEX record_diagnoses_one_primary ON public.record_diagnoses USING btree (record_id) WHERE is_primary'],
    ARRAY['record_treatment_plan_items_record_id_position_key',
          'CREATE UNIQUE INDEX record_treatment_plan_items_record_id_position_key ON public.record_treatment_plan_items USING btree (record_id, "position") WHERE (deleted_at IS NULL)']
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
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'record_diagnoses' AND column_name = 'deleted_at') THEN
    RAISE EXCEPTION 'record_diagnoses.deleted_at already exists' USING ERRCODE = '55000';
  END IF;
END
$record_lists_soft_delete$;

ALTER TABLE public.record_diagnoses ADD COLUMN deleted_at timestamptz(3);

DROP INDEX public.record_diagnoses_record_id_icd_code_id_key;
CREATE UNIQUE INDEX record_diagnoses_record_id_icd_code_id_key
  ON public.record_diagnoses (record_id, icd_code_id)
  WHERE deleted_at IS NULL;

DROP INDEX public.record_diagnoses_one_primary;
CREATE UNIQUE INDEX record_diagnoses_one_primary
  ON public.record_diagnoses (record_id)
  WHERE is_primary AND deleted_at IS NULL;

DO $record_lists_no_hard_delete$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['record_diagnoses', 'record_treatment_plan_items'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public' AND c.relname = t AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'record_clinical_lists_soft_delete: public.% has no Row-Level Security', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = format('public.%I', t)::regclass
                                             AND polname = t || '_no_hard_delete') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (false)',
                     t || '_no_hard_delete', t);
    END IF;
  END LOOP;
END
$record_lists_no_hard_delete$;

COMMIT;
