# Legacy allergy / medication import - validation and dry run (owner decision 5)

Status: **the import is PROHIBITED until the owner has reviewed a dry-run report of the real data.** Nothing in
this change imports anything. Real production sources and record counts are **UNKNOWN**: no production read
access was used or attempted. All numbers below are from disposable databases with seed/demo or synthetic data.

## 1. Source datasets and provenance (verified against schema, seeds, backfill)

| Representation | Legacy predicate | Provenance | Imported? |
|---|---|---|---|
| `patient_allergies` | `hospital_id IS NULL` | `source_table/source_id`, the row's own timestamps | yes, if eligible (`allergy`) |
| `patient_medications` | `hospital_id IS NULL` | as above | yes, if eligible (`medication`) |
| `record_allergies` | parent `medical_records.hospital_id IS NULL` | as above | yes, if eligible (`encounter_allergy`, never current) |
| `record_medications` | as above | as above | yes, if eligible (`encounter_medication`, never current) |
| `prescriptions` (legacy, live) | `hospital_id IS NULL` | - | no; counted in the report |
| `patients.medical_notes` | free text | - | no, never parsed; counted in the report |
| `patient_medical_history`, `patient_chronic_conditions`, old `Database` DBML | - | - | out of scope |
| Seeds | `prisma/seed/demo.ts` demo allergies (no hospital) | - | legacy by definition (see 2) |

Production counts: **unknown**. They can only come from a read-only dry run by an authorised operator (section 8).

## 2. The 3 known legacy seed records (`prisma/seed/demo.ts`, `demoAllergies: 3`)

Created without a hospital, so legacy; all `patient_allergies`, none soft-deleted, each for a different live,
non-merged patient; all three are `eligible` with no findings:

| Patient (demo) | Allergen | Severity | Reaction |
|---|---|---|---|
| Mona Adel (active) | Penicillin | severe | Anaphylaxis |
| Omar Farouk (critical) | Iodine contrast | severe | Anaphylactoid reaction |
| Layla Mansour (active) | Sulfa drugs | moderate | Urticaria |

(Demo data, not real patients. The other 2 demo patients have no allergy. The dry-run report itself never prints
these values; they are quoted here from a direct query of the disposable seeded database.)

## 3. Patient identity mapping - the checks the data allows

The schema has no patient-merge model (no `merged_into`), so "merged" cannot be detected; it is stated, not guessed.

| Check | Code | Effect |
|---|---|---|
| `patient_id` has no `patients` row (the FK normally prevents it) | `PATIENT_MISSING` | reject |
| patient is soft-deleted | `PATIENT_SOFT_DELETED` | hold |
| another live patient has the same name (case/space-insensitive) and date of birth | `PATIENT_POSSIBLE_DUPLICATE` | warn, report only |

## 4-6. Rules, transformations and rejected records

Single source of truth: SQL functions `legacy_clinical_findings` and `legacy_clinical_validated_rows` (migration
`20261206170000_legacy_import_validation`), mirrored by `RULES` in `backend/prisma/backfill/legacy-clinical/dry-run-report.ts`
(printed at the end of every report). Dispositions: **eligible** (imported), **held** (not imported; needs a human decision),
**rejected** (not imported; structurally unusable). Held and rejected rows stay untouched in their source tables.

| Code | Effect | Rule |
|---|---|---|
| PATIENT_MISSING | reject | orphan patient reference |
| NAME_MISSING | reject | allergen / medication name NULL or blank |
| DATE_RANGE_INVALID | reject | `end_date < start_date` (the CHECK `patient_medications_end_after_start` normally prevents it; defensive for restored data) |
| PATIENT_SOFT_DELETED | hold | patient soft-deleted |
| ENCOUNTER_RECORD_DELETED | hold | parent medical record soft-deleted |
| NAME_MULTI_ITEM | hold | free text that is not one item (`, ; / & + \|`, newline, and/or/with/plus, > 80 chars) - "Amoxicillin/clavulanate" is held too; conservative on purpose |
| REACTION_MISSING | hold | blank reaction |
| DOSAGE_MISSING / FREQUENCY_MISSING | hold | blank dosage / frequency |
| SOURCE_SOFT_DELETED | warn | imported with `current_per_source = false` |
| ACTIVE_BUT_ENDED | warn | status active, end date passed: imported as NOT current |
| DUPLICATE_LEGACY | warn | another legacy row, same patient + normalised name, same values |
| DUPLICATE_LEGACY_CONFLICT | warn | as above, severity / dosage / frequency / status differ |
| CONFLICT_ALLERGY_SEVERITY / _REACTION | warn | live hospital allergy, same allergen, differs |
| CONFLICT_MED_DOSE_OR_FREQUENCY / CONFLICT_MED_STATUS | warn | live hospital medication, same name, differs |
| OVERLAP_MED_PERIOD | warn | same medication (legacy or hospital) with an overlapping period |
| ENCOUNTER_ONLY_ALLERGY | warn | on a legacy encounter only; never current |
| PATIENT_POSSIBLE_DUPLICATE | warn | see 3 |

Not re-checked because the schema forbids them (asserted by a test): NULL status, NULL severity, NULL or unparseable
dates (typed `date`/enum, NOT NULL). Matching is by `lower(btrim())` with whitespace collapsed; synonyms, brand/generic
names and misspellings are **not** detected. Values are copied verbatim; nothing is normalised, merged, coded or promoted.
Warnings never change what is imported; they are for the owner's review.

## 7. Import mechanism (idempotent; not to be run)

`prisma/backfill/legacy-clinical/import.sql` inserts only `eligible` rows into the append-only ledger
`legacy_clinical_entries` with `ON CONFLICT (source_table, source_column, source_id) DO NOTHING` (re-run adds 0). It writes
nothing else: not `patient_allergies` / `patient_medications`, no source row, never a hospital, always
`verification_status = 'unverified_legacy'`, `current_per_source` only as the source states. `verify.sql` now reports held and
rejected rows as `excluded_by_rule`, not as missing. Verified by `test/db-legacy-import-dry-run.e2e-spec.ts`.

## 8. Dry run - one command, zero writes

```bash
cd backend
MEDORA_LEGACY_DRY_RUN=read-only DATABASE_URL="$OWNER_READONLY_URL" \
  npm run legacy:dry-run -- --label "<data set>" --format markdown --out legacy-dry-run.md
# production additionally requires: NODE_ENV=production MEDORA_LEGACY_DRY_RUN_AUTHORIZED=<owner authorisation reference>
# production and staging require verified TLS: APP_ENV=<target> DATABASE_SSL_MODE=verify-full DATABASE_SSL_CA_FILE=<CA bundle>
```

It runs in a single `BEGIN READ ONLY ... ROLLBACK` (server-enforced), reports whether a transaction id was ever assigned (must
be `false`), and prints counts, reason codes and row UUIDs only. Options: `--format json`, `--patient-ids a,b`, `--max-ids n`.
Prerequisites: migrations `20261205145000` and `20261206170000` deployed (or a restored copy that has them); run as the
owner/maintenance role. The SQL-only equivalent is `dry-run.sql` (counts and findings).
Report sections: eligible, rejected (+ held), duplicates, missing patient mappings, validation failures, potential conflicts,
other findings / not-migrated sources.

## 9. Blocked - owner input needed

1. Authorise a production (or restored-copy) dry run, and say who runs it and where the report is stored.
2. After reviewing it, explicitly authorise the import (and its batch name).
3. Decisions already listed in `LEGACY_ALLERGY_MEDICATION_MIGRATION.md` section 6 (verification, conflict winner,
   encounter-only allergies, ended-active medications, `medical_notes`, full values vs checksum).
4. Whether held rows (multi-item text, missing dose/frequency/reaction, soft-deleted patient) should be resolved by a
   clinician before import, and whether `NAME_MULTI_ITEM` should be relaxed for combination drug names.

## 10. Decision record (ADR-060 reserved; no ADR file exists, this document is the record) - follow-up 2026-12-06

### Decision

The legacy allergy/medication import is **validation plus a read-only dry run only**. The import script exists but is **not authorised
to run**; nothing here writes clinical data, guesses a clinical value, or assigns a hospital.

### Rationale

Real production data and counts are unknown, clinical free text is ambiguous, and the multi-hospital rule is that legacy rows are never
attributed to a hospital without verified evidence. A server-enforced read-only report lets the owner decide with facts.

### Scope

`backend/prisma/backfill/legacy-clinical/` (`dry-run-report.ts`, `dry-run.sql`, `import.sql`, `verify.sql`), migration
`20261206170000_legacy_import_validation`, `test/db-legacy-import-dry-run.e2e-spec.ts`, `src/shared/database/legacy-dry-run-cli.spec.ts`.

### Review of the merged implementation against the requirements

| Requirement | Where | Result |
|---|---|---|
| Input validation | `parseArgs`: format, UUID patient ids; **added**: trim and de-duplicate ids, `--max-ids` must be an integer 1-10000 (a non-number or negative value was previously coerced silently) | complete |
| Duplicate detection | `DUPLICATE_LEGACY`, `DUPLICATE_LEGACY_CONFLICT`, `PATIENT_POSSIBLE_DUPLICATE` | complete; synonyms and misspellings are not detected (stated) |
| Hospital ownership | the dry run and import never read or write an owner: ledger rows carry `source_hospital_id` as the source states it (NULL for legacy), never inferred; ambiguous ownership belongs to `ownership-dry-run.ts`, which proposes and never assigns | complete; a unit test asserts no rule assigns a hospital |
| Referential integrity | `PATIENT_MISSING` (reject), `PATIENT_SOFT_DELETED`, `ENCOUNTER_RECORD_DELETED` (hold) | complete |
| Invalid / missing field reporting | `NAME_MISSING`, `DATE_RANGE_INVALID`, `REACTION_MISSING`, `DOSAGE_MISSING`, `FREQUENCY_MISSING`, `NAME_MULTI_ITEM` | complete |
| Idempotency | `ON CONFLICT (source_table, source_column, source_id) DO NOTHING`; report shows `already imported` / `to import` | complete |
| Clear dry-run report | counts, reason codes, row UUIDs only, rules table, safety block (read-only, transaction id never assigned, rolled back) | complete |

Known gaps, deliberately not "fixed" because they need an owner decision: a requested `--patient-ids` entry that matches no legacy row is simply
absent from the report (it is not listed as "not found"); no check can detect merged patients (no merge model).

### Implementation status

Merged (PR #192) plus the CLI input hardening and unit spec above (`legacy-dry-run-cli.spec.ts`). No write path was added.

### Security implications

Reports hold no clinical values (ids and codes only); the tool refuses to start without `MEDORA_LEGACY_DRY_RUN=read-only` and, in production,
without an authorisation reference; PostgreSQL itself refuses writes in the transaction. The output file contains row UUIDs and must be stored
as confidential.

### Outstanding owner decisions

Section 9 above (authorise a dry run; authorise the import and its batch name; section 6 of `LEGACY_ALLERGY_MEDICATION_MIGRATION.md`;
held-row handling; `NAME_MULTI_ITEM` relaxation).

### Production rollout pending

No production dry run has been run or authorised; the import is prohibited until the owner has reviewed a real-data report.

