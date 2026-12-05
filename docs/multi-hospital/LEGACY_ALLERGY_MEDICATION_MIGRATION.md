# Legacy allergies and medications — preservation and migration (D-12)

Status: implemented (expand-only), import **not run** anywhere. Owner approval
is required before running the import against production.

## 1. What "legacy" means here

Rows written before multi-hospital attribution carry `hospital_id IS NULL`
(§2.12). They are invisible to every hospital under RLS and DR-05. The one
reader is the prescription safety screen, which — for a patient the
prescriber already reaches — also screens against the patient's legacy
allergies and live legacy prescriptions, audited as
`legacy_clinical_record.read` (H2, owner decision #17). That behaviour is
unchanged.

## 2. Inventory of every representation (verified against the code, 2026-11-28)

| # | Representation | Shape | Legacy? | Treatment |
|---|---|---|---|---|
| 1 | `patient_allergies` | allergen, severity, reaction, notes, recorded_at/by; **no status** (existence = on file; soft delete) | rows with `hospital_id IS NULL` | imported to the ledger, category `allergy` |
| 2 | `patient_medications` | name, dosage, frequency, start/end date, status (`active`/`completed`/`discontinued`), optional prescription | rows with `hospital_id IS NULL` | imported, category `medication` |
| 3 | `record_allergies` | encounter snapshot ("what was known then") | children of a `medical_records` row with `hospital_id IS NULL` | imported, category `encounter_allergy`, never current |
| 4 | `record_medications` | encounter snapshot with status | as 3 | imported, category `encounter_medication`, never current |
| 5 | `prescriptions` (legacy) | the prescribing record; materialises #2 | `hospital_id IS NULL` | **not imported** (already canonical, already screened); counted in the dry run |
| 6 | `patients.medical_notes` | free text, may mention allergies/medications | global column | **not imported, not parsed** (would be inventing structure); counted in the dry run |
| 7 | `patient_medical_history` | kinds `diagnosis/surgery/procedure/hospitalization/vaccination` — no allergy or medication kind | — | out of scope |
| 8 | `patient_chronic_conditions` | conditions, not allergies/medications | — | out of scope |
| 9 | Seeds (`prisma/seed/demo.ts`) | demo allergies created **without** a hospital (seed lines ~276–283) | `hospital_id` NULL | **legacy** — the seeded demo database yields 3 legacy allergy rows (dry run 2026-11-30; see `audit-reports/2026-11-29-database-completion/D12_LEGACY_IMPORT_PLAN.md`) |
| 10 | Old `Database` branch design (`database/medora.dbml`) | historical, not in this repository (CLAUDE.md) | — | nothing to migrate; its columns were integrated by `20261030130000_db_branch_additive_columns` (no allergy/medication column) |

There is no text/array allergy column on `patients` in this schema.

## 3. Design

Migration `20261205145000_legacy_clinical_provenance` (expand-only: creates,
never alters or drops a source):

- `legacy_clinical_entries` — append-only provenance ledger (UPDATE, DELETE
  and TRUNCATE refused by trigger). One row per legacy source row:
  `category`, `source_table`, `source_column` (`*` = whole row), `source_id`,
  `patient_id`, `source_hospital_id` (verbatim; NULL today — **no hospital is
  guessed**, it is not a tenant key), `source_status` (verbatim),
  `current_per_source`, `verification_status` (`unverified_legacy`),
  `original` (jsonb of the clinical fields, timestamps rendered in UTC so the
  checksum does not depend on the session TimeZone), `original_checksum`
  (= `md5(original::text)`, enforced by CHECK), the source's own
  `created_at`/`updated_at`/`deleted_at`, `imported_at`, `import_batch`.
- RLS enabled with **no policy**: the runtime role reads and writes nothing.
  No foreign keys: provenance must outlive a source row.
- `public.legacy_clinical_source_rows(patient_ids uuid[] DEFAULT NULL)` — the
  single definition of "legacy source rows", used by the dry run, the import
  and the verification. EXECUTE revoked from PUBLIC.

Classification ("never current unless the source says so"):

| Category | `current_per_source` |
|---|---|
| allergy | true iff not soft-deleted (the source has no status; on file = asserted) |
| medication | true iff not soft-deleted AND status `active` AND (`end_date` NULL or ≥ today UTC) |
| encounter_allergy / encounter_medication | always false |

Every entry is `verification_status = 'unverified_legacy'`. Nothing reads the
ledger in the application yet, so no legacy entry becomes a current
medication or active allergy anywhere because of this change.

The source rows are untouched: no `UPDATE` (which would also have bumped
`updated_at` through the `*_set_updated_at` triggers), no move, no attribution.

## 4. Operator procedure

All three scripts are in `backend/prisma/backfill/legacy-clinical/`; run as
the owner/maintenance role, with `PGTZ=UTC`:

```bash
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -f dry-run.sql     # read-only: counts + duplicates/conflicts
psql "$OWNER_URL" -v ON_ERROR_STOP=1 \
     -c "SET medora.legacy_import_batch = 'legacy-YYYY-MM-DD'" -f import.sql   # idempotent insert
psql "$OWNER_URL" -v ON_ERROR_STOP=1 -f verify.sql      # read-only: counts + checksums
```

Optional narrowing: `SET medora.legacy_patient_ids = '{uuid,…}'`.

- **Dry run** — per category: source rows, current per source, not current,
  soft-deleted, patients, already imported, to import. Findings: legacy
  allergy also on a hospital list (and with a different severity), legacy
  case/space duplicates, legacy active medication also active at a hospital
  (and with a different dosage/frequency), legacy `active` medication past its
  end date, allergies documented only in a legacy encounter, patients with
  free-text `medical_notes`, live legacy prescriptions.
- **Verify** — per category: `source_rows`, `imported_rows`, `missing`,
  `drifted` (source edited after import; the ledger keeps the original),
  `left_scope` (ledger rows whose source is no longer legacy, e.g. attributed
  later by the evidence backfill), `source_checksum` vs `imported_checksum`
  (order-independent md5 over `source_id:md5(original)`), and `ok`.

Rollback: the import only inserts; a botched batch is removed by a superuser
with `SET LOCAL session_replication_role = replica; DELETE … WHERE import_batch = '…'`
(recorded in the server log only if statement logging is enabled — under the default
`log_statement = none` it is not, so record the batch removal in the change ticket).
Deleted ledger rows remain in WAL and existing backups until those expire. No source
data is affected either way. Note: `current_per_source` is evaluated at import time,
so it goes stale once an imported medication's end date passes.

## 5. Evidence (synthetic legacy data, disposable cluster)

`test/db-clinical-legacy-migration.e2e-spec.ts` inserts 3 legacy allergies
(one soft-deleted), 3 legacy medications (active, active-but-ended,
completed), one legacy encounter with one allergy and one medication
snapshot, plus a conflicting hospital allergy and a duplicate hospital
medication, then runs the scripts from disk:

- dry run: allergy 3 (2 current, 1 deleted), medication 3 (1 current),
  encounter_allergy 1, encounter_medication 1; 1 allergy conflict, 1
  medication duplicate with a different dosage, 1 ended-but-active, 1
  encounter-only allergy; nothing written;
- import: 8 ledger rows, all `unverified_legacy`, `source_hospital_id` NULL,
  hospital rows not imported; a second run adds 0; the source fingerprint
  (all columns incl. `updated_at`) is unchanged;
- verify: every category `source_rows = imported_rows`, checksums equal,
  `ok = true`; after editing one source row: `drifted = 1`, `ok = false`,
  the ledger still holds the original reaction;
- the runtime role sees 0 ledger rows in system and hospital scope, cannot
  insert (42501) and cannot call the source function (42501).

## 6. Owner decisions needed

1. Whether to run the import in production, and when (it is safe to run at
   any time; it only inserts).
2. What `verified` means and who may verify an entry (a clinician
   reconciling it into a hospital list?) — the only allowed state today is
   `unverified_legacy`.
3. Allergies documented only in legacy encounters (`record_allergies`) —
   promote to the patient list for review, or leave as history?
4. Legacy allergy vs hospital allergy with different severity, and legacy vs
   hospital active medication with different dosage — which wins, or show
   both? (Nothing is merged today.)
5. Legacy `active` medications past their `end_date` — imported as not
   current; confirm.
6. `patients.medical_notes` free text — leave as is, or have a clinician
   transcribe allergy/medication mentions?
7. Whether the ledger should keep the full `original` values (a second copy
   of clinical data, see the retention proposal) or only the checksum.
