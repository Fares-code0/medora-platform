-- D-12 legacy allergies / medications — IMPORT into the provenance ledger.
--
-- Expand-only and idempotent: it INSERTs one `legacy_clinical_entries` row per
-- ELIGIBLE legacy source row not yet imported (ON CONFLICT DO NOTHING) and changes
-- nothing else. Rows the validation rules reject or hold (see
-- public.legacy_clinical_findings and docs/multi-hospital/LEGACY_IMPORT_VALIDATION.md)
-- are NOT imported; they stay untouched in their source tables. Nothing is ever
-- written into patient_allergies / patient_medications or marked verified — no source row is updated, moved, attributed to a hospital or
-- deleted. Run dry-run.sql first and verify.sql after.
--
--   PGTZ=UTC psql "$OWNER_URL" -v ON_ERROR_STOP=1 \
--     -c "SET medora.legacy_import_batch = 'legacy-2026-12-01'" \
--     -f prisma/backfill/legacy-clinical/import.sql
--
-- Must run as the owner/maintenance role: the ledger has RLS with no policy
-- and the source function's EXECUTE is revoked from PUBLIC. Not in production
-- without the owner's approval (docs/multi-hospital/LEGACY_ALLERGY_MEDICATION_MIGRATION.md).
-- Optional patient filter: SET medora.legacy_patient_ids = '{uuid,...}'.
BEGIN;

WITH params AS (
  SELECT NULLIF(current_setting('medora.legacy_patient_ids', true), '')::uuid[] AS ids,
         COALESCE(NULLIF(current_setting('medora.legacy_import_batch', true), ''),
                  'legacy-import-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD"T"HH24MISS"Z"')) AS batch
)
INSERT INTO public.legacy_clinical_entries (
  category, source_table, source_column, source_id, patient_id, source_hospital_id,
  source_status, current_per_source, original, original_checksum,
  source_created_at, source_updated_at, source_deleted_at, import_batch)
SELECT s.category, s.source_table, s.source_column, s.source_id, s.patient_id, s.source_hospital_id,
       s.source_status, s.current_per_source, s.original, md5(s.original::text),
       s.source_created_at, s.source_updated_at, s.source_deleted_at, params.batch
  FROM params, public.legacy_clinical_validated_rows(params.ids) AS s
 WHERE s.disposition = 'eligible'
ON CONFLICT (source_table, source_column, source_id) DO NOTHING;

COMMIT;
