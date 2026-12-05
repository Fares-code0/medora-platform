# D-12 — Legacy allergy and medication import plan (owner review)

Date: 2026-11-30. Branch: `claude/db-security-perf-completion` (uncommitted work).
Status: **DEFERRED DECISION. The import has NOT been run against any real database.** It was run only
against a disposable database (`medora_d12`) created for this review on a throw-away PostgreSQL 18
cluster (127.0.0.1:55432) and then removed. No production, staging or port-5432 database was touched
or connected to.

Sources this plan is based on:

- `docs/multi-hospital/LEGACY_ALLERGY_MEDICATION_MIGRATION.md` (design and procedure, WS-D)
- `backend/prisma/migrations/20261205145000_legacy_clinical_provenance/migration.sql` (ledger and source function)
- `backend/prisma/backfill/legacy-clinical/{dry-run,import,verify}.sql` (operator scripts)
- `backend/test/db-clinical-legacy-migration.e2e-spec.ts` (synthetic-data test, 5 cases)
- WS-D implementation report (`impl-wsd.md`, D-12 section)
- New evidence from this review, in §6 and §7.

---

## 1. What the import does, in one paragraph

It copies every **legacy** allergy and medication row into a new append-only table,
`legacy_clinical_entries`. Each copy keeps the original values, a checksum and a pointer back to the
source row. **The source rows are not changed.** Nothing is updated, moved, merged, attributed to a
hospital or deleted. Every copied entry is marked `unverified_legacy`. **Nothing in the application reads
the ledger today** (WS-D report; the runtime role cannot read it, see §3.3). So running the import changes
nothing a clinician or patient sees. Its only effect is a provenance record that a future, still-undecided
reconciliation feature could use.

## 2. Source data: what counts as "legacy"

"Legacy" means a row written before multi-hospital attribution, so `hospital_id IS NULL`. There is one
definition of it, the SQL function `public.legacy_clinical_source_rows(uuid[])`
(migration `20261205145000`, lines 95–148). The dry run, the import and the verify script all call it, so
they cannot disagree about scope.

| Category | Source table | Legacy predicate | Columns captured in `original` (jsonb) | Status recorded (`source_status`) |
|---|---|---|---|---|
| `allergy` | `patient_allergies` | `hospital_id IS NULL` (mig. :110) | allergen, severity, reaction, notes, recorded_at (as UTC), recorded_by, hospital_medical_record_id (:104–107) | `on_file` or `deleted` (:102) |
| `medication` | `patient_medications` | `hospital_id IS NULL` (:123) | name, dosage, frequency, start_date, end_date, status, prescribed_by, prescription_id, hospital_medical_record_id (:116–120) | the source `status` verbatim (:113) |
| `encounter_allergy` | `record_allergies` | parent `medical_records.hospital_id IS NULL` (:133–134) | allergen, severity, reaction, record_id, visit_date (as UTC) (:128–130) | `documented_at_encounter` or `deleted` (:126) |
| `encounter_medication` | `record_medications` | parent `medical_records.hospital_id IS NULL` (:146–147) | name, dosage, frequency, instructions, status, prescription_id, record_id, visit_date (as UTC) (:139–143) | the source `status` verbatim (:137) |

**Soft-deleted source rows are included.** They are copied with `source_deleted_at` set and
`current_per_source = false`.

These are counted by the dry run but **not imported**:

- legacy live prescriptions (`prescriptions.hospital_id IS NULL`, status pending-approval/active/dispensed;
  dry-run.sql:78–83). They are already the canonical record and are already screened by the prescription
  safety check.
- `patients.medical_notes` free text (dry-run.sql:72–76). It is not parsed, because parsing would mean
  inventing structure.

`patient_medical_history`, `patient_chronic_conditions` and the old `Database`-branch DBML are out of scope
(migration doc §2, rows 7–10).

## 3. Destination: `public.legacy_clinical_entries`

Created by migration `20261205145000` (lines 35–65). It is expand-only: the migration creates the table and
imports no rows.

### 3.1 Columns

| Column | Meaning |
|---|---|
| `id` uuid PK | ledger id |
| `category` | one of the 4 categories (CHECK :54–55) |
| `source_table`, `source_column` (`*` = whole row), `source_id` | provenance key; **UNIQUE** (`legacy_clinical_entries_source_key`, :62–63) |
| `patient_id` | patient (no FK on purpose: provenance outlives the source, :32) |
| `source_hospital_id` | copied verbatim; NULL for every legacy row. **Not a tenant key; no hospital is guessed** (:28–29) |
| `source_status` | source status verbatim |
| `current_per_source` | see §4.2 |
| `verification_status` | only `unverified_legacy` is allowed (CHECK :56–57) |
| `original` jsonb, `original_checksum` | values plus `md5(original::text)`, enforced by CHECK (:58–59) |
| `source_created_at / _updated_at / _deleted_at` | the source row's own timestamps |
| `imported_at`, `import_batch` | when the row was imported and which batch did it |

### 3.2 Append-only

Two triggers refuse changes to the ledger. `BEFORE UPDATE OR DELETE` (:83–85) and `BEFORE TRUNCATE`
(:87–89) both raise `insufficient_privilege`. This was re-verified on the disposable database, see §7.4.

### 3.3 Access

RLS is enabled with **no policy**, and `REVOKE ALL … FROM PUBLIC` (:67–68). The source function has
EXECUTE revoked from PUBLIC (:149). So only the owner or maintenance role (or a superuser) can run the
scripts. The WS-D test shows the restricted runtime role sees 0 rows in both system and hospital scope,
gets 42501 on INSERT, and gets 42501 when it calls the function.

## 4. Mapping and transformation rules

### 4.1 Value transformation

- Values are copied verbatim. There is no normalisation, no allergen or drug coding, no unit conversion and
  no merge.
- Enums (`severity`, `status`) are rendered as text.
- `timestamptz` values inside `original` are rendered `AT TIME ZONE 'UTC'`. The checksum therefore does not
  depend on the session TimeZone (mig. :15–17, :106, :130, :143). The scripts also tell the operator to run
  with `PGTZ=UTC`.
- `original_checksum = md5(original::text)`, computed in import.sql:28 and enforced by CHECK.

### 4.2 Classification: "never current unless the source says so"

| Category | `current_per_source` is true when… |
|---|---|
| allergy | the row is not soft-deleted (an allergy row has no status; being on file is the assertion) (:103) |
| medication | not soft-deleted AND `status = 'active'` AND (`end_date` IS NULL OR `end_date >= today (UTC)`) (:114–115) |
| encounter_allergy / encounter_medication | never (they record what was known at that encounter) (:127, :138) |

Every entry is `unverified_legacy`.

**Caveat (new in this review).** `current_per_source` is evaluated **at import time** using `now()`. Take
an `active` medication whose `end_date` is in the future on import day. It is stored as current and stays
current in the ledger after that date passes, because the ledger is append-only. Any future reader must
re-evaluate against `original.end_date` rather than trust the stored flag.

### 4.3 Batch naming

`medora.legacy_import_batch` (for example `legacy-2026-12-01`) is recorded in `import_batch`. If it is not
set, the batch defaults to `legacy-import-<UTC timestamp>` (import.sql:20–21). A batch name is the unit of
rollback (§9).

### 4.4 Patient narrowing

Setting `medora.legacy_patient_ids = '{uuid,…}'` limits the dry run, the import and the verify script to
those patients. This allows a pilot import for a few patients.

## 5. Duplicate detection and conflict handling

### 5.1 Idempotency (no duplicate ledger rows)

The UNIQUE key `(source_table, source_column, source_id)` together with `ON CONFLICT … DO NOTHING`
(import.sql:31) means a re-run imports only rows not yet imported. This was re-verified: a second import
inserted 0 rows (§7.2).

### 5.2 Clinical duplicates and conflicts

The dry run's section 2 **reports** these. Nothing is merged, overwritten or promoted:

| Finding (dry-run.sql) | Rule |
|---|---|
| Legacy allergy also on a hospital list (same patient, allergen compared case- and space-insensitively), and how many have a different severity (:31–37) | reported only |
| Legacy allergies that differ only by case or spacing (:39–45) | reported only |
| Legacy `active` medication also active on a hospital list (same name), and how many have a different dosage or frequency (:47–54) | reported only |
| Legacy `active` medication whose `end_date` has passed (:56–61) | imported as not current |
| Allergy documented only in a legacy encounter and on no patient list (:63–70) | imported as `encounter_allergy`, never current |
| `medical_notes` free text present; live legacy prescriptions (:72–83) | not migrated, counted |

Matching is by exact text after `lower(btrim())`. Synonyms, brand versus generic names, and misspellings
are **not detected** ("Augmentin" versus "amoxicillin/clavulanate", for example). Deciding which value wins
in a conflict is an owner decision (§10).

## 6. Record counts and affected patients

### 6.1 Disposable seeded database: SEED/DEMO DATA, NOT REAL PATIENTS

`medora_d12` was built with the repository's `build-db.sh`: the baseline migrations, plus every migration in
`20261205110000 … 20261205194000` (26 dirs), plus `npm run db:seed` with `APP_ENV=test`. The dry run was then
run as the owner role with `PGTZ=UTC`. Output:

| category | source_rows | current_per_source | not_current | soft_deleted | patients | already_imported | to_import |
|---|---|---|---|---|---|---|---|
| allergy | 3 | 3 | 0 | 0 | 3 | 0 | 3 |
| medication / encounter_* | 0 (no rows returned) | | | | | | |

Every duplicate, conflict and not-migrated finding was **0**.

Table totals on that database: 5 patients, 3 `patient_allergies` (all 3 legacy), 0 `patient_medications`,
0 `medical_records`, 0 `record_allergies` / `record_medications`, 0 legacy prescriptions.

**So the seeded demo data has 3 legacy allergy rows, for 3 demo patients.**

Where they come from: the base demo seed creates its allergies **without a hospital**
(`backend/prisma/seed/demo.ts:276–283`: `patientId`, `allergen`, `severity`, `reaction` only). Those rows are
legacy by definition. This contradicts the migration document's inventory row 9 ("demo allergies at the
registering hospital — not legacy"). The multi-hospital seed (`prisma/seed/multihospital.ts:417–444`)
attributes its samples, but it was not run here. The document should be corrected; this review edits only
its own two files.

### 6.2 Synthetic test data

`test/db-clinical-legacy-migration.e2e-spec.ts` (per the WS-D report; not re-run in this review) uses:

- allergy: 3 (2 current, 1 deleted)
- medication: 3 (1 current)
- encounter_allergy: 1
- encounter_medication: 1
- findings: 1 allergy severity conflict, 1 medication duplicate with a different dosage, 1 active-but-ended,
  1 encounter-only allergy

### 6.3 Production: COUNTS UNKNOWN

**The number of legacy records and affected patients in production is unknown.** Neither this review nor
WS-D connected to any non-disposable database. The numbers must come from a **read-only dry run in
production, run by or with the explicit approval of the owner**.

Prerequisite: migration `20261205145000_legacy_clinical_provenance` must be deployed, because the dry run
calls the function it creates. If it is not deployed, run the dry run against a restored copy of a
production backup that has the migration applied.

Exact command, run from `backend/` as the owner or maintenance role:

```bash
cd backend
PGTZ=UTC PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=10min -c lock_timeout=5s' \
  psql "$OWNER_URL" -v ON_ERROR_STOP=1 -f prisma/backfill/legacy-clinical/dry-run.sql \
  | tee "legacy-dry-run-$(date -u +%Y%m%dT%H%M%SZ).txt"
```

- `dry-run.sql` already wraps itself in `BEGIN READ ONLY … ROLLBACK` (dry-run.sql:9, :85).
- The `PGOPTIONS` add belt-and-braces read-only mode and bounded waits. The `statement_timeout` value is a
  suggestion; size it to the table sizes.
- The output contains **counts only, no clinical values**.
- The results depend on the date (the medication `end_date` comparison), so record when the run happened.

## 7. Dry-run, import and verify evidence (disposable `medora_d12` only)

### 7.1 Dry run

See §6.1. The run was read-only and its last statement was `ROLLBACK`.

### 7.2 Import (disposable DB only)

```
SET medora.legacy_import_batch = 'disposable-d12-evidence'  → INSERT 0 3
re-run with batch 'disposable-d12-evidence-2'                → INSERT 0 0   (idempotent)
```

All 3 entries were `allergy`, `on_file`, `current_per_source = true`, `unverified_legacy`,
`source_hospital_id IS NULL`, batch `disposable-d12-evidence`, and `original_checksum = md5(original::text)`.

Source-unchanged check: `md5(string_agg(row::text ORDER BY id))` over `patient_allergies` (all columns,
including `updated_at`) was `4c13b9042002889920df7418c9c72a99` before **and** after the import.

### 7.3 Verify

| state | allergy source_rows | imported_rows | missing | drifted | left_scope | source_checksum | imported_checksum | ok |
|---|---|---|---|---|---|---|---|---|
| before import | 3 | 0 | 3 | 0 | 0 | `63895fbf…cd9` | `d41d8cd9…27e` (empty) | **f** |
| after import | 3 | 3 | 0 | 0 | 0 | `63895fbf…cd9` | `63895fbf…cd9` | **t** |

The other three categories were empty, with `ok = t`, in both states.

### 7.4 Append-only and rollback paths

On the disposable DB, as owner role `medora` (a SUPERUSER on that cluster):

- `DELETE` → `ERROR: legacy_clinical_entries is append-only (DELETE refused)`
- `TRUNCATE` → refused
- `UPDATE` → refused
- `BEGIN; SET LOCAL session_replication_role = replica; DELETE … WHERE import_batch = 'disposable-d12-evidence'; COMMIT;`
  → `DELETE 3`, and the ledger was back to 0 rows. Both triggers are ordinary `O` (origin) triggers, so
  replica mode skips them.

## 8. Validation and reconciliation

`verify.sql` (read-only, :13 and :49) reports per category:

- `source_rows` — legacy source rows now
- `imported_rows`
- `missing` — source rows not in the ledger
- `drifted` — the source was edited after import; the ledger keeps the original
- `left_scope` — ledger rows whose source is no longer legacy, for example attributed later
- an **order-independent checksum** on each side: `md5(string_agg(source_id || ':' || md5(original) ORDER BY source_id))`
  (:39–42)
- `ok` (:43)

`ok` is true only when nothing is missing and nothing has drifted.

Limits to know:

- `ok` **ignores `left_scope`**. Rows that left legacy scope are reported, not failed.
- A drifted row stays drifted forever, because the ledger cannot be updated. Re-importing does not refresh it
  (ON CONFLICT DO NOTHING). `ok` will then read `false` until the owner decides how drift is handled.
- The checksums prove the ledger matches the source **as it is now**. They do not prove the source was
  clinically correct.

Recommended reconciliation for a production run:

1. Dry run, and archive its output.
2. Import with a named batch.
3. Verify and archive its output.
4. Check that `to_import` from step 1 equals the INSERT count.
5. Check `ok = t` for all 4 categories.
6. Check the source fingerprint (a §7.2-style md5 over the 4 source tables) is identical before and after.

## 9. Rollback and recovery: what is and is not reversible

**Reversible, because the source is never touched.** The import only inserts into the ledger. No source row
is updated, and that is proven by the fingerprint in §7.2 and by the WS-D test. "Undoing" the import
therefore means getting rid of, or ignoring, ledger rows.

| Option | Who | How | Effect |
|---|---|---|---|
| **A. Ignore the ledger** | nobody | do nothing | Nothing reads it today, so it is inert. Zero risk, but the second copy of PHI stays. |
| **B. Remove one batch** | superuser, or a role granted `SET` on `session_replication_role` (PG 15+) | `BEGIN; SET LOCAL session_replication_role = replica; DELETE FROM public.legacy_clinical_entries WHERE import_batch = '<batch>'; COMMIT;` | Proven on the disposable DB (§7.4). Other batches are kept. |
| **C. Remove everything** | table owner | `ALTER TABLE public.legacy_clinical_entries DISABLE TRIGGER legacy_clinical_entries_no_truncate_trg; TRUNCATE public.legacy_clinical_entries; ALTER TABLE … ENABLE TRIGGER legacy_clinical_entries_no_truncate_trg;` (or option B without a WHERE clause) | Not executed in this review: **unverified**. |
| **D. Drop the table** | owner | `DROP TABLE` / `DROP FUNCTION` | **Not recommended.** It breaks the schema/migration parity check (`db:check`). Restoring parity needs a new forward migration, because applied migrations must never be edited (CLAUDE.md). |

**What is NOT reversible, or not by these means:**

- **Copies outside the table.** Once imported, the ledger rows exist in WAL, in any archived WAL or PITR
  base backup, in replicas and in `pg_dump` backups taken afterwards. Deleting them from the table does not
  remove those copies; they age out only with backup retention. This matters for the "second copy of
  clinical data" question (§10, item 7).
- **The audit trail of a rollback.** The migration comment (:70–72) and the procedure doc say a replica-mode
  correction is "visible in the server log". That is **true only if** statement logging covers it
  (`log_statement = 'all'`, or `'mod'` for a DELETE). PostgreSQL's default is `log_statement = 'none'`, under
  which it is **not** logged. **Unverified** for the production server's settings. Record any rollback
  manually, for example in `privileged_operations` (if available) or the change log.
- **Drift history.** `drifted` cannot be cleared without deleting and re-importing the affected rows
  (option B, then the import again).
- **Managed PostgreSQL.** A real superuser may not exist on a managed service, so option B may need the
  provider's elevated role. **Unverified**; check before relying on it.

## 10. Owner decisions required

1. **Authorise the production dry run** (§6.3, read-only), and decide who runs it and where the output
   (counts only) is stored.
2. **Whether, and when, to run the import in production.** It is safe to run at any time and only inserts.
   Recommendation: only after decisions 3–7, because the ledger serves no purpose until a reader or
   reconciliation workflow exists.
3. **What "verified" means and who may verify** (a clinician reconciling the entry into a hospital list?).
   Today the only allowed state is `unverified_legacy`.
4. **Conflicts.** For a legacy versus hospital allergy with a different severity, or a medication with a
   different dosage or frequency: which wins, or show both? Nothing is merged today.
5. **Encounter-only allergies.** Promote them to the patient list for review, or keep them as history?
6. **Ended `active` medications.** These are imported as not current; please confirm. Also confirm that a
   future reader must re-evaluate the stored `current_per_source` against `end_date` (§4.2 caveat).
7. **Full values or checksum only.** Should the ledger keep the full `original` values (a second copy of
   PHI, which persists in backups, §9) or only the checksum? See the retention proposal
   (`docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md`).
8. **`patients.medical_notes`.** Leave as is, or have a clinician transcribe allergy and medication mentions?
9. **Rollback authority.** Who may run option B or C (§9) in production, and how it is recorded, given that
   the default server log will not show it.
10. **Documentation fix.** Approve correcting inventory row 9 of `LEGACY_ALLERGY_MEDICATION_MIGRATION.md`:
    the base demo seed creates legacy allergies (§6.1).

## 11. What this review did and did not do

**Did:**

- read the sources listed at the top
- built `medora_d12` on the disposable cluster
- ran dry-run, verify, import (twice), verify, and the append-only and rollback probes **on that database
  only**
- dropped it afterwards

**Did not:**

- connect to port 5432 or any shared, staging or production database
- run the e2e spec (its numbers in §6.2 are quoted from WS-D)
- change any repository file other than this document and `CONNECTION_SETTINGS_PROPOSAL.md`

Cluster note: the disposable cluster's data directory had lost its empty sub-directories (`pg_notify`,
`pg_tblspc`, `pg_replslot`, …), probably to temp-folder cleanup, and would not start. They were recreated
empty. The cluster had shut down cleanly beforehand, according to its log.
