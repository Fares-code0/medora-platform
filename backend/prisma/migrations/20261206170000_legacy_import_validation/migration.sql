-- D-12 / owner decision 5 — validation rules for the legacy allergy and
-- medication import. ADDITIVE and READ-ONLY: two new SQL functions, no table,
-- no policy, no trigger, no data. Nothing is imported by this migration.
--
-- `legacy_clinical_findings(patient_ids)` returns one row per (legacy source
-- row, finding). Every finding has a stable reason `code` and an `effect`:
--   reject  the entry is structurally unusable (no patient, no name, end date
--           before start date) — NOT imported;
--   hold    the entry is ambiguous or incomplete and needs a human decision
--           (free text that is not a single item, missing dose/frequency/
--           reaction, patient or encounter soft-deleted) — NOT imported;
--   warn    the entry is imported unchanged, and the finding is reported for
--           review (duplicates, conflicts with hospital rows, overlaps, ended
--           but still 'active', source soft-deleted ...).
-- `legacy_clinical_validated_rows(patient_ids)` is
-- `legacy_clinical_source_rows` plus `disposition` ('eligible' | 'held' |
-- 'rejected') and `reason_codes`. The dry run, the import and the verification
-- all read it, so they cannot disagree about what is eligible.
--
-- Nothing is guessed or normalised in the stored data: names are compared by
-- lower(btrim(...)) with runs of whitespace collapsed, for matching only.
-- Conditions the schema already prevents (NULL status, NULL severity, NULL
-- dates, unparseable dates — all typed NOT NULL columns) are not re-checked.
--
-- SECURITY INVOKER (sees only what the caller sees), search_path pinned, EXECUTE
-- revoked from PUBLIC: operator tooling only, like legacy_clinical_source_rows.
BEGIN;

CREATE OR REPLACE FUNCTION public.legacy_clinical_findings(p_patient_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  category text, source_table text, source_id uuid, patient_id uuid,
  code text, effect text, related_id uuid)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  WITH s AS (
    SELECT r.*,
           COALESCE(r.original ->> 'allergen', r.original ->> 'name')                       AS item,
           regexp_replace(lower(btrim(COALESCE(r.original ->> 'allergen', r.original ->> 'name'))),
                          '\s+', ' ', 'g')                                                  AS norm,
           (r.original ->> 'start_date')::date                                              AS start_date,
           (r.original ->> 'end_date')::date                                                AS end_date,
           CASE WHEN r.category = 'medication'
                 AND ((r.original ->> 'end_date') IS NULL
                      OR (r.original ->> 'end_date')::date >= (r.original ->> 'start_date')::date)
                THEN daterange((r.original ->> 'start_date')::date, (r.original ->> 'end_date')::date, '[]')
           END                                                                              AS period
      FROM public.legacy_clinical_source_rows(p_patient_ids) AS r
  ),
  pat AS (
    SELECT p.id, p.deleted_at, regexp_replace(lower(btrim(p.full_name)), '\s+', ' ', 'g') AS norm_name,
           p.date_of_birth
      FROM public.patients AS p
  ),
  -- Hospital-attributed (non-legacy) live rows of the same patients, for conflict checks.
  h_allergy AS (
    SELECT a.id, a.patient_id, a.severity::text AS severity, a.reaction,
           regexp_replace(lower(btrim(a.allergen)), '\s+', ' ', 'g') AS norm
      FROM public.patient_allergies AS a
     WHERE a.hospital_id IS NOT NULL AND a.deleted_at IS NULL
       AND (p_patient_ids IS NULL OR a.patient_id = ANY (p_patient_ids))
  ),
  all_med AS (
    -- every live medication of the patients (legacy and hospital) for duplicate/overlap checks
    SELECT m.id, m.patient_id, m.hospital_id IS NULL AS legacy, m.dosage, m.frequency, m.status::text AS status,
           regexp_replace(lower(btrim(m.name)), '\s+', ' ', 'g') AS norm,
           CASE WHEN m.end_date IS NULL OR m.end_date >= m.start_date
                THEN daterange(m.start_date, m.end_date, '[]') END AS period
      FROM public.patient_medications AS m
     WHERE m.deleted_at IS NULL AND (p_patient_ids IS NULL OR m.patient_id = ANY (p_patient_ids))
  ),
  all_allergy AS (
    SELECT a.id, a.patient_id, a.hospital_id IS NULL AS legacy, a.severity::text AS severity, a.reaction,
           regexp_replace(lower(btrim(a.allergen)), '\s+', ' ', 'g') AS norm
      FROM public.patient_allergies AS a
     WHERE a.deleted_at IS NULL AND (p_patient_ids IS NULL OR a.patient_id = ANY (p_patient_ids))
  ),
  f AS (
    -- ---- reject -------------------------------------------------------
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'PATIENT_MISSING' AS code, 'reject' AS effect, NULL::uuid AS related_id
      FROM s WHERE NOT EXISTS (SELECT 1 FROM pat WHERE pat.id = s.patient_id)
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'NAME_MISSING', 'reject', NULL
      FROM s WHERE s.item IS NULL OR btrim(s.item) = ''
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'DATE_RANGE_INVALID', 'reject', NULL
      FROM s WHERE s.category = 'medication' AND s.end_date < s.start_date
    -- ---- hold ---------------------------------------------------------
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'PATIENT_SOFT_DELETED', 'hold', NULL
      FROM s JOIN pat ON pat.id = s.patient_id WHERE pat.deleted_at IS NOT NULL
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'ENCOUNTER_RECORD_DELETED', 'hold', NULL
      FROM s JOIN public.medical_records AS r ON r.id = (s.original ->> 'record_id')::uuid
     WHERE s.category IN ('encounter_allergy', 'encounter_medication') AND r.deleted_at IS NOT NULL
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'NAME_MULTI_ITEM', 'hold', NULL
      FROM s
     WHERE btrim(COALESCE(s.item, '')) <> ''
       AND (s.item ~ '[,;/&+|\n\r]' OR s.item ~* '\m(and|or|with|plus)\M' OR length(s.item) > 80)
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'REACTION_MISSING', 'hold', NULL
      FROM s WHERE s.category IN ('allergy', 'encounter_allergy') AND btrim(COALESCE(s.original ->> 'reaction', '')) = ''
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'DOSAGE_MISSING', 'hold', NULL
      FROM s WHERE s.category IN ('medication', 'encounter_medication') AND btrim(COALESCE(s.original ->> 'dosage', '')) = ''
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'FREQUENCY_MISSING', 'hold', NULL
      FROM s WHERE s.category IN ('medication', 'encounter_medication') AND btrim(COALESCE(s.original ->> 'frequency', '')) = ''
    -- ---- warn (imported unchanged; reported) --------------------------
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'SOURCE_SOFT_DELETED', 'warn', NULL
      FROM s WHERE s.source_deleted_at IS NOT NULL
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'ACTIVE_BUT_ENDED', 'warn', NULL
      FROM s WHERE s.category = 'medication' AND s.source_deleted_at IS NULL AND s.source_status = 'active'
               AND s.end_date < (now() AT TIME ZONE 'UTC')::date
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'PATIENT_POSSIBLE_DUPLICATE', 'warn', d.id
      FROM s JOIN pat ON pat.id = s.patient_id
      JOIN pat AS d ON d.id <> pat.id AND d.deleted_at IS NULL AND d.norm_name = pat.norm_name AND d.date_of_birth = pat.date_of_birth
     WHERE pat.deleted_at IS NULL
    UNION ALL
    -- legacy vs legacy: same patient, same normalised allergen
    SELECT s.category, s.source_table, s.source_id, s.patient_id,
           CASE WHEN o.severity <> s.original ->> 'severity' THEN 'DUPLICATE_LEGACY_CONFLICT' ELSE 'DUPLICATE_LEGACY' END, 'warn', o.id
      FROM s JOIN all_allergy AS o ON o.patient_id = s.patient_id AND o.legacy AND o.norm = s.norm AND o.id <> s.source_id
     WHERE s.category = 'allergy' AND s.source_deleted_at IS NULL
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id,
           CASE WHEN o.dosage <> s.original ->> 'dosage' OR o.frequency <> s.original ->> 'frequency'
                     OR o.status <> s.source_status THEN 'DUPLICATE_LEGACY_CONFLICT' ELSE 'DUPLICATE_LEGACY' END, 'warn', o.id
      FROM s JOIN all_med AS o ON o.patient_id = s.patient_id AND o.legacy AND o.norm = s.norm AND o.id <> s.source_id
     WHERE s.category = 'medication' AND s.source_deleted_at IS NULL
    UNION ALL
    -- legacy vs hospital-attributed rows
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'CONFLICT_ALLERGY_SEVERITY', 'warn', h.id
      FROM s JOIN h_allergy AS h ON h.patient_id = s.patient_id AND h.norm = s.norm
     WHERE s.category = 'allergy' AND s.source_deleted_at IS NULL AND h.severity <> s.original ->> 'severity'
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'CONFLICT_ALLERGY_REACTION', 'warn', h.id
      FROM s JOIN h_allergy AS h ON h.patient_id = s.patient_id AND h.norm = s.norm
     WHERE s.category = 'allergy' AND s.source_deleted_at IS NULL
       AND regexp_replace(lower(btrim(h.reaction)), '\s+', ' ', 'g') <> regexp_replace(lower(btrim(COALESCE(s.original ->> 'reaction', ''))), '\s+', ' ', 'g')
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'CONFLICT_MED_DOSE_OR_FREQUENCY', 'warn', h.id
      FROM s JOIN all_med AS h ON h.patient_id = s.patient_id AND NOT h.legacy AND h.norm = s.norm
     WHERE s.category = 'medication' AND s.source_deleted_at IS NULL
       AND (h.dosage <> s.original ->> 'dosage' OR h.frequency <> s.original ->> 'frequency')
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'CONFLICT_MED_STATUS', 'warn', h.id
      FROM s JOIN all_med AS h ON h.patient_id = s.patient_id AND NOT h.legacy AND h.norm = s.norm
     WHERE s.category = 'medication' AND s.source_deleted_at IS NULL AND h.status <> s.source_status
    UNION ALL
    -- overlapping periods, same medication, legacy or hospital counterpart
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'OVERLAP_MED_PERIOD', 'warn', o.id
      FROM s JOIN all_med AS o ON o.patient_id = s.patient_id AND o.norm = s.norm AND o.id <> s.source_id
     WHERE s.category = 'medication' AND s.source_deleted_at IS NULL
       AND s.period IS NOT NULL AND o.period IS NOT NULL AND s.period && o.period
    UNION ALL
    SELECT s.category, s.source_table, s.source_id, s.patient_id, 'ENCOUNTER_ONLY_ALLERGY', 'warn', NULL
      FROM s
     WHERE s.category = 'encounter_allergy' AND s.source_deleted_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM all_allergy AS o WHERE o.patient_id = s.patient_id AND o.norm = s.norm)
  )
  SELECT f.category, f.source_table, f.source_id, f.patient_id, f.code, f.effect, f.related_id FROM f
$fn$;
REVOKE ALL ON FUNCTION public.legacy_clinical_findings(uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.legacy_clinical_validated_rows(p_patient_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  category text, source_table text, source_column text, source_id uuid, patient_id uuid,
  source_hospital_id uuid, source_status text, current_per_source boolean, original jsonb,
  source_created_at timestamptz, source_updated_at timestamptz, source_deleted_at timestamptz,
  disposition text, reason_codes text[])
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  WITH fnd AS (SELECT * FROM public.legacy_clinical_findings(p_patient_ids))
  SELECT s.category, s.source_table, s.source_column, s.source_id, s.patient_id,
         s.source_hospital_id, s.source_status, s.current_per_source, s.original,
         s.source_created_at, s.source_updated_at, s.source_deleted_at,
         CASE WHEN bool_or(f.effect = 'reject') THEN 'rejected'
              WHEN bool_or(f.effect = 'hold')   THEN 'held'
              ELSE 'eligible' END,
         COALESCE(array_agg(DISTINCT f.code ORDER BY f.code) FILTER (WHERE f.code IS NOT NULL), ARRAY[]::text[])
    FROM public.legacy_clinical_source_rows(p_patient_ids) AS s
    LEFT JOIN fnd AS f ON f.source_table = s.source_table AND f.source_id = s.source_id
   GROUP BY s.category, s.source_table, s.source_column, s.source_id, s.patient_id, s.source_hospital_id,
            s.source_status, s.current_per_source, s.original, s.source_created_at, s.source_updated_at,
            s.source_deleted_at
$fn$;
REVOKE ALL ON FUNCTION public.legacy_clinical_validated_rows(uuid[]) FROM PUBLIC;

COMMIT;
