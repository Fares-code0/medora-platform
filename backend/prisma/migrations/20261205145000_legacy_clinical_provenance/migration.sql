-- D-12 (owner-approved) — preserve legacy allergies and medications, with
-- provenance, without touching the legacy rows themselves. EXPAND-ONLY:
-- nothing is dropped, renamed, updated or deleted here, and no row is imported
-- by this migration. The import is a reviewed operator step
-- (prisma/backfill/legacy-clinical/*.sql; see
-- docs/multi-hospital/LEGACY_ALLERGY_MEDICATION_MIGRATION.md).
--
-- "Legacy" = written before hospital attribution (`hospital_id IS NULL`, §2.12):
--   allergy              patient_allergies     WHERE hospital_id IS NULL
--   medication           patient_medications   WHERE hospital_id IS NULL
--   encounter_allergy    record_allergies      of a medical_records row WHERE hospital_id IS NULL
--   encounter_medication record_medications    of a medical_records row WHERE hospital_id IS NULL
--
-- `legacy_clinical_entries` is an append-only provenance ledger: one row per
-- source row, holding the original values (`original`, timestamps rendered in
-- UTC so the checksum does not depend on the session TimeZone), an md5
-- checksum, the source table/column/id, the source status verbatim, the
-- source's own timestamps, and when/which batch imported it.
--
-- Classification — never treat a legacy entry as current unless the source
-- explicitly says so:
--   * every entry is verification_status = 'unverified_legacy';
--   * current_per_source is TRUE only for a not-deleted allergy row (an allergy
--     row has no status: existence = on file) and for a not-deleted medication
--     whose status is 'active' and whose end_date has not passed (UTC);
--     encounter snapshots are never current (they say what was known then).
--
-- Ownership: `source_hospital_id` is copied verbatim (NULL for every legacy
-- row today) and is NOT a tenant key — no hospital is guessed. The ledger has
-- RLS enabled with NO policy, so the runtime role reads and writes nothing;
-- only the owner/maintenance connection (operator tooling) uses it. It has no
-- foreign keys on purpose: provenance must outlive a source row.
BEGIN;

CREATE TABLE IF NOT EXISTS public.legacy_clinical_entries (
  id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
  category            varchar(30) NOT NULL,
  source_table        varchar(63) NOT NULL,
  source_column       varchar(63) NOT NULL DEFAULT '*',
  source_id           uuid        NOT NULL,
  patient_id          uuid        NOT NULL,
  source_hospital_id  uuid,
  source_status       varchar(40),
  current_per_source  boolean     NOT NULL,
  verification_status varchar(30) NOT NULL DEFAULT 'unverified_legacy',
  original            jsonb       NOT NULL,
  original_checksum   varchar(32) NOT NULL,
  source_created_at   timestamptz(3),
  source_updated_at   timestamptz(3),
  source_deleted_at   timestamptz(3),
  imported_at         timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  import_batch        varchar(60) NOT NULL,
  CONSTRAINT legacy_clinical_entries_pkey PRIMARY KEY (id),
  CONSTRAINT legacy_clinical_entries_category_check
    CHECK (category IN ('allergy', 'medication', 'encounter_allergy', 'encounter_medication')),
  CONSTRAINT legacy_clinical_entries_verification_check
    CHECK (verification_status IN ('unverified_legacy')),
  CONSTRAINT legacy_clinical_entries_checksum_check
    CHECK (original_checksum = md5(original::text))
);

CREATE UNIQUE INDEX IF NOT EXISTS legacy_clinical_entries_source_key
  ON public.legacy_clinical_entries (source_table, source_column, source_id);
CREATE INDEX IF NOT EXISTS legacy_clinical_entries_patient_idx
  ON public.legacy_clinical_entries (patient_id, category);

ALTER TABLE public.legacy_clinical_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.legacy_clinical_entries FROM PUBLIC;

-- Append-only: provenance that can be edited is not provenance. (An operator
-- correcting a botched batch does it as a superuser with
-- session_replication_role = replica, which is visible in the server log.)
CREATE OR REPLACE FUNCTION public.legacy_clinical_entries_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION 'legacy_clinical_entries is append-only (% refused)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$fn$;
REVOKE ALL ON FUNCTION public.legacy_clinical_entries_append_only() FROM PUBLIC;

DROP TRIGGER IF EXISTS legacy_clinical_entries_append_only_trg ON public.legacy_clinical_entries;
CREATE TRIGGER legacy_clinical_entries_append_only_trg
  BEFORE UPDATE OR DELETE ON public.legacy_clinical_entries
  FOR EACH ROW EXECUTE FUNCTION public.legacy_clinical_entries_append_only();
DROP TRIGGER IF EXISTS legacy_clinical_entries_no_truncate_trg ON public.legacy_clinical_entries;
CREATE TRIGGER legacy_clinical_entries_no_truncate_trg
  BEFORE TRUNCATE ON public.legacy_clinical_entries
  FOR EACH STATEMENT EXECUTE FUNCTION public.legacy_clinical_entries_append_only();

-- The single definition of "the legacy source rows", shared by the dry run,
-- the import and the verification (so the three cannot disagree).
-- `p_patient_ids` NULL = every patient. SECURITY INVOKER: it sees only what the
-- caller may see; EXECUTE is revoked from PUBLIC (operator tooling only).
CREATE OR REPLACE FUNCTION public.legacy_clinical_source_rows(p_patient_ids uuid[] DEFAULT NULL)
RETURNS TABLE (
  category text, source_table text, source_column text, source_id uuid, patient_id uuid,
  source_hospital_id uuid, source_status text, current_per_source boolean, original jsonb,
  source_created_at timestamptz, source_updated_at timestamptz, source_deleted_at timestamptz)
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT 'allergy', 'patient_allergies', '*', a.id, a.patient_id, a.hospital_id,
         CASE WHEN a.deleted_at IS NULL THEN 'on_file' ELSE 'deleted' END,
         a.deleted_at IS NULL,
         jsonb_build_object(
           'allergen', a.allergen, 'severity', a.severity::text, 'reaction', a.reaction,
           'notes', a.notes, 'recorded_at', a.recorded_at AT TIME ZONE 'UTC',
           'recorded_by', a.recorded_by, 'hospital_medical_record_id', a.hospital_medical_record_id),
         a.created_at, a.updated_at, a.deleted_at
    FROM public.patient_allergies a
   WHERE a.hospital_id IS NULL AND (p_patient_ids IS NULL OR a.patient_id = ANY (p_patient_ids))
  UNION ALL
  SELECT 'medication', 'patient_medications', '*', m.id, m.patient_id, m.hospital_id,
         m.status::text,
         m.deleted_at IS NULL AND m.status::text = 'active'
           AND (m.end_date IS NULL OR m.end_date >= (now() AT TIME ZONE 'UTC')::date),
         jsonb_build_object(
           'name', m.name, 'dosage', m.dosage, 'frequency', m.frequency,
           'start_date', m.start_date, 'end_date', m.end_date, 'status', m.status::text,
           'prescribed_by', m.prescribed_by, 'prescription_id', m.prescription_id,
           'hospital_medical_record_id', m.hospital_medical_record_id),
         m.created_at, m.updated_at, m.deleted_at
    FROM public.patient_medications m
   WHERE m.hospital_id IS NULL AND (p_patient_ids IS NULL OR m.patient_id = ANY (p_patient_ids))
  UNION ALL
  SELECT 'encounter_allergy', 'record_allergies', '*', ra.id, r.patient_id, r.hospital_id,
         CASE WHEN ra.deleted_at IS NULL THEN 'documented_at_encounter' ELSE 'deleted' END,
         false,
         jsonb_build_object(
           'allergen', ra.allergen, 'severity', ra.severity::text, 'reaction', ra.reaction,
           'record_id', ra.record_id, 'visit_date', r.visit_date AT TIME ZONE 'UTC'),
         ra.created_at, ra.updated_at, ra.deleted_at
    FROM public.record_allergies ra
    JOIN public.medical_records r ON r.id = ra.record_id
   WHERE r.hospital_id IS NULL AND (p_patient_ids IS NULL OR r.patient_id = ANY (p_patient_ids))
  UNION ALL
  SELECT 'encounter_medication', 'record_medications', '*', rm.id, r.patient_id, r.hospital_id,
         rm.status::text,
         false,
         jsonb_build_object(
           'name', rm.name, 'dosage', rm.dosage, 'frequency', rm.frequency,
           'instructions', rm.instructions, 'status', rm.status::text,
           'prescription_id', rm.prescription_id, 'record_id', rm.record_id,
           'visit_date', r.visit_date AT TIME ZONE 'UTC'),
         rm.created_at, rm.updated_at, rm.deleted_at
    FROM public.record_medications rm
    JOIN public.medical_records r ON r.id = rm.record_id
   WHERE r.hospital_id IS NULL AND (p_patient_ids IS NULL OR r.patient_id = ANY (p_patient_ids))
$fn$;
REVOKE ALL ON FUNCTION public.legacy_clinical_source_rows(uuid[]) FROM PUBLIC;

COMMIT;
