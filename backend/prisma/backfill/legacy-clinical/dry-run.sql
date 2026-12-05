-- D-12 legacy allergies / medications — DRY RUN (read-only; changes nothing).
--
--   PGTZ=UTC psql "$OWNER_URL" -v ON_ERROR_STOP=1 -f prisma/backfill/legacy-clinical/dry-run.sql
--
-- Optional: limit to some patients with
--   SET medora.legacy_patient_ids = '{uuid,uuid}';   (unset / '' = every patient)
-- "Legacy" is defined once, by public.legacy_clinical_source_rows()
-- (migration 20261205145000). See docs/multi-hospital/LEGACY_ALLERGY_MEDICATION_MIGRATION.md.
BEGIN READ ONLY;

-- 1. What would be imported, per category.
WITH params AS (SELECT NULLIF(current_setting('medora.legacy_patient_ids', true), '')::uuid[] AS ids),
src AS (SELECT s.* FROM params, public.legacy_clinical_validated_rows(params.ids) AS s)
SELECT s.category,
       count(*)                                                  AS source_rows,
       count(*) FILTER (WHERE s.current_per_source)              AS current_per_source,
       count(*) FILTER (WHERE NOT s.current_per_source)          AS not_current,
       count(*) FILTER (WHERE s.source_deleted_at IS NOT NULL)   AS soft_deleted,
       count(DISTINCT s.patient_id)                              AS patients,
       count(*) FILTER (WHERE s.disposition = 'held')            AS held,
       count(*) FILTER (WHERE s.disposition = 'rejected')        AS rejected,
       count(e.id)                                               AS already_imported,
       count(*) FILTER (WHERE s.disposition = 'eligible' AND e.id IS NULL) AS to_import
  FROM src AS s
  LEFT JOIN public.legacy_clinical_entries AS e
    ON e.source_table = s.source_table AND e.source_column = s.source_column AND e.source_id = s.source_id
 GROUP BY s.category
 ORDER BY s.category;

-- 2. Duplicates, conflicts and representations that are NOT migrated
--    (reported for an owner decision; nothing is merged or promoted).
WITH params AS (SELECT NULLIF(current_setting('medora.legacy_patient_ids', true), '')::uuid[] AS ids)
SELECT 'allergy: legacy row also on a hospital list (same patient, allergen case/space-insensitive)' AS finding,
       count(*) AS rows, count(*) FILTER (WHERE l.severity <> h.severity) AS conflicting
  FROM params, public.patient_allergies AS l
  JOIN public.patient_allergies AS h
    ON h.patient_id = l.patient_id AND h.hospital_id IS NOT NULL AND h.deleted_at IS NULL
   AND lower(btrim(h.allergen)) = lower(btrim(l.allergen))
 WHERE l.hospital_id IS NULL AND l.deleted_at IS NULL AND (params.ids IS NULL OR l.patient_id = ANY (params.ids))
UNION ALL
SELECT 'allergy: legacy duplicates differing only by case/space',
       count(*), count(*) FILTER (WHERE a.severity <> b.severity)
  FROM params, public.patient_allergies AS a
  JOIN public.patient_allergies AS b
    ON b.patient_id = a.patient_id AND b.id > a.id AND b.hospital_id IS NULL AND b.deleted_at IS NULL
   AND lower(btrim(b.allergen)) = lower(btrim(a.allergen))
 WHERE a.hospital_id IS NULL AND a.deleted_at IS NULL AND (params.ids IS NULL OR a.patient_id = ANY (params.ids))
UNION ALL
SELECT 'medication: legacy active also active on a hospital list (same name)',
       count(*), count(*) FILTER (WHERE l.dosage <> h.dosage OR l.frequency <> h.frequency)
  FROM params, public.patient_medications AS l
  JOIN public.patient_medications AS h
    ON h.patient_id = l.patient_id AND h.hospital_id IS NOT NULL AND h.deleted_at IS NULL
   AND h.status = 'active' AND lower(btrim(h.name)) = lower(btrim(l.name))
 WHERE l.hospital_id IS NULL AND l.deleted_at IS NULL AND l.status = 'active'
   AND (params.ids IS NULL OR l.patient_id = ANY (params.ids))
UNION ALL
SELECT 'medication: legacy status active but end_date passed (imported as NOT current)',
       count(*), NULL
  FROM params, public.patient_medications AS m
 WHERE m.hospital_id IS NULL AND m.deleted_at IS NULL AND m.status = 'active'
   AND m.end_date < (now() AT TIME ZONE 'UTC')::date
   AND (params.ids IS NULL OR m.patient_id = ANY (params.ids))
UNION ALL
SELECT 'allergy: documented in a legacy encounter only (on no patient list)',
       count(*), NULL
  FROM params, public.record_allergies AS ra
  JOIN public.medical_records AS r ON r.id = ra.record_id AND r.hospital_id IS NULL
 WHERE ra.deleted_at IS NULL AND (params.ids IS NULL OR r.patient_id = ANY (params.ids))
   AND NOT EXISTS (SELECT 1 FROM public.patient_allergies AS a
                    WHERE a.patient_id = r.patient_id AND a.deleted_at IS NULL
                      AND lower(btrim(a.allergen)) = lower(btrim(ra.allergen)))
UNION ALL
SELECT 'not migrated: patients.medical_notes free text present (may mention allergies/medications)',
       count(*), NULL
  FROM params, public.patients AS p
 WHERE p.medical_notes IS NOT NULL AND btrim(p.medical_notes) <> ''
   AND (params.ids IS NULL OR p.id = ANY (params.ids))
UNION ALL
SELECT 'not migrated: legacy live prescriptions (already screened by the safety check, H2 #17)',
       count(*), NULL
  FROM params, public.prescriptions AS x
 WHERE x.hospital_id IS NULL AND x.deleted_at IS NULL
   AND x.status::text IN ('pending-approval', 'active', 'dispensed')
   AND (params.ids IS NULL OR x.patient_id = ANY (params.ids));

ROLLBACK;
