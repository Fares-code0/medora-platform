# Data inventory and data-flow map (DRAFT)

> **DRAFT engineering input for a qualified privacy owner. Not legal advice. Not a compliance claim.**
> This document does not decide roles (controller or processor), lawful bases, retention periods, transfer mechanisms or
> whether a DPIA is required. It records what the code and the database schema do today, so those decisions can be made
> by the people qualified to make them. Nothing here has been reviewed or approved by a privacy officer, DPO or counsel.

| | |
|---|---|
| Status | **DRAFT** (unreviewed, unsigned) |
| Later changes | Section 9 lists what differed at `604032df` (2026-12-31) |
| Issue | #148 (data inventory and end-to-end data-flow map; the first acceptance criterion) |
| Generated from | commit `3a7f22a7` (`main`), 2026-12-09 |
| Scope | `backend/prisma/schema/*.prisma`, the migrated database catalog, and the code paths named in each section |
| Not covered | The requirements matrix, notice/consent review, vendor review, DPIA and retention schedule (other acceptance criteria of #148). Deployment facts that are not in the repository (hosting region, provider contracts, disk/backup encryption, log collector) are listed as gaps, not guessed |
| Data values | None. Column names only; no real or seeded values appear below |

## 1. Summary

- **141 tables** are inventoried: 139 in schema `public` (138 Prisma models plus Prisma's `_prisma_migrations` ledger) and 2 in `app_rls_private`. The count was checked against the catalog of a fresh `prisma migrate deploy` of every migration on `main`; an automated comparison confirmed that every catalog table has an inventory entry and vice versa. Monthly partitions of `audit_events` are not counted separately (same columns and policies as the parent).
- **Data subjects:** 47 tables are patient-subject, 12 mixed patient/staff, 21 staff, 16 account-holder, 6 platform, 39 none (reference/configuration/organisation data).
- **Health or clinical content (special category) in 38 tables**, plus 21 that are health-adjacent (they reveal that care was sought, ordered or shared, without carrying clinical values).
- **Row-Level Security:** enabled on 118 of 139 `public` tables (117 with at least one permissive policy, 1 with the restrictive gate only, deny-all for the runtime role: `legacy_clinical_entries`). 21 tables have no RLS: `_conventions_reference`, `_prisma_migrations`, `ai_prompt_templates`, `announcements`, `chronic_conditions`, `clinic_working_days`, `departments`, `doctor_specialties`, `document_templates`, `drug_interactions`, `holidays`, `icd_codes`, `insurance_providers`, `lab_analyte_specs`, `lab_test_catalogue`, `medication_monographs`, `medication_strengths`, `medications`, `policies`, `specialties`, `visit_types`. RLS is not `FORCE`d; the application connects as a non-owner role (RLS_DESIGN.md section 1 and Appendix A).
- **Hospital ownership:** 44 tables carry a direct `hospital_id`; others reach a hospital through a parent row or are global.
- **Application-level encryption** protects five columns in four tables (second-factor material, refresh-token successors, integration secrets); everything else relies on whatever the database, volume, object store and backups provide, which this repository does not establish.
- **Retention:** a deletion or expiry mechanism exists only for operational data (audit partitions, dead letters, schedule leases, idempotency records, link codes, refresh successors, orphaned files). **97 tables have no deletion mechanism ("none — kept indefinitely")**. No retention period or destructive action is approved for any category (`retention_policies` holds 21 categories, every `action` and `retention_days` NULL).
- **Third-party egress** is wired through four ports: SMTP mail, S3-compatible object storage, push, and the AI gateway. Today only mail and object storage have real adapters; SMS, push and AI are unbound (they record `skipped / no-provider`, or answer 503).

## 2. Method and how to regenerate

Each column of the inventory was derived as follows. Statements that came from reading code are marked with the file.

| Inventory column | Derived from |
|---|---|
| Table list, count | `pg_class` of a freshly deployed disposable database (all migrations on `main`), schemas `public` and `app_rls_private`; partitions excluded. Cross-checked against `model` + `@@map` in `backend/prisma/schema/*.prisma` |
| Purpose, data subject | Written by hand from the schema (`backend/prisma/schema/*.prisma`) and the module that owns the table (`backend/src/modules/*`). A judgement, not a measurement: the privacy owner should confirm it |
| Data categories, notable columns | Column names matched against patterns (identifiers, contact, demographics, credentials, location/device/network, free text) plus a hand-maintained list of clinical columns. Names only. "Free text" means the column can hold arbitrary text, so health data can end up in it whatever its label says |
| Hospital scope | `hospital_id` column presence in the catalog; otherwise the ownership path of `docs/multi-hospital/RLS_DESIGN.md` Appendix A |
| RLS | `pg_class.relrowsecurity` and `pg_policy` (names, command, permissive or restrictive), cross-checked against Appendix A (section 8) |
| Application-level encryption | `*_enc` / `*_ct` columns and the code that writes them (`backend/src/shared/crypto/*`, `DATA_ENCRYPTION_KEY` in `backend/src/config/env.schema.ts`); `*_hash` columns are digests |
| Retention/deletion | Registered jobs (`backend/src/**/*.jobs.ts`), `retention_sources`/`retention_policies`, the `*_no_hard_delete` policies, and repository `delete`/`softDelete` calls. "None — kept indefinitely" means no code or job removes the rows; a `deleted_at` column is a soft-delete marker, not a deletion |
| Export/erasure relevance | Data subject plus the foreign-key delete rules to `patients` and `users` (`pg_constraint.confdeltype`). "No application path" means no endpoint exports or erases the subject's rows today |

**To regenerate or check the counts**, deploy every migration into a *disposable* database (never a production or shared one) and run the catalog queries below. They read the catalog only and return no row data.

```bash
createdb inventory_scratch
DATABASE_URL=postgresql://<owner>@<host>/inventory_scratch npm --prefix backend run db:deploy
```

```sql
-- 1. Every table: schema, kind, RLS enabled, forced, policy count, direct hospital_id
SELECT n.nspname AS schema, c.relname AS "table", c.relkind, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
       (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
       EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'hospital_id' AND NOT a.attisdropped) AS has_hospital_id
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND n.nspname IN ('public','app_rls_private')
ORDER BY 1, 2;

-- 2. Columns per table (names and types only)
SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type
FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE c.relkind IN ('r','p') AND NOT c.relispartition AND c.relnamespace IN ('public'::regnamespace, 'app_rls_private'::regnamespace)
ORDER BY 1, a.attnum;

-- 3. Policies: name, command, permissive or restrictive
SELECT c.relname AS "table", p.polname, p.polcmd, p.polpermissive
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid ORDER BY 1, 2;

-- 4. Delete rules of foreign keys that point at patients or users (erasure relevance)
SELECT c.conrelid::regclass AS child, c.confrelid::regclass AS parent, c.confdeltype AS on_delete
FROM pg_constraint c WHERE c.contype = 'f' AND c.confrelid IN ('public.patients'::regclass, 'public.users'::regclass) ORDER BY 1, 2;
-- confdeltype: a no action, r restrict, c cascade, n set null, d set default

-- 5. Retention configuration (no row data about people)
SELECT category, action, retention_days, legal_hold, scope_kind FROM public.retention_policies ORDER BY 1;
SELECT category, source_table, holds_enforced FROM public.retention_sources ORDER BY 1, 2;
```

Compare the table count of query 1 with section 1, and the policy flags with Appendix A of `docs/multi-hospital/RLS_DESIGN.md`. The Appendix is guarded by `backend/test/rls-inventory.e2e-spec.ts`; the other columns of this document have no automated guard and can drift.

## 3. Table inventory

Two tables per group: **what the table holds**, then **how it is scoped, protected and kept**. Subjects: *patient*, *staff*, *user* (a patient or staff login account), *platform*, *none*. "App. A" is the sensitivity label of `RLS_DESIGN.md` Appendix A, shown for comparison.

### 3.1 Conventions — 2 tables

Source: `backend/prisma/schema/00-conventions.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `_conventions_reference` | Reference table that demonstrates the shared column conventions (id, label, audit columns); no feature reads it | none | reference/configuration | — | Operational |
| `_prisma_migrations` | Prisma migration ledger (migration names, checksums, apply logs) | none | reference/configuration | — | — |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `_conventions_reference` | system/platform (no hospital) | Off. Appendix A: Internal/system, "no policy" | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |
| `_prisma_migrations` | global | Off. not listed in Appendix A (Prisma ledger) | none at application level | n/a (schema history) | Not personal data of a data subject |

### 3.2 Roles, permissions, catalogues and files — 11 tables

Source: `backend/prisma/schema/02-lookups.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `roles` | Role definitions: system roles and hospital-scoped custom roles | none | reference/configuration | — | Reference |
| `permissions` | Catalogue of permission codes | none | free text | `description` | Reference |
| `role_permissions` | Which permission a role grants | none | reference/configuration | — | Reference |
| `permission_matrix_state` | Single-row revision counter of the roles/permissions matrix (cache invalidation) | none | reference/configuration | — | Operational |
| `departments` | Global clinical-department catalogue (legacy, pre multi-hospital) | none | free text | `description` | Reference |
| `visit_types` | Appointment visit-type catalogue | none | free text | `description` | Reference |
| `chronic_conditions` | Vocabulary of chronic conditions (no patient link) | none | free text | `description` | Reference |
| `icd_codes` | ICD diagnosis-code vocabulary | none | free text | `description` | Reference |
| `insurance_providers` | Insurer catalogue | none | reference/configuration | — | Reference |
| `specialties` | Medical-specialty catalogue | none | reference/configuration | — | Reference |
| `files` | Metadata of every stored object (storage key, original name, MIME, size, checksum, malware-scan result); bytes live in object storage. Note: subject depends on `kind` (patient document, record/lab/message attachment, profile photo, verification document, branding asset) | patient and staff | operational | `original_name`, `storage_key`, `checksum_sha256` | Operational |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `roles` | `hospital_id` (direct) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Not personal data of a data subject |
| `permissions` | global | On, 3 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `role_permissions` | global | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject; FK: `granted_by`→users (set null) |
| `permission_matrix_state` | system/platform (no hospital) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Not personal data of a data subject; FK: `updated_by`→users (set null) |
| `departments` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed), soft delete | Not personal data of a data subject |
| `visit_types` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `chronic_conditions` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `icd_codes` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `insurance_providers` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `specialties` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `files` | `hospital_id` (direct) | On, 6 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: staff category for `lab_attachment` rows | none at application level | Job `files.orphan-sweep` (6-hourly) deletes the stored object of a soft-deleted row and empties `storage_key`; the metadata row is kept | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `uploaded_by`→users (set null) |

### 3.3 Identity and sessions — 11 tables

Source: `backend/prisma/schema/03-identity.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `users` | Login account of every human user, staff and patient-app alike | user (patient or staff account) | identifiers; contact | `first_name`, `last_name`, `display_name`, `username`, `license_number`, `avatar_url`, `email`, `phone`, `terms_accepted_at`, `privacy_accepted_at` | PII |
| `user_permissions` | Per-user permission overrides on top of the role | staff | operational | — | PII |
| `user_credentials` | Password hash, lockout counters, encrypted TOTP secret, the time step of the last code used and encrypted recovery codes | user (patient or staff account) | credentials/secrets; operational | `password_hash`, `totp_secret_enc`, `recovery_codes_enc` | Secret |
| `sessions` | Refresh-token sessions with device, browser, IP and approximate location | user (patient or staff account) | credentials/secrets; location/device/network; operational | `refresh_token_hash`, `previous_token_hash`, `successor_token_ct`, `device`, `browser`, `ip_address`, `location` | Secret |
| `trusted_devices` | Devices a user registered, with the optional push-provider token | user (patient or staff account) | credentials/secrets; operational | `push_token` | Secret |
| `login_events` | Log-in attempt history (attempted email, IP, device, result, anomaly flag). Note: `attempted_email` is recorded even when no such account exists | user (patient or staff account) | identifiers; location/device/network | `attempted_email`, `device`, `ip_address`, `location` | Operational |
| `verification_tokens` | Single-use email-verification and password-reset tokens (digest only) | user (patient or staff account) | credentials/secrets; operational | `token_hash` | Secret |
| `otp_codes` | Single-use one-time codes (digest only) for second-factor and step-up | user (patient or staff account) | credentials/secrets; operational | `code_hash` | Secret |
| `admin_invitations` | Pending invitations that create admin/staff accounts (invitee email, token digest, role, permissions) | staff | contact; credentials/secrets | `email`, `token_hash` | Operational |
| `user_activity_log` | Per-user account activity feed shown to the user ("recent activity") | user (patient or staff account) | free text (may hold health data); operational | `summary`, `detail` | PII |
| `patient_account_link_codes` | One-time codes by which a patient-app user claims an existing patient record (digest only) | patient | health-adjacent (reveals care sought/ordered); credentials/secrets; operational | `code_hash` | Secret |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `users` | global | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the account holder (#139). Erasure: no application path found |
| `user_permissions` | global (rows keyed by `user_id`) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `granted_by`→users (set null), `user_id`→users (cascade) |
| `user_credentials` | system/platform (no hospital) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | password_hash: argon2id digest; `totp_secret_enc`, `recovery_codes_enc`: AES-256-GCM envelope under `DATA_ENCRYPTION_KEY` (`EnvelopeService`) | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `sessions` | system/platform (no hospital) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | `refresh_token_hash`/`previous_token_hash`: digests; `successor_token_ct`: AES-256-GCM envelope bound to the session row (ADR-045) | Job `auth.refresh-successor-sweep` (every minute) clears `successor_token_ct` after the 30 s grace window; rows are kept (validity ends via `expires_at`/`revoked_at`, rows are not deleted) | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `trusted_devices` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `login_events` | system/platform (no hospital) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; registered in `retention_sources` as category `login_events` (policy action unset) | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (set null) |
| `verification_tokens` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none; `token_hash` holds a digest, not reversible values | Validity ends at `expires_at`/`used_at`; no purge job found, rows are kept | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `otp_codes` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none; `code_hash` holds a digest, not reversible values | Validity ends at `expires_at`/`consumed_at`; no purge job found, rows are kept | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `admin_invitations` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none; `token_hash` holds a digest, not reversible values | Validity ends at `expires_at`; no purge job found, rows are kept | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `invited_by`→users (cascade), `user_id`→users (set null) |
| `user_activity_log` | global (rows keyed by `user_id`) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `patient_account_link_codes` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none; `code_hash` holds a digest, not reversible values | Job `patients.link-code-purge` (hourly) deletes expired unused codes about an hour after expiry; **spent codes are kept** unless `LINK_CODE_SPENT_RETENTION_DAYS` is set (deliberately unset, #87) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `user_id`→users (cascade) |

### 3.4 Staff and facilities — 9 tables

Source: `backend/prisma/schema/04-people.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `doctors` | Doctor professional profile: name, licence, specialty, contact, biography, verification and practice status | staff | identifiers; contact; location/device/network; free text (may hold health data) | `photo_url`, `full_name`, `license_number`, `employee_id`, `emergency_contact_name`, `emergency_contact_phone`, `contact_email`, `contact_phone`, `office_location`, `biography` | PII |
| `doctor_specialties` | Doctor-to-specialty link | staff | operational | — | PII |
| `admin_profiles` | Admin profile page: name, title, biography, contact, emergency contact | staff | identifiers; contact; location/device/network; free text (may hold health data) | `photo_url`, `full_name`, `contact_email`, `contact_phone`, `emergency_contact_name`, `emergency_contact_phone`, `office_location`, `biography` | PII |
| `staff_members` | Non-doctor staff roster: name, role, contact, working hours, permissions list | staff | identifiers; contact | `avatar_url`, `phone`, `email` | PII |
| `staff_shift_assignments` | Shift pattern assigned to a staff member | staff | operational | — | Operational |
| `rooms` | Rooms of a hospital (kind, status, capacity) | none | free text | `note` | Operational |
| `resources` | Equipment and stock resources with reorder level | none | location/device/network | `location` | Operational |
| `clinic_working_days` | Global default working days and hours | none | reference/configuration | — | Reference |
| `holidays` | Holiday calendar | none | reference/configuration | — | Reference |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `doctors` | global (rows keyed by `user_id`) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `user_id`→users (cascade), `verified_by`→users (set null) |
| `doctor_specialties` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found |
| `admin_profiles` | global (rows keyed by `user_id`) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `staff_members` | global (rows keyed by `user_id`) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `user_id`→users (set null) |
| `staff_shift_assignments` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the staff member (#139). Erasure: no application path found |
| `rooms` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |
| `resources` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |
| `clinic_working_days` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `holidays` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed), soft delete | Not personal data of a data subject |

### 3.5 Patient chart — 15 tables

Source: `backend/prisma/schema/05-patients.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `patients` | Patient master record: name, date of birth, sex, blood type, phone, email, address, photo, MRN, status, risk level, medical notes | patient | identifiers; contact; demographics; health/clinical (special category) | `mrn`, `full_name`, `date_of_birth`, `photo_url`, `phone`, `email`, `address`, `gender`, `blood_type`, `risk_level`, `medical_notes` | PII/PHI |
| `patient_allergies` | Allergies recorded on the patient chart | patient | health/clinical (special category) | `allergen`, `severity`, `reaction`, `notes` | PHI |
| `patient_chronic_conditions` | Chronic conditions a patient has (vocabulary link with diagnosis date) | patient | health/clinical (special category) | `condition_id`, `diagnosed_on` | PII/PHI |
| `patient_emergency_contacts` | Emergency contacts of the patient (third-party individuals). Note: data subject is also the contact person (a third party) | patient | contact; free text (may hold health data) | `phone`, `removal_reason` | PII/PHI |
| `patient_insurance` | Insurance policy of the patient | patient | identifiers | `policy_number`, `plan` | PII/PHI |
| `patient_documents` | Uploaded patient documents (metadata, links to `files`) | patient | health/clinical (special category) | `name`, `category` | PHI |
| `patient_notes` | Clinician notes on the patient chart (title, body, signature) | patient | health/clinical (special category) | `title`, `body` | PHI |
| `patient_medical_history` | Past medical-history events (kind, title, detail, facility) | patient | health/clinical (special category); free text | `kind`, `title`, `detail`, `facility`, `removal_reason` | PHI |
| `patient_vital_signs` | Vital-sign measurements | patient | health/clinical (special category) | `blood_pressure_systolic`, `blood_pressure_diastolic`, `heart_rate_bpm`, `temperature_c`, `respiratory_rate`, `oxygen_saturation`, `weight_kg`, `height_cm`, `bmi` | PHI |
| `patient_clinical_alerts` | Clinical alert banners on a chart (severity, message) | patient | health/clinical (special category) | `severity`, `message`, `resolution_reason` | PHI |
| `patient_medications` | Current/past medication list of the patient | patient | health/clinical (special category) | `name`, `dosage`, `frequency`, `status`, `start_date`, `end_date` | PHI |
| `patient_studies` | Imaging and other study entries linked to the patient | patient | health/clinical (special category) | `modality`, `category_label`, `name`, `performed_on`, `status` | PHI |
| `doctor_availability` | Doctor weekly availability windows per employment | staff | operational | — | Operational |
| `doctor_time_off` | Doctor time-off periods (kind, auto-behaviour) | staff | operational | — | Operational |
| `doctor_verification_documents` | Doctor credential-verification documents (kind, file link, checks, decision) | staff | free text (may hold health data); operational | `reject_reason` | PII |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `patients` | via hospital_medical_records (patient_id) — visible where the hospital holds a record | On, 9 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: hard-delete refused, patient-scope write deny | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `patients_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `user_id`→users (set null) |
| `patient_allergies` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `recorded_by`→users (set null) |
| `patient_chronic_conditions` | via patients → hospital_medical_records (legacy, global) | On, 11 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: write guards, patient-scope write deny | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `recorded_by`→users (set null) |
| `patient_emergency_contacts` | `hospital_id` | On, 12 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: write guards, live record, the hospital's own rows only (ADR-065) | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade) |
| `patient_insurance` | via `patients` → `hospital_medical_records` | On, 11 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: write guards, patient-scope write deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade) |
| `patient_documents` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`); registered in `retention_sources` as category `uploaded_documents` (policy action unset) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `uploaded_by`→users (set null) |
| `patient_notes` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `author_id`→users (restrict) |
| `patient_medical_history` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `recorded_by`→users (set null) |
| `patient_vital_signs` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `recorded_by`→users (set null) |
| `patient_clinical_alerts` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade) |
| `patient_medications` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade) |
| `patient_studies` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade) |
| `doctor_availability` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | Replaced on schedule save (`deleteMany` then re-create) | Export: in scope for the staff member (#139). Erasure: no application path found |
| `doctor_time_off` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | Hard-deleted by its own API route (`DELETE time-off/:id`) | Export: in scope for the staff member (#139). Erasure: no application path found |
| `doctor_verification_documents` | global | On, 2 policies; restrictive signed-context gate; permissive: access/write rules | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `decided_by`→users (set null) |

### 3.6 Clinical catalogues — 7 tables

Source: `backend/prisma/schema/06-catalogues.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `lab_test_catalogue` | Lab test catalogue | none | reference/configuration | — | Reference |
| `lab_analyte_specs` | Analyte reference ranges and critical limits per test | none | reference/configuration | — | Reference |
| `medications` | Formulary of medications | none | reference/configuration | — | Reference |
| `medication_strengths` | Strengths per formulary medication | none | reference/configuration | — | Reference |
| `drug_interactions` | Drug-interaction pairs with severity and management text | none | free text | `detail` | Reference |
| `medication_monographs` | Monograph text per formulary medication | none | reference/configuration | — | Reference |
| `ai_prompt_templates` | Doctor-assistant prompt templates (slug, label, prompt text) | none | free text | `description` | Reference |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `lab_test_catalogue` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `lab_analyte_specs` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `medications` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `medication_strengths` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `drug_interactions` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `medication_monographs` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |
| `ai_prompt_templates` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed) | Not personal data of a data subject |

### 3.7 Scheduling — 8 tables

Source: `backend/prisma/schema/07-scheduling.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `patient_doctor_assignments` | Which doctor is assigned to which patient (care-team link) | patient | health-adjacent (reveals care sought/ordered); operational | — | PHI |
| `appointments` | Appointments: patient, doctor, time, status, reason and notes | patient | health/clinical (special category) | `reason`, `notes`, `cancelled_reason` | PHI |
| `appointment_events` | Append-only history of an appointment (action, actor, reason) | patient | identifiers; health/clinical (special category) | `actor_name`, `reason`, `detail` | PHI |
| `appointment_reschedule_proposals` | Slots a doctor proposes when moving an appointment | patient | health-adjacent (reveals care sought/ordered); operational | — | PHI |
| `appointment_reschedule_requests` | Patient/doctor requests to move an appointment into a published slot (note, decision reason) | patient | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `note`, `decision_reason` | PHI |
| `satisfaction_surveys` | A patient's rating and comment about a doctor and visit | patient | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `comment` | PHI |
| `queue_entries` | Same-day queue ticket with patient name and visit reason | patient | identifiers; health/clinical (special category) | `patient_name`, `reason` | PII/PHI |
| `waiting_room_entries` | Waiting-room check-in with patient name and area | patient | identifiers; health-adjacent (reveals care sought/ordered) | `patient_name` | PII/PHI |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `patient_doctor_assignments` | `hospital_id` (direct) | On, 9 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: patient-scope deny, and who assigns, ends and deletes (ADR-065) | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `granted_by`→users (set null) |
| `appointments` | `hospital_id` (direct) | On, 7 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: hard-delete refused, patient-scope write deny | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `appointments_no_hard_delete`, migration `20261205110100`); registered in `retention_sources` as category `appointments` (policy action unset) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `patient_id`→patients (restrict), `created_by`→users (set null), `cancelled_by`→users (set null) |
| `appointment_events` | via `appointments` | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: write guards, fixed shape of a patient's CANCEL event, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `appointment_events_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `actor_id`→users (set null) |
| `appointment_reschedule_proposals` | via `appointments` | On, 8 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: write guards | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `proposed_by`→users (set null) |
| `appointment_reschedule_requests` | `hospital_id` (direct) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `decided_by`→users (set null), `requested_by`→users (set null) |
| `satisfaction_surveys` | `hospital_id` (direct) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade) |
| `queue_entries` | `hospital_id` (direct) | On, 6 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (set null) |
| `waiting_room_entries` | `hospital_id` (direct) | On, 6 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (set null) |

### 3.8 Visit records — 10 tables

Source: `backend/prisma/schema/08-records.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `medical_records` | Visit record: chief complaint, history of present illness, examination, status, follow-up date | patient | health/clinical (special category) | `chief_complaint`, `history_of_present_illness`, `physical_examination`, `visit_type`, `follow_up_date` | PHI |
| `record_diagnoses` | Diagnoses (ICD code) attached to a visit record | patient | health/clinical (special category) | `icd_code_id`, `is_primary` | PHI |
| `record_treatment_plan_items` | Treatment-plan lines of a visit record | patient | health/clinical (special category) | `text` | PHI |
| `record_medications` | Medications listed on a visit record | patient | health/clinical (special category) | `name`, `dosage`, `frequency`, `instructions`, `status` | PHI |
| `record_allergies` | Allergies listed on a visit record | patient | health/clinical (special category) | `allergen`, `severity`, `reaction` | PHI |
| `record_notes` | Clinician notes on a visit record (may be AI-assisted) | patient | health/clinical (special category) | `title`, `body`, `ai_assisted` | PHI |
| `record_attachments` | Attachments of a visit record (metadata; file in object storage) | patient | health/clinical (special category) | `name`, `kind` | PHI |
| `record_timeline_events` | Append-only timeline of a visit record | patient | identifiers; health/clinical (special category) | `actor_name`, `detail` | PHI |
| `record_issue_reports` | Staff-reported issues about a record (free-text description) | patient | health/clinical (special category) | `description` | PHI |
| `record_versions` | Version history of a visit record: diff of changed fields, summary, reason | patient | identifiers; health/clinical (special category) | `actor_name`, `changes`, `summary`, `reason` | PHI |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `medical_records` | `hospital_id` (direct) | On, 11 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `medical_records_no_hard_delete`, migration `20261205110100`); registered in `retention_sources` as category `clinical_records` (policy action unset) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `patient_id`→patients (restrict) |
| `record_diagnoses` | via `medical_records` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `recorded_by`→users (set null) |
| `record_treatment_plan_items` | via `medical_records` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision |
| `record_medications` | via `medical_records` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision |
| `record_allergies` | via `medical_records` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision |
| `record_notes` | via `medical_records` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `author_id`→users (restrict) |
| `record_attachments` | via `medical_records` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `uploaded_by`→users (set null) |
| `record_timeline_events` | via `medical_records` | On, 14 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `record_timeline_events_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `actor_id`→users (set null) |
| `record_issue_reports` | via `medical_records` | On, 9 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: patient-scope deny, write guards | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `resolved_by`→users (set null), `reported_by`→users (set null) |
| `record_versions` | via `medical_records` | On, 14 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `record_versions_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `changed_by`→users (set null) |

### 3.9 Labs and pharmacy — 10 tables

Source: `backend/prisma/schema/09-labs-pharmacy.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `lab_orders` | Lab orders: test, indication, status, interpretation, critical-result flag | patient | identifiers; health/clinical (special category) | `reviewed_by`, `clinical_indication`, `interpretation`, `has_critical_result`, `status` | PHI |
| `lab_specimens` | Specimen details of a lab order | patient | identifiers; health/clinical (special category) | `collected_by`, `type`, `container`, `collection_site`, `condition`, `volume` | PHI |
| `lab_results` | Result values per analyte with flags | patient | health/clinical (special category) | `analyte`, `value_text`, `value_numeric`, `unit`, `ref_text`, `flag` | PHI |
| `lab_attachments` | Lab-order attachments (metadata; file in object storage) | patient | health/clinical (special category) | `name`, `kind` | PHI |
| `lab_timeline_events` | Append-only timeline of a lab order | patient | health/clinical (special category) | `detail` | PHI |
| `prescriptions` | Prescriptions: medication, dose, frequency, duration, instructions, refills, status | patient | health/clinical (special category) | `strength`, `dosage`, `frequency`, `route`, `duration_days`, `quantity`, `instructions`, `status`, `discontinued_reason` | PHI |
| `prescription_safety_warnings` | Interaction/allergy warnings raised for a prescription and their acknowledgement | patient | health/clinical (special category) | `kind`, `severity`, `title`, `detail`, `found_against` (names copied at the signature, section 9), `acknowledged_reason` | PHI |
| `prescription_notes` | Notes on a prescription | patient | health/clinical (special category) | `body` | PHI |
| `prescription_history_entries` | Dated event history of a prescription | patient | health/clinical (special category) | `event`, `detail` | PHI |
| `prescription_timeline_events` | Append-only timeline of a prescription | patient | identifiers; health/clinical (special category) | `actor_name`, `detail` | PHI |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `lab_orders` | `hospital_id` (direct) | On, 15 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, staff category (doctor, laboratory), hard-delete refused, patient-scope deny (a patient reads the status columns through the view `patient_lab_order_status`, #236) | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `lab_orders_no_hard_delete`, migration `20261205110100`); registered in `retention_sources` as category `lab_orders` (policy action unset) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `patient_id`→patients (restrict), `reviewed_by`→users (set null) |
| `lab_specimens` | via `lab_orders` | On, 16 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, staff category for writes (doctor, laboratory), patient-scope deny, write guards | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `collected_by_id`→users (set null) |
| `lab_results` | via `lab_orders` | On, 17 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, staff category for writes (doctor, laboratory), patient-scope deny, write guards, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `lab_results_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `verified_by`→users (set null) |
| `lab_attachments` | via `lab_orders` | On, 16 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, staff category for writes (doctor, laboratory), patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `uploaded_by`→users (set null) |
| `lab_timeline_events` | via `lab_orders` | On, 17 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, staff category for writes (doctor, laboratory), patient-scope deny, write guards, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `lab_timeline_events_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `actor_id`→users (set null) |
| `prescriptions` | `hospital_id` (direct) | On, 11 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `prescriptions_no_hard_delete`, migration `20261205110100`); registered in `retention_sources` as category `prescriptions` (policy action unset) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `patient_id`→patients (restrict) |
| `prescription_safety_warnings` | via `prescriptions` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `acknowledged_by`→users (set null) |
| `prescription_notes` | via `prescriptions` | On, 13 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `author_id`→users (restrict) |
| `prescription_history_entries` | via `prescriptions` | On, 14 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `prescription_history_entries_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision |
| `prescription_timeline_events` | via `prescriptions` | On, 14 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny, write guards, hard-delete refused | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `prescription_timeline_events_no_hard_delete`, migration `20261205110100`) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `actor_id`→users (set null) |

### 3.10 Communication, AI, reports and settings — 21 tables

Source: `backend/prisma/schema/10-communication.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `conversations` | Message threads (staff-staff, staff-patient) bound to a patient/record | patient and staff | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `topic` | PHI |
| `conversation_participants` | Participants of a thread with per-user flags and an unsent draft | patient and staff | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `draft` | PHI |
| `messages` | Message bodies of a thread | patient and staff | health/clinical (special category) | `body` | PHI |
| `message_attachments` | Attachments of a message (metadata; file in object storage) | patient and staff | health-adjacent (reveals care sought/ordered); operational | `name` | PHI |
| `conversation_shared_links` | Links shared into a thread (label, URL) | patient and staff | health-adjacent (reveals care sought/ordered); operational | `url` | PHI |
| `message_flags` | Moderation flags on messages, with a stored excerpt and resolution note | patient and staff | health/clinical (special category); free text | `excerpt`, `resolution_note` | PHI |
| `communication_access_requests` | Break-glass style requests to read a thread (justification, approval, expiry) | staff | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `reason` | PHI |
| `notifications` | In-app notifications (title, body) with references to patient, record, lab order, prescription or appointment | user (patient or staff account) | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `body` | PHI |
| `notification_preferences` | Per-user channel and category notification preferences, quiet hours | user (patient or staff account) | operational | — | PII |
| `ai_conversations` | AI-assistant threads: owner (doctor or patient), title, bound patient/record, mode | patient and staff | health-adjacent (reveals care sought/ordered); operational | `title`, `patient_mode` | PHI |
| `ai_messages` | AI-assistant prompts and model replies (content, status, feedback). Note: content is what the user typed plus the model reply; not field-limited | patient and staff | health/clinical (special category); free text | `content`, `error` | PHI |
| `ai_user_settings` | Per-user AI-assistant settings | user (patient or staff account) | operational | — | PII |
| `saved_reports` | Saved report definitions of a user (filters) | staff | free text (may hold health data); operational | `filters` | Operational |
| `scheduled_reports` | Scheduled report definitions, with recipient email list | staff | contact | `recipients` | Operational |
| `scheduled_report_runs` | Run history of a scheduled report | staff | free text (may hold health data); operational | `error` | Operational |
| `user_settings` | Per-user settings including privacy toggles (data sharing, analytics, cookies, AI data usage) | user (patient or staff account) | operational | `privacy_data_sharing`, `privacy_analytics`, `privacy_cookies`, `privacy_ai_data_usage` | PII |
| `user_interface_preferences` | Per-user UI preferences (theme, locale, accessibility). Note: accessibility settings (text scale, high contrast, reduce motion) can indirectly indicate a disability | user (patient or staff account) | operational | — | PII |
| `user_integrations` | Per-user connected external accounts (label, encrypted OAuth tokens) | user (patient or staff account) | credentials/secrets; operational | `oauth_tokens_enc` | Secret |
| `announcements` | Staff announcements | none | free text | `body` | Reference |
| `policies` | Admin-authored policy documents | none | free text | `summary`, `body` | Reference |
| `document_templates` | Document templates | none | free text | `description`, `body` | Reference |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `conversations` | `hospital_id` (direct) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`); registered in `retention_sources` as category `messages` (policy action unset) | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `patient_id`→patients (set null) |
| `conversation_participants` | via `conversations` | On, 3 policies; restrictive signed-context gate; permissive: access/write rules | none at application level | none — kept indefinitely | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `user_id`→users (cascade) |
| `messages` | via `conversations` | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `author_id`→users (set null) |
| `message_attachments` | via `messages` → `conversations` | On, 2 policies; restrictive signed-context gate; permissive: via parent row | none at application level | none — kept indefinitely | Export: in scope for the person(s) concerned (#139). Erasure: no application path |
| `conversation_shared_links` | via `conversations` | On, 2 policies; restrictive signed-context gate; permissive: via parent row | none at application level | none — kept indefinitely | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `shared_by`→users (set null) |
| `message_flags` | via `messages` → `conversations` | On, 2 policies; restrictive signed-context gate; permissive: access/write rules | none at application level | none — kept indefinitely | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `flagged_by`→users (set null), `resolved_by`→users (set null) |
| `communication_access_requests` | via `conversations` | On, 4 policies; restrictive signed-context gate; permissive: via parent row; restrictive: write guards | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `requested_by`→users (restrict), `approved_by`→users (set null) |
| `notifications` | `hospital_id` (direct) | On, 7 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: only the relay sets `source_event_id`, and a hospital's notice only while its recipient works there | none at application level | none — kept indefinitely; registered in `retention_sources` as category `notifications` (policy action unset) | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `patient_id`→patients (set null), `recipient_id`→users (cascade) |
| `notification_preferences` | global (rows keyed by `user_id`) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `ai_conversations` | `hospital_id` (direct) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | Personal and unified patient threads are **hard-deleted** (and their messages with them) when the patient account is unlinked; staff threads and patient soft deletes (`deleted_at`) are kept; registered under `ai_conversations` (policy action unset) | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `patient_id`→patients (set null), `owner_id`→users (cascade) |
| `ai_messages` | via `ai_conversations` | On, 2 policies; restrictive signed-context gate; permissive: via parent row | none at application level | Removed only with the parent thread on unlink; otherwise kept indefinitely (R-30 undecided, #73/#142) | Export: in scope for the person(s) concerned (#139). Erasure: no application path |
| `ai_user_settings` | global (rows keyed by `user_id`) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `saved_reports` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely; registered in `retention_sources` as category `reports` (policy action unset) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `owner_id`→users (cascade) |
| `scheduled_reports` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `owner_id`→users (cascade) |
| `scheduled_report_runs` | system/platform (no hospital) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found |
| `user_settings` | global (rows keyed by `user_id`) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `user_interface_preferences` | global (rows keyed by `user_id`) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `user_integrations` | global (rows keyed by `user_id`) | On, 2 policies; restrictive signed-context gate; permissive: own rows | `oauth_tokens_enc`: AES-256-GCM envelope; the OAuth exchange is not implemented, so the column stays NULL today | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `announcements` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed), soft delete | Not personal data of a data subject; FK: `author_id`→users (set null) |
| `policies` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed), soft delete | Not personal data of a data subject; FK: `author_id`→users (set null) |
| `document_templates` | global | Off. Appendix A: Global/reference, "no policy" | none at application level | n/a (reference/configuration; changed by admin or seed), soft delete | Not personal data of a data subject; FK: `author_id`→users (set null) |

### 3.11 Platform, audit and jobs — 9 tables

Source: `backend/prisma/schema/11-platform.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `platform_settings` | Key/value platform configuration slices | platform | credentials/secrets; operational | `key` | Operational |
| `platform_integrations` | Platform integration registry with an encrypted config blob | platform | credentials/secrets; free text (may hold health data); operational | `config_enc`, `description` | Secret |
| `api_keys` | API keys (label, prefix, key digest; hospital, owner, scopes and end date on a key bound to a hospital, #411) | platform | credentials/secrets; operational | `key_hash` | Secret |
| `backups` | Catalogue of backup artefacts (label, size, storage reference). Note: the application takes no backup today (job `platform-settings.backup-run` is registered but blocked); the table is a catalogue only | platform | credentials/secrets; operational | `storage_ref` | Secret |
| `audit_events` | Append-only audit ledger (monthly partitions): who did what, to which target, from which IP and device. Note: access trail: records that a person's data was read or changed, not the content; `payload` is free JSON. `GET /audit-events/{id}` withholds the reason for stopping a prescription and the note on a reviewed lab result and says only that there was one | patient and staff | location/device/network; free text (may hold health data); operational | `ip_address`, `device`, `summary`, `payload`, `actor_id`, `session_id`, `target` | Audit |
| `domain_events` | Transactional outbox: events that drive notifications and other effects. Note: payload is by contract identifiers only (MG §11.6); not enforced by a schema check | patient and staff | free text (may hold health data); operational | `topic`, `payload` | Audit |
| `idempotency_records` | Stored responses of Idempotency-Key requests. Note: cached HTTP response bodies, so they can hold whatever the endpoint returned | user (patient or staff account) | health-adjacent (reveals care sought/ordered); credentials/secrets; free text (may hold health data); operational | `key`, `response_body` | PHI (cached responses) |
| `job_dead_letters` | Jobs that exhausted their retries (classification only, no message text) | none | free text | `error` | Operational (sanitized, no PHI) |
| `job_schedule_leases` | Leases that stop two instances running the same scheduled slot | none | reference/configuration | — | Operational (job name, slot time, instance label; no PHI) |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `platform_settings` | system/platform (no hospital) | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Not personal data of a data subject; FK: `updated_by`→users (set null) |
| `platform_integrations` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | `config_enc`: AES-256-GCM envelope under `DATA_ENCRYPTION_KEY` | none — kept indefinitely | Not personal data of a data subject; FK: `updated_by`→users (set null) |
| `api_keys` | system/platform; `hospital_id` (direct, NULL on keys issued before #411) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none; `key_hash` holds a digest, not reversible values | none — kept indefinitely | Not personal data of a data subject; FK: `created_by`→users (set null), `owner_id`→users and `hospital_id`→hospitals (restrict) |
| `backups` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none at application level | none — catalogue only; no artefact is produced by the application (see the backup note in the data-flow section) | Not personal data of a data subject; FK: `created_by`→users (set null) |
| `audit_events` | `hospital_id` (direct) | On, 3 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | Whole monthly partitions older than `RETENTION_AUDIT_LOG_DAYS` are dropped only by the audit maintenance role, **paused by default** (`AUDIT_PARTITION_DROP_ENABLED`, ADR-058) and requires an approved `audit_logs` delete policy; each drop is logged in `app_rls_private.privileged_operations` | Export: in scope for the person(s) concerned (#139). Erasure: no application path |
| `domain_events` | `hospital_id` (direct) | On, 5 policies; restrictive signed-context gate; permissive: access/write rules | none at application level | none — kept indefinitely; registered in `retention_sources` as category `domain_events` (policy action unset) | Export: in scope for the person(s) concerned (#139). Erasure: no application path |
| `idempotency_records` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | Job `idempotency.expiry-sweep` (hourly) deletes records past their 24 h window (ADR-014) | Export: in scope for the account holder (#139). Erasure: no application path found; FK: `user_id`→users (cascade) |
| `job_dead_letters` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none at application level | Job `jobs.dead-letter-retention-sweep` (hourly) deletes rows older than `DEAD_LETTER_RETENTION_DAYS` (engineering default, ADR-051) | Not personal data of a data subject; FK: `replayed_by`→users (set null) |
| `job_schedule_leases` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none at application level | Job `jobs.schedule-lease-retention-sweep` (hourly) deletes finished/expired leases older than a fixed 7 days (ADR-052) | Not personal data of a data subject |

### 3.12 Grants, bookmarks, exports and deliveries — 4 tables

Source: `backend/prisma/schema/12-adr010.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `patient_access_grants` | Grants of access to a patient's records to a user or role (scope, reason, expiry). Note: no backend code path writes it yet | patient | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `reason` | PHI |
| `incident_bookmarks` | Saved incident bookmarks (named sets of audit event ids) | staff | free text (may hold health data); operational | `description` | Operational |
| `report_exports` | Requested report exports (category, format, filters, file link, expiry). Note: the exported file can contain patient data; excel/pdf export answers 501 today, CSV is streamed | staff | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `error`, `filters`, `file_id`, `expires_at` | PHI |
| `notification_deliveries` | Delivery attempts per channel (email, SMS, push) with provider reference and error | user (patient or staff account) | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `error` | PHI |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `patient_access_grants` | via `patients` → `hospital_medical_records` | On, 5 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (cascade), `revoked_by`→users (set null), `granted_by`→users (restrict), `grantee_user_id`→users (cascade) |
| `incident_bookmarks` | system/platform (no hospital) | On, 2 policies; restrictive signed-context gate; permissive: own rows | none at application level | Hard-deleted by the owner (`DELETE`) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `owner_id`→users (cascade) |
| `report_exports` | via `files` | On, 3 policies; restrictive signed-context gate; permissive: via parent row, own rows | none at application level | `expires_at` is recorded; no job that deletes the row or its file was found; registered in `retention_sources` (category `temporary_files`, no action) | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `requested_by`→users (restrict) |
| `notification_deliveries` | via `notifications` | On, 6 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: only with a notice the caller can read | none at application level | none — kept indefinitely | Export: in scope for the account holder (#139). Erasure: no application path found |

### 3.13 Hospitals — 3 tables

Source: `backend/prisma/schema/13-hospitals.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `hospitals` | Hospital tenants (name, legal name, timezone, contact). Note: organisation data | none | reference/configuration | — | Operational |
| `hospital_locations` | Hospital addresses and coordinates. Note: organisation data | none | reference/configuration | — | Operational |
| `clinics` | Clinics of a hospital | none | reference/configuration | — | Operational |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `hospitals` | id (tenant table) | On, 3 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |
| `hospital_locations` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |
| `clinics` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |

### 3.14 Multi-hospital model — 9 tables

Source: `backend/prisma/schema/14-multihospital.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `hospital_departments` | Departments of a hospital | none | free text | `description` | Operational |
| `doctor_employments` | A doctor's employment at a hospital (period, department) | staff | operational | — | Operational |
| `hospital_staff_affiliations` | A staff member's affiliation to a hospital (period, department) | staff | operational | — | Operational |
| `hospital_role_assignments` | Role a user holds at a hospital (source employment/affiliation, grantor) | staff | operational | — | Operational |
| `hospital_medical_records` | The (patient, hospital) chart anchor: which hospital holds a record of which patient | patient | health-adjacent (reveals care sought/ordered); operational | — | PHI |
| `hospital_medical_record_conditions` | Chronic conditions recorded in a hospital chart | patient | health/clinical (special category) | `condition_id`, `diagnosed_on` | PHI |
| `published_slots` | Bookable appointment slots published by a doctor employment | staff | operational | — | Operational |
| `hospital_insurance_coverage` | Insurers/plans a hospital accepts | none | reference/configuration | — | Operational |
| `clinic_operating_hours` | Clinic opening hours | none | reference/configuration | — | Operational |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `hospital_departments` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Not personal data of a data subject |
| `doctor_employments` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found |
| `hospital_staff_affiliations` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found |
| `hospital_role_assignments` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `granted_by`→users (set null), `user_id`→users (restrict) |
| `hospital_medical_records` | `hospital_id` (direct) | On, 9 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: hard-delete refused, patient-scope write deny | none at application level | none — kept indefinitely; soft delete only, hard delete refused for application scopes (policy `hospital_medical_records_no_hard_delete`, migration `20261205110100`); registered in `retention_sources` as category `clinical_records` (policy action unset) | Export: in scope (#139). Erasure: no application path; hard delete refused; owner/legal decision; FK: `patient_id`→patients (restrict) |
| `hospital_medical_record_conditions` | `hospital_id` (direct) | On, 10 policies; restrictive signed-context gate; permissive: split read/insert/update/delete; restrictive: clinical-actor limiter, patient-scope deny | none at application level | none — kept indefinitely; soft delete (`deleted_at`) | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `recorded_by`→users (set null) |
| `published_slots` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found |
| `hospital_insurance_coverage` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | Hard-deleted by its admin API route | Not personal data of a data subject |
| `clinic_operating_hours` | via `clinics` | On, 2 policies; restrictive signed-context gate; permissive: via parent row | none at application level | none — kept indefinitely | Not personal data of a data subject; FK: `updated_by`→users (set null), `created_by`→users (set null) |

### 3.15 Controlled access — 4 tables

Source: `backend/prisma/schema/15-controlled-access.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `exceptional_access_grants` | Break-glass / exceptional-access requests and grants (requester, patient, categories, reason, approval, review). Note: justification text may describe the patient's situation | patient and staff | identifiers; health-adjacent (reveals care sought/ordered); free text (may hold health data) | `reviewed_by`, `reason`, `decision_note`, `review_note` | PHI |
| `information_requests` | Cross-hospital information requests for a patient (items, decision, share expiry) | patient | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `reason`, `decision_note` | PHI |
| `ownership_assignments` | Evidence trail for assigning a hospital owner to a legacy row (table, row id, rule, evidence). Note: row ids point at personal data; `evidence` is free JSON | none | free text | `evidence` | Operational |
| `platform_admin_grants` | Platform-operator grants (user, reason, grantor, revocation) | staff | free text (may hold health data); operational | `reason` | Operational |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `exceptional_access_grants` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely | Export: in scope for the person(s) concerned (#139). Erasure: no application path; FK: `patient_id`→patients (restrict), `approver_user_id`→users (restrict), `reviewed_by`→users (restrict), `requester_user_id`→users (restrict) |
| `information_requests` | target_hospital_id | On, 2 policies; restrictive signed-context gate; permissive: hospital/tenant ALL | none at application level | none — kept indefinitely | Export: in scope (#139). Erasure: no application path; owner/legal decision; FK: `patient_id`→patients (restrict), `requester_user_id`→users (restrict), `decided_by`→users (restrict) |
| `ownership_assignments` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none at application level | none — kept indefinitely | Not personal data of a data subject; FK: `actor_id`→users (restrict) |
| `platform_admin_grants` | system; — (platform scope, OD-07) | On, 2 policies; restrictive signed-context gate; permissive: system/platform | none at application level | none — kept indefinitely | Export: in scope for the staff member (#139). Erasure: no application path found; FK: `user_id`→users (cascade), `granted_by`→users (set null), `revoked_by`→users (set null) |

### 3.16 Legacy clinical provenance — 1 tables

Source: `backend/prisma/schema/16-legacy-clinical.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `legacy_clinical_entries` | Append-only provenance ledger for legacy clinical rows (verbatim original, checksum, source ids, verification status). Note: empty until an approved import runs; the import tooling is not on `main` | patient | health/clinical (special category) | `original`, `category` | PHI |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `legacy_clinical_entries` | system; — (verbatim `source_hospital_id`) | On, 1 policies; restrictive signed-context gate; no permissive policy: runtime role sees no rows | none at application level | Append-only by trigger; no deletion path; empty until an approved import | Export: in scope (#139). Erasure: no application path; owner/legal decision |

### 3.17 Retention framework — 5 tables

Source: `backend/prisma/schema/16-retention.prisma`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `retention_policies` | Per-category retention configuration (action, period, approver, legal-hold flag); destructive action needs a recorded approval | none | free text | `notes` | Operational |
| `retention_sources` | Which tables and time columns each retention category covers | none | reference/configuration | — | Operational |
| `legal_holds` | Per-subject legal holds (category, subject type/id, reason, placed/released by) | patient | health-adjacent (reveals care sought/ordered); free text (may hold health data); operational | `reason`, `release_reason`, `subject_id` | PHI |
| `retention_evaluations` | Dry-run evaluation headers of the retention framework (counts only) | none | reference/configuration | — | Operational |
| `retention_evaluation_items` | Per-source counts of a retention evaluation (no row data) | none | reference/configuration | — | Operational |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `retention_policies` | global | On, 2 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | n/a (configuration; changes only by reviewed migration) | Not personal data of a data subject |
| `retention_sources` | global | On, 2 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | n/a (configuration) | Not personal data of a data subject |
| `legal_holds` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | Released by setting `released_at`; rows kept (hold history) | Export: in scope (#139). Erasure: no application path; owner/legal decision |
| `retention_evaluations` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely (counts only; written by the retention dry-run CLI) | Not personal data of a data subject |
| `retention_evaluation_items` | `hospital_id` (direct) | On, 2 policies; restrictive signed-context gate; permissive: split read/insert/update/delete | none at application level | none — kept indefinitely (counts only) | Not personal data of a data subject |

### 3.18 Schema `app_rls_private` (not in the Prisma schema) — 2 tables

Source: `catalog (no Prisma model)`

| Table | Purpose | Data subject | Data categories | Notable columns | App. A |
|---|---|---|---|---|---|
| `app_rls_private.context_key` | Signing key(s) for the signed tenant-context GUC | platform | credentials/secrets; operational | `key` | — |
| `app_rls_private.privileged_operations` | Trail of privileged database operations (partition drops, role provisioning, key operations) | platform | free text (may hold health data); operational | `detail` | — |

| Table | Hospital scope | RLS (catalog) | App-level encryption | Retention / deletion today | Export / erasure relevance |
|---|---|---|---|---|---|
| `app_rls_private.context_key` | none (system schema) | No RLS (schema outside `public`; guarded by privileges, see DATABASE_ROLES.md) | the key itself (`key` bytea); a dump contains it (BACKUP_RESTORE_RUNBOOK §1) | Rotation retires a key (`retired_at`); rows kept | Not personal data of a data subject |
| `app_rls_private.privileged_operations` | none (system schema) | No RLS (schema outside `public`; guarded by privileges, see DATABASE_ROLES.md) | none at application level | none — kept indefinitely (trail of privileged operations) | Not personal data of a data subject |

## 4. Data-flow map

### 4.1 Diagram

Solid lines are implemented. Dashed lines are ports with no provider bound today, or paths that answer 501/503.

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    PA["Patient app (React Native / Expo)"]
    WEB["Staff web SPA (doctor and admin)"]
  end
  subgraph API["Backend API (NestJS)"]
    ROUTES["Routes and guards (auth, hospital scope, audit)"]
    JOBS["Scheduled jobs and outbox drain"]
  end
  subgraph Stores["Stores"]
    PG[("PostgreSQL: 141 tables, RLS")]
    OBJ[("Object storage, S3-compatible (files)")]
    RED[("Redis: caches, job queue, rate limits")]
  end
  subgraph Out["Egress"]
    SMTP["SMTP relay (MAILER port)"]
    PUSH["Push provider (PUSH_PROVIDER port)"]
    SMS["SMS provider"]
    AI["AI provider (AI_GATEWAY port)"]
    PROBE["Admin-configured integration probe (HTTP)"]
  end
  subgraph Ops["Operations"]
    LOGS["Logs (pino JSON, PHI-redacted) and /metrics"]
    BK["Backups: pg_dump / WAL (runbook, out of band)"]
    CLAM["ClamAV (malware scan)"]
  end
  PA -->|"HTTPS: account, /me/*, AI chat, coarse location for discovery"| ROUTES
  WEB -->|"HTTPS: clinical and admin data, file uploads, CSV export"| ROUTES
  ROUTES --> PG
  ROUTES -->|"upload, signed download URL (60 s)"| OBJ
  ROUTES --> RED
  JOBS --> PG
  JOBS --> RED
  OBJ --> CLAM
  JOBS -->|"auth, invitation and notification mail"| SMTP
  JOBS -.->|"skipped, no provider"| PUSH
  JOBS -.->|"skipped, no provider"| SMS
  ROUTES -.->|"503 until a provider is bound"| AI
  ROUTES -->|"test-connection"| PROBE
  ROUTES --> LOGS
  PG --> BK
```

### 4.2 Where personal data enters

| Entry point | What enters | Lands in | Evidence |
|---|---|---|---|
| Patient self-registration and login (patient app) | Name, email, phone, password (hashed on arrival), consent timestamps, device/browser, IP | `users`, `user_credentials`, `sessions`, `login_events`, `trusted_devices`, `audit_events` | `backend/src/modules/auth/services/registration.service.ts`, `patient-app/docs/STORE_PRIVACY.md` |
| Patient app account link | A one-time code a clinic issues, redeemed by the signed-in user | `patient_account_link_codes`, `patients.user_id` | `backend/src/modules/patients/controllers/patient-self-link.controller.ts` |
| Patient app reads and writes under `/me/*` | Appointments, chart reads, notification preferences, messages, AI chat, settings | appointment, messaging, AI and settings tables (section 3) | `patient-app/docs/PUBLIC_PROJECTIONS.md` is the app-side catalogue; routes under `backend/src/modules/*/controllers` |
| Patient app discovery search | A coarse (about 1 km) `near=lat,lng` query value; not stored by the app, and the app logger drops query strings | Not persisted by the API as far as the inventory found (to confirm, G-17) | `patient-app/docs/STORE_PRIVACY.md` section 1 |
| Staff web: patient registration and the chart | Demographics, contacts, insurance, allergies, history, vitals, notes, visit records, labs, prescriptions | Patient-chart, record, lab and pharmacy tables | `backend/src/modules/patients`, `medical-records`, `labs`, `pharmacy` |
| Staff web: appointments, queue, waiting room | Patient identity plus visit reason | `appointments`, `queue_entries`, `waiting_room_entries` | `backend/src/modules/appointments` |
| Staff web: file uploads (`POST /files`) | Patient documents, record/lab/message attachments, profile photos, verification documents, branding assets (per-kind MIME and size limits) | `files` row plus the object in storage; scan result recorded | `backend/src/shared/files/file-policy.ts`, `backend/src/modules/files` |
| Staff web: administration | Staff, doctors, roles, rooms, policies, platform settings, integrations | Staff, platform and configuration tables | `backend/src/modules/administration`, `users`, `platform-settings` |
| Staff and patient messaging | Message bodies and attachments | `conversations`, `messages`, `message_attachments` | `backend/src/modules/messaging` |
| Clinician AI assistant, patient AI assistant | Typed prompts (free text), model replies | `ai_conversations`, `ai_messages` | `backend/src/modules/ai` |
| Bootstrap and seeds | First admin account (`bootstrap-admin`), reference data and demo data (`db:seed`, `db:seed:production`, multi-hospital seed). Demo accounts are documented in `backend/docs/LOCAL_DEMO_ACCOUNTS.md` | Identity and reference tables | `backend/src/cli`, `backend/prisma/seed*.ts` |
| Legacy import | **None on `main`.** `legacy_clinical_entries` exists to hold a verbatim copy of legacy rows, empty until an approved import. The import tooling is in a separate unmerged branch | `legacy_clinical_entries` | `backend/prisma/schema/16-legacy-clinical.prisma`, `docs/multi-hospital/LEGACY_IMPORT_VALIDATION.md` |

### 4.3 Where it is stored

| Store | What is in it | Notes | Evidence |
|---|---|---|---|
| PostgreSQL | Everything in section 3 | Prisma 7 with the `pg` driver. RLS with a restrictive signed tenant context on 118 tables; the application role is a non-owner. Encryption at rest of the volume is a deployment matter (G-08) | `backend/prisma/`, `docs/multi-hospital/RLS_DESIGN.md` |
| Object storage (S3-compatible) | The bytes of every uploaded file. `files.storage_key` points at the object | Adapter `S3FileStorage` behind the `FILE_STORAGE` port, configured by `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`. Downloads use a signed URL valid 60 seconds and are refused until the malware scan passes. The adapter sets no server-side-encryption parameter, so encryption at rest is whatever the bucket provides (G-08). AWS S3 itself has not been exercised (`backend/docs/EXTERNAL_INTEGRATIONS.md`) | `backend/src/shared/files/*` |
| Redis (`REDIS_URL`) | (a) Permission cache: a user's capability set, 5 minutes. (b) Cache kernel: notification/message badge counts (60 s) and seed-managed reference data (1 h); free-text search terms are hashed out of keys. (c) The BullMQ job queue. (d) Rate-limit counters per client address | The cache catalogue in `backend/docs/CACHING.md` lists no clinical content. **Job payloads in the queue were not inventoried here** (G-13) | `backend/src/shared/cache`, `shared/authz`, `shared/jobs`, `shared/rate-limit` |
| Browser (staff web) | `localStorage` is used by 42 source files (key families such as `medora.admin.*.v1`, `medora.messaging.v1`, `medora.session`) | Not inventoried key by key; whether any holds PHI is open (G-12) | `grep -rl localStorage frontend/src` |
| Device (patient app) | Refresh token in the OS keychain/keystore (`expo-secure-store`, this-device-only); access token in memory; preferences in a preference store; coarse location kept in memory only | `patient-app/docs/STORE_PRIVACY.md` declares no analytics and no crash-report sink | `patient-app/src/storage/*` |
| Process logs | Request method, route path (no query string), status, timing, correlation id. Bodies are never logged | See section 4.4 | `backend/src/common/logging/*` |

### 4.4 Where it leaves

| Channel | Mechanism and configuration | What it carries | Status today | Evidence |
|---|---|---|---|---|
| Email | `MAILER` port, adapter `SmtpMailer` (nodemailer). Env: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | Authentication mail (verification, reset, invitation) and the notification email channel. Notification text is composed from the outbox payload, which by contract carries identifiers and no clinical content | Real adapter. The relay operator is a processor candidate (G-07) | `backend/src/shared/mail`, `modules/auth/services/auth-mail.service.ts`, `modules/notifications` |
| SMS | No port. Env: `SMS_PROVIDER` (default `stub`), `SMS_API_KEY` | Nothing | Unbound: deliveries are recorded `skipped / no-provider`. Staging refuses a mock provider name | `backend/src/modules/notifications/services/notification-delivery.service.ts` |
| Push | `PUSH_PROVIDER` port, `UnconfiguredPushProvider`. Device tokens in `trusted_devices.push_token` | By contract identifiers only (a lock screen is the least private surface); provider (FCM, APNs or Expo) not chosen | Unbound: `skipped / no-provider` | `backend/src/shared/push/push.types.ts`, `backend/docs/EXTERNAL_INTEGRATIONS.md` |
| AI provider | `AI_GATEWAY` port (only place `AI_API_KEY` is read); env `AI_PROVIDER`, `AI_API_KEY`, `AI_GATEWAY_*` timeouts. With nothing configured every generation answers 503 | Clinician mode: a grounding prompt with the patient's name (not the MRN) and entity identifiers, plus the clinician's typed text and thread history. Patient mode: "general" carries no patient data; "personal", and "unified" when the message asks about the patient's own data, carries a delimited patient-facing data block (appointments, labs, medications, insurance, and so on) plus the typed text. The gateway takes prose only, never a patient id | **No provider bound.** Retention, region and training settings of any future provider are undecided (#73, #142) | `backend/src/shared/ai`, `backend/src/modules/ai/services/ai-prompt.builder.ts`, `patient-ai-prompt.builder.ts` |
| Integration probe | `INTEGRATION_PROBE` port, `HttpIntegrationProbe`, with an SSRF guard | An outbound HTTP request to an admin-configured endpoint (test-connection) | Real adapter; carries no patient data by design | `backend/src/modules/platform-settings/services/ssrf-guard.ts` |
| Exports | `GET /patients/export` streams a CSV of the filtered patient list (PHI-read audited); audit-ledger export (itself audited); report CSV streamed. Excel/PDF report export and `POST /settings/data-export` answer **501** | Patient list fields; audit rows; report data | Partial. Subject-access export is not implemented (#139) | `backend/src/modules/patients/controllers/patient.controller.ts`, `modules/settings/controllers/settings.controller.ts`, `modules/reports`, `modules/audit` |
| Logs | pino JSON on stdout. Request and response bodies are never serialised; the address is written as the route that answered, with platform identifiers only (`loggablePath`), never the path or query string that was sent; `redact.paths` censors credentials, direct identifiers and clinical keys at the root and under `req`, `err`, `user`, `data`; error serialiser emits name, code and stack (not the Prisma message, which can echo a row) | Method, route (`path`), status, timing, correlation id. No IP address, user id or body in the access line | Redaction is best-effort for any object that does reach the logger. Collector, retention and region are deployment facts (G-10) | `backend/src/common/logging/redaction.ts`, `logger.config.ts`, `error-description.ts` |
| AI usage log | A pino line with shape and cost (character counts, duration, outcome, whether a patient was bound); never the text. Carries `AI_LOG_RETENTION_DAYS` (constant 180) as a label for the log pipeline | Not content | The label is not enforced by the application (G-10) | `backend/src/shared/ai/ai-transcript.log.ts`, `modules/ai/services/ai.jobs.ts` |
| Dead letters and metrics | `job_dead_letters.error` stores only a failure classification (class, code, constraint identifiers), never message text; metrics use route patterns, not paths; `/metrics` is gated by `METRICS_TOKEN` | Classification and counters | Implemented | `backend/src/shared/jobs/dead-letter-redaction.ts`, `backend/src/shared/metrics` |
| Backups | Out of band: `pg_dump -Fc` and WAL/PITR per the runbook. The application produces no backup artefact: job `platform-settings.backup-run` is registered but **blocked**, and `backups` is a catalogue with no writing path | The whole database, including `app_rls_private.context_key` (the tenant-context signing secret). Application secrets (`DATA_ENCRYPTION_KEY`, `DATABASE_CONTEXT_KEY`) are not in the dump | Backup storage location, encryption and retention are undecided (G-09) | `docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`, `backend/src/modules/platform-settings/services/platform.jobs.ts` |
| Third-party SDKs in clients | None found. `patient-app/package.json`, `frontend/package.json` and `backend/package.json` list no analytics, crash-reporting or advertising SDK. The patient app talks to one host (the clinic API). The staff SPA error boundary has a comment about a future PHI-free telemetry hook, not a sink | Nothing | App-store listings (Apple, Google) are a separate declaration: `patient-app/docs/STORE_PRIVACY.md` (draft, unsigned) | `patient-app/docs/STORE_PRIVACY.md` |

### 4.5 Existing controls referenced above

| Control | What it does | Evidence |
|---|---|---|
| Tenant isolation | Signed tenant context plus per-table policies; a non-owner runtime role | `docs/multi-hospital/RLS_DESIGN.md`, `RLS_BACKEND_CONTRACT.md`, `DATABASE_ROLES.md` |
| Audit ledger | Append-only `audit_events` (who, what, target, IP, device); PHI reads are audited; the ledger records that data was accessed, not its content | `backend/src/shared/audit`, `docs/multi-hospital/SECURITY_AND_DATA_ISOLATION.md` |
| Break-glass and cross-hospital access | `exceptional_access_grants`, `information_requests`, `patient_access_grants` | `backend/prisma/schema/15-controlled-access.prisma` |
| Soft delete and hard-delete guard | Clinical roots and history cannot be hard-deleted by application scopes (`*_no_hard_delete`) | migration `20261205110100_clinical_hard_delete_guard` |
| Retention framework | Policy table whose destructive actions need a recorded approval; per-subject `legal_holds`; a dry-run evaluator that writes counts only | `backend/prisma/schema/16-retention.prisma`, `backend/src/cli/retention-dry-run.*`, `audit-reports/2026-11-29-database-completion/RETENTION_AND_LEGAL_HOLDS.md`, `docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md` |

## 5. Retention and deletion mechanisms that exist today

| Mechanism | Table(s) | Schedule | Period source |
|---|---|---|---|
| `audit.retention-sweep` (drops whole monthly partitions; paused) | `audit_events` | daily 03:10 UTC | `RETENTION_AUDIT_LOG_DAYS`, engineering default 365, **not an approved period**; drop needs `AUDIT_PARTITION_DROP_ENABLED=true` and an approved `audit_logs` delete policy (ADR-058) |
| `jobs.dead-letter-retention-sweep` | `job_dead_letters` | hourly | `DEAD_LETTER_RETENTION_DAYS`, engineering default 30 (ADR-051) |
| `jobs.schedule-lease-retention-sweep` | `job_schedule_leases` | hourly | constant 7 days (ADR-052) |
| `idempotency.expiry-sweep` | `idempotency_records` | hourly | 24 h window (ADR-014) |
| `patients.link-code-purge` | `patient_account_link_codes` | hourly | expired unused codes: about an hour after expiry; spent codes: kept unless `LINK_CODE_SPENT_RETENTION_DAYS` is set (deliberately unset, #87) |
| `auth.refresh-successor-sweep` | `sessions.successor_token_ct` (column cleared) | every minute | 30 s grace window (ADR-045) |
| `files.orphan-sweep` | object storage plus `files.storage_key` | every 6 h | objects of soft-deleted `files` rows |
| Unlink of a patient account | `ai_conversations` (personal and unified patient threads), `ai_messages` by cascade | on action | rule R-04 as implemented in `patient-account-link.repository.ts` |
| `ai.usage-log-retention` | none (nothing in the platform to purge) | blocked | declared with its reason in `backend/src/modules/ai/services/ai.jobs.ts` |
| `platform-settings.backup-run` | none | blocked | no artefact producer exists |

`retention_policies` carries these 21 categories, all with `action` and `retention_days` NULL and `legal_hold` false: ai_conversations, appointments, audit_logs, backups, clinical_records, domain_events, files, idempotency_records, job_dead_letters, job_schedule_leases, lab_orders, legacy_clinical_provenance, login_events, messages, notifications, otp_codes, prescriptions, reports, sessions, temporary_files, uploaded_documents.

## 6. Gaps for the privacy owner

Each item is something the inventory found that needs a decision or evidence. None is resolved here, and none states what the law requires.

| ID | Gap | What was found | Evidence | Tracked in |
|---|---|---|---|---|
| G-01 | No retention period or action is approved for any data category | `retention_policies` has 21 category rows, every `action` and `retention_days` is NULL, and 97 of 141 tables have no deletion mechanism. Deletion exists only for operational tables (section 5). The audit-partition drop is paused and its 365-day setting is an engineering default. | `backend/prisma/schema/16-retention.prisma`; section 5; `audit-reports/2026-11-29-database-completion/RETENTION_AND_LEGAL_HOLDS.md` section 7; `backend/src/config/env.schema.ts` (Retention block) | #87 |
| G-02 | Patient access/export and erasure have no implementation | There is no subject-access export: `POST /settings/data-export` answers 501, and the patient CSV is a staff list export. There is no erasure or anonymisation path: clinical roots and history cannot be hard-deleted by application scopes, patients and users are soft-deleted, and several child tables cascade from the `patients` row. Whether erasure, restriction or retention prevails for medical records is a legal question. Correction exists for some tables (edits and soft delete) but there is no data-subject request workflow or log. An erasure or a correction must also include the copy of an allergy name in `prescription_safety_warnings.found_against` (section 9). | `backend/src/modules/settings/controllers/settings.controller.ts`; migration `20261205110100_clinical_hard_delete_guard`; foreign-key rules in section 3 (query 4 of section 2) | #139, #87 |
| G-03 | AI provider: no adapter, so nothing leaves today; the data that would leave is not approved | When a provider is bound, clinician prompts (free text), the patient's name, and for the personal and unified patient assistant a patient-facing data block, are sent to it. The provider, its region, retention/training settings and DPA are undecided. `ai_messages` (prompts and replies) is stored indefinitely and is not field-limited; only personal and unified patient threads are deleted on unlink. | `backend/src/shared/ai/unconfigured-ai-gateway.ts`; `backend/src/modules/ai/services/ai-prompt.builder.ts`, `patient-ai-prompt.builder.ts`; `docs/multi-hospital/AI_SAFETY_AND_SECURITY.md`; `docs/multi-hospital/AI_DATA_AND_KNOWLEDGE.md` | #73, #142 |
| G-04 | Free text outside the clinical tables can hold health data | Columns that accept arbitrary text exist in tables that are not themselves classified as clinical: `admin_profiles`, `appointment_reschedule_requests`, `audit_events`, `communication_access_requests`, `conversation_participants`, `conversations`, `doctor_verification_documents`, `doctors`, `domain_events`, `exceptional_access_grants`, `idempotency_records`, `incident_bookmarks`, `information_requests`, `legal_holds`, `notification_deliveries`, `notifications`, `patient_access_grants`, `patient_emergency_contacts`, `platform_admin_grants`, `report_exports`, `satisfaction_surveys`, `saved_reports`, `scheduled_report_runs`, `user_activity_log`. Log redaction (section 4.4) protects log lines, not these database columns. Examples with an obvious health risk: `notifications.body`, `satisfaction_surveys.comment`, `audit_events.summary`/`payload`, `domain_events.payload`, `idempotency_records.response_body` (cached response bodies), `conversations.topic`, `user_activity_log.summary`/`detail`, `exceptional_access_grants.reason`. | Section 3 "Notable columns" and "Data categories"; `backend/src/shared/outbox/outbox.types.ts` (identifiers-only payload is a contract, not a schema check) | — |
| G-05 | Consent and privacy-notice records are minimal | `users.terms_accepted_at` and `users.privacy_accepted_at` are stamped at registration and invitation acceptance, and `user_settings` carries privacy toggles (`privacy_data_sharing`, `privacy_analytics`, `privacy_cookies`, `privacy_ai_data_usage`). There is no versioned consent ledger and no record of which notice text was accepted. The wording of notices, terms and the store declarations is not reviewed (`patient-app/docs/STORE_PRIVACY.md` is a draft, unsigned). Whether the toggles are enforced anywhere was not verified. | `backend/prisma/schema/03-identity.prisma`, `10-communication.prisma`; `backend/src/modules/auth/repositories/identity.repository.ts`; `patient-app/docs/STORE_PRIVACY.md` | — |
| G-06 | Audit ledger: IP, device and actor are kept, drop is paused | `audit_events` holds `actor_id`, `ip_address`, `device`, `session_id`, `summary`, free-JSON `payload`. The drop of old partitions is off by default and needs an approved policy; the period is open. `login_events` (attempted email, IP, device) and `sessions` (IP, device, approximate location) have no deletion job. | `backend/prisma/schema/11-platform.prisma`, `03-identity.prisma`; `backend/src/config/env.schema.ts` (`AUDIT_PARTITION_DROP_ENABLED`) | #87 |
| G-07 | Processors and sub-processors need contracts and a region decision | Candidate processors visible from the code: the SMTP relay operator, the object-storage provider, the Redis/PostgreSQL hosting provider, the backup storage provider, the log collector, and, once bound, the AI, push and SMS providers. No document in the repository names a hosting region, provider, DPA or transfer mechanism. | `backend/docs/EXTERNAL_INTEGRATIONS.md`; `backend/docs/PRODUCTION_SETUP.md`; section 4.4 | #73, #142 |
| G-08 | Encryption at rest is application-level for five columns only | Application-level encryption covers `user_credentials` (TOTP secret, recovery codes), `sessions.successor_token_ct`, `user_integrations.oauth_tokens_enc` (never populated), `platform_integrations.config_enc`. Patient identifiers, clinical text and files are not encrypted by the application. Disk, database, object-store and backup encryption are not established in the repository. Key custody and rotation (`DATA_ENCRYPTION_KEY_PREVIOUS`, `reencrypt-envelopes` CLI) exist for those five columns only. | `backend/src/shared/crypto`, `backend/src/cli/reencrypt-envelopes.ts`, `backend/src/config/env.schema.ts` | — |
| G-09 | Backups are outside the application and have no retention decision | The application takes no backup. Dumps follow the runbook, include the tenant-context signing key, and will contain data that is later soft-deleted or purged. Backup retention, location, encryption and the interaction with erasure are undecided. The scheduled backup job is blocked. | `docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md` sections 1 to 3; `backend/src/modules/platform-settings/services/platform.jobs.ts` | #87 |
| G-10 | Log and metrics pipeline retention and location are deployment facts | The application controls what is written (bodies never, queries dropped, redaction paths), but not where logs go or how long they stay. `AI_LOG_RETENTION_DAYS` (180) is a label on AI usage lines, enforced by nobody in this repository. `backend/docs/EXTERNAL_INTEGRATIONS.md` still says "Monitoring: None", which no longer matches the metrics module. | `backend/src/common/logging`, `backend/src/shared/ai/ai-transcript.log.ts`, `backend/src/shared/metrics` | — |
| G-11 | One table with personal data has no RLS | `doctor_specialties` (staff-subject, App. A "PII") has RLS off and no policy, by the Appendix A "global baseline" design. Confirm this is acceptable for staff data. | `docs/multi-hospital/RLS_DESIGN.md` Appendix A; section 3.4 | — |
| G-12 | Client-side storage of possibly sensitive data is not inventoried | The staff SPA uses browser `localStorage` in 42 files (key families such as `medora.admin.patients.v1`, `medora.messaging.v1`, `medora.session`). Whether any value contains PHI, and how long it persists on shared workstations, was not checked. The patient app keeps its refresh token in the OS keychain and holds coarse location in memory only. | `grep -rl localStorage frontend/src`; `patient-app/src/storage/*` | — |
| G-13 | Redis and queue payloads | Cache contents are catalogued and hold no clinical data, but the contents of BullMQ job payloads and their retention in Redis were not inventoried. Redis persistence settings are a deployment fact. | `backend/docs/CACHING.md`; `backend/src/shared/jobs` | — |
| G-14 | Legacy provenance holds verbatim copies of source rows | `legacy_clinical_entries.original` is meant to hold a verbatim copy of a legacy clinical row. It is empty today and deny-all for the runtime role, but once an import runs it becomes a second copy of clinical data that every retention and erasure decision must include. | `backend/prisma/schema/16-legacy-clinical.prisma`; `docs/multi-hospital/LEGACY_IMPORT_VALIDATION.md` | — |
| G-15 | Roles, lawful bases, DPIA and international transfers cannot be determined from the code | Controller/processor roles per hospital, lawful basis per purpose, the need for a DPIA or equivalent, transfer mechanisms, and which jurisdiction's medical-records rules apply per hospital are legal and organisational decisions. The multi-hospital model means different hospitals may have different answers. | `docs/multi-hospital/OWNER_DECISIONS.md`; `audit-reports/2026-11-29-database-completion/RETENTION_AND_LEGAL_HOLDS.md` section 6 | #148 |
| G-16 | Patient-visible clinical results are undecided | Issue #88 tracks ADR-031 (results release), which is still *Proposed*. No release state exists on `lab_results`, `lab_orders`, `medical_records` or `prescriptions`. Until the owner decides the release rule, the RA-031.1 scope (allergies, medications, immunisations, visit notes), the backfill of existing results and the accountable clinician, patients get no clinical content. The database enforces this (#84, migration `20261208100000`). The decision also determines what a patient data export (#139) may contain. | `docs/DECISIONS.md` ADR-031; `backend/prisma/schema/09-labs-pharmacy.prisma` | #88, #84, #139 |
| G-17 | Location data from the patient app | Coarse location is sent as a query value to the discovery search. The patient-app declaration says the server computes distances; whether the API ever logs or persists the value, and whether an intermediary (proxy, collector) records query strings, was not verified for the backend or the deployment. | `patient-app/docs/STORE_PRIVACY.md` section 1; `backend/src/common/logging/redaction.ts` (`loggablePath`) | — |
| G-18 | Documentation drift noticed (reported, not fixed) | `RLS_DESIGN.md` section 3 still says "128 tables" and the Appendix A header says "132 tables"; the catalog has 139 `public` tables and Appendix A lists 138. `EXTERNAL_INTEGRATIONS.md` still says "Monitoring: None". `RETENTION_AND_LEGAL_HOLDS.md` section 4 still says per-record holds do not exist, but `legal_holds` is in the schema. | `docs/multi-hospital/RLS_DESIGN.md`; `backend/docs/EXTERNAL_INTEGRATIONS.md`; `audit-reports/2026-11-29-database-completion/RETENTION_AND_LEGAL_HOLDS.md` | — |

## 7. What this inventory does not claim

- It is not a record of processing activities, and it assigns no purposes, lawful bases or roles.
- It does not show that any control is sufficient; it states what the code does and where a control is absent or undecided.
- It reflects the schema and code at the commit above. It does not cover the deployed environment, data already in any environment, or provider contracts.
- No retention period, legal requirement or provider choice in this document is a recommendation. The numbers that appear (365, 30, 7 days, 24 h, 60 s) are existing engineering defaults in the code, quoted so they can be reviewed.

## 8. Cross-checks performed

- **Catalog vs inventory:** 141 catalog tables, 141 inventory rows, none missing in either direction.
- **RLS vs Appendix A** (`docs/multi-hospital/RLS_DESIGN.md`): Appendix A lists 138 tables; 1 catalog `public` table(s) missing from it (`_prisma_migrations`), 0 listed there but absent from the catalog. Reading Appendix A's "Policy" column as "RLS on and at least one permissive policy" (its own stated definition), 0 table(s) disagree with the catalog. `legacy_clinical_entries` is "No" there and has RLS on with only the restrictive gate, which is consistent.
- **Hospital ownership:** 44 tables have a `hospital_id` column in the catalog.
- **Sensitivity labels:** the "Data categories" column was derived independently of Appendix A's sensitivity label; where they differ (for example a table Appendix A calls PHI that this document lists as operational), the stricter reading was kept and the table was flagged health-adjacent. The owner should treat Appendix A as the controlling label until reviewed.
- **Not performed:** any query that reads row values; any run against a production or shared database.

## 9. What changed since this was generated (checked at `604032df`, 2026-12-31)

The queries of section 2 were run again on a clean installation. Sections 1 to 8 above still describe `3a7f22a7`; where they
differ, this table is right.

| Item | Sections 1 to 8 | At `604032df` |
|---|---|---|
| Tables in `public` | 139 | 139, the same tables |
| Tables in `app_rls_private` | 2 | 3. New: `iana_timezone_cache` (`name`, `verified_at`), a list of valid time zone names. No personal data |
| Tables with RLS on | 118 | 134 |
| Tables without RLS | 21 | 5: `_conventions_reference`, `_prisma_migrations`, `departments`, `document_templates`, `insurance_providers`. None is about a person |
| Tables with a direct `hospital_id` | 44 | 48 |
| Columns encrypted by the application | 5 | 5, the same columns. A sixth since #410, see below |
| `retention_policies` with an action or a period | 0 of 21 | 0 of 21 |
| Policies on the conversation tables | as in section 3 | More: rules for a patient's conversation with the care team (`20261231060000`, `20261231090500`, #203) |

**`patient_insurance.policy_number` (#410).** Migration `20261231090200` adds `policy_number_enc` (AES-256-GCM envelope, bound
to the row and the patient) and `policy_number_hash` (keyed digest, for the duplicate check). This is the sixth column of G-08
and of section 1. **Rows that existed before stay in plain text until an operator has run `npm run insurance:encrypt`**
(`backend/docs/PRODUCTION_SETUP.md` §2.2); no environment is recorded as done. Backups made before that keep the plain number.
The provider, the plan and the validity date stay plain.

**`prescription_safety_warnings.found_against` (`20261231110100`, #477).** A copy, made at the signature, of names from this
hospital's allergy list that the check could not match, and of the names and numbers of current medicines. Allergies from a
legacy record or a visit record are counted, not named. Correcting or removing the allergy entry does not change the copy.
Subject: patient. Health/clinical (special category), PHI. RLS: as the other rows of a prescription, which follow it. Kept as
long as the prescription. Export: in scope (#139). Erasure: only together with the prescription; no application path erases it
today. If the request that signed carried an `Idempotency-Key`, the answer is also in `idempotency_records` until the hourly
sweep after 24 hours.

**Clinical history and clinical rows (`20261231110400`).** Each of these tables has one policy more than section 3 says.

| Rule for every application scope | Tables |
|---|---|
| An entry is added and never changed (`<table>_no_update`) | `record_versions`, `record_timeline_events`, `lab_timeline_events`, `prescription_timeline_events`, `prescription_history_entries`, `appointment_events` |
| A row is retired and never hard-deleted (`<table>_no_hard_delete`, as `20261205110100` does for the clinical roots) | `patient_notes`, `patient_allergies`, `patient_medications`, `patient_medical_history`, `patient_vital_signs`, `patient_clinical_alerts`, `patient_documents`, `patient_studies`, `hospital_medical_record_conditions`, `record_notes`, `record_allergies`, `record_medications`, `record_attachments`, `lab_attachments`, `prescription_notes` |

**What one hospital decides about a patient (`20261231100000`, `20261231100100`).**

| Table | Now |
|---|---|
| `hospital_patient_states` (new, `public`) | Status and risk level of a patient at one hospital. Subject: patient. Health/clinical (special category), PHI. RLS: own hospital or `system`. Kept as long as its record. Export: in scope (#139). Erasure: goes with `hospital_medical_records` |
| `patients` | `status` and `risk_level` hold the value from before and are not used |
| `hospital_medical_records` | `deleted_at`: this hospital removed the patient from its list |
| `patient_chronic_conditions` | Not used. Kept, readable by `system` only, until the owner decides on its removal |
| `conversations` | `staff_hospital_id`: the hospital of a conversation between colleagues. Only its current staff take part |

**`message_revisions` (new, `public`, `20261231110300`).** The text a message had before an edit, with the time and the author of
the edit: one row per edit. Texts that were replaced before the migration are not recovered. Subjects: patient and staff.
Health/clinical (special category), free text, PHI. RLS: the author adds a row while they may edit the message; no scope of the
application reads, changes or deletes one, `system` included. Kept as long as the message, in the category `messages` of
`retention_policies`. No application path exports or erases it; it goes with the message. FK: `replaced_by`→users (set null).

So `public` has 141 tables now, 136 of them with RLS on and 51 with a direct `hospital_id`.

So **G-11 no longer applies**: `doctor_specialties` has RLS now. The other gaps were not reviewed again here. The draft requirements
matrix is [REQUIREMENTS_MATRIX.md](REQUIREMENTS_MATRIX.md).
