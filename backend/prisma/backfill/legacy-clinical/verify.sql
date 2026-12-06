-- D-12 legacy allergies / medications — VERIFY the import (read-only).
--
--   PGTZ=UTC psql "$OWNER_URL" -v ON_ERROR_STOP=1 -f prisma/backfill/legacy-clinical/verify.sql
--
-- Per category: source rows now vs ledger rows, and an order-independent
-- checksum over (source_id, md5(original)) on both sides. `ok` is true when
-- every current legacy source row is in the ledger with its original values
-- unchanged. `drifted` = imported rows whose source has been edited since
-- (the ledger keeps the original; not an error, reported for review).
-- `left_scope` = ledger rows whose source is no longer legacy (deleted, or
-- attributed to a hospital by the evidence-based backfill) — provenance kept.
-- Optional patient filter: SET medora.legacy_patient_ids = '{uuid,...}'.
BEGIN READ ONLY;

WITH params AS (SELECT NULLIF(current_setting('medora.legacy_patient_ids', true), '')::uuid[] AS ids),
src AS (
  SELECT s.category, s.source_table, s.source_column, s.source_id, md5(s.original::text) AS checksum
    FROM params, public.legacy_clinical_validated_rows(params.ids) AS s
   WHERE s.disposition = 'eligible'   -- held / rejected rows are never imported (see dry-run report)
),
excluded AS (
  SELECT s.category, count(*) AS n
    FROM params, public.legacy_clinical_validated_rows(params.ids) AS s
   WHERE s.disposition <> 'eligible' GROUP BY s.category
),
led AS (
  SELECT e.category, e.source_table, e.source_column, e.source_id, e.original_checksum AS checksum
    FROM params, public.legacy_clinical_entries AS e
   WHERE params.ids IS NULL OR e.patient_id = ANY (params.ids)
),
joined AS (
  SELECT COALESCE(s.category, l.category) AS category, s.source_id AS src_id, l.source_id AS led_id,
         s.checksum AS src_sum, l.checksum AS led_sum
    FROM src AS s
    FULL JOIN led AS l
      ON l.source_table = s.source_table AND l.source_column = s.source_column AND l.source_id = s.source_id
),
cats AS (SELECT unnest(ARRAY['allergy', 'medication', 'encounter_allergy', 'encounter_medication']) AS category)
SELECT c.category,
       count(j.src_id)                                                  AS source_rows,
       count(j.led_id) FILTER (WHERE j.src_id IS NOT NULL)              AS imported_rows,
       count(*) FILTER (WHERE j.src_id IS NOT NULL AND j.led_id IS NULL) AS missing,
       count(*) FILTER (WHERE j.src_id IS NOT NULL AND j.led_id IS NOT NULL AND j.src_sum <> j.led_sum) AS drifted,
       count(*) FILTER (WHERE j.src_id IS NULL AND j.led_id IS NOT NULL) AS left_scope,
       md5(COALESCE(string_agg(j.src_id::text || ':' || j.src_sum, ',' ORDER BY j.src_id)
                      FILTER (WHERE j.src_id IS NOT NULL), ''))            AS source_checksum,
       md5(COALESCE(string_agg(j.led_id::text || ':' || j.led_sum, ',' ORDER BY j.led_id)
                      FILTER (WHERE j.src_id IS NOT NULL AND j.led_id IS NOT NULL), '')) AS imported_checksum,
       (count(*) FILTER (WHERE j.src_id IS NOT NULL AND (j.led_id IS NULL OR j.src_sum <> j.led_sum)) = 0) AS ok,
       COALESCE(max(x.n), 0)                                              AS excluded_by_rule
  FROM cats AS c
  LEFT JOIN excluded AS x ON x.category = c.category
  LEFT JOIN joined AS j ON j.category = c.category
 GROUP BY c.category
 ORDER BY c.category;

ROLLBACK;
