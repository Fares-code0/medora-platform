# ADR-053 — Global Hospital Policy, and Row-Level Security on the remaining tables

- **Status:** Accepted (owner decisions D1 and D9, 2026-12). Registered in `docs/DECISIONS.md` by the lead.
- **Date:** 2026-12-06
- **Migrations:** `20261206100000_global_hospital_policy`, `20261206101000_remaining_rls`
- **Pre-apply check:** `backend/prisma/roles/ghp-preapply-check.sql`
- **Rollbacks:** `backend/prisma/rollbacks/20261206100000_global_hospital_policy.down.sql`,
  `backend/prisma/rollbacks/20261206101000_remaining_rls.down.sql`
- **Builds on:** ADR-042 (multi-hospital tenancy), ADR-047 (hospital-scoped authorization), the signed tenant
  context of `20261205190000`–`20261205194000`, `CLINICAL_EXPOSURE_MATRIX.md` (2026-11-30).

## Context

Every hospital must run on one security baseline. Before this ADR the baseline existed in the API
(`backend/src/shared/authz/authz-policy.ts`: category ceilings, "no standing PHI for `admin`", "platform
administration only for `admin`"), and in the permission matrix locks (`permission-catalogue.ts`), but the
database knew none of it:

- a custom role (hospital-scoped, `roles.hospital_id`) could be given any permission at the database; only the
  resolver's ceiling made the extra grant inert;
- in `hospital` scope the database could not tell a doctor from a receptionist or a Hospital Admin: all three
  read and wrote every own-hospital clinical row (`CLINICAL_EXPOSURE_MATRIX.md` §5 D1, Q6);
- eight tables holding identity, credential or platform-operations data had no Row-Level Security at all
  (`job_dead_letters`, `job_schedule_leases`, `platform_integrations`, `platform_settings`, `admin_profiles`,
  `doctor_verification_documents`, `doctors`, `staff_members`).

No new role hierarchy is introduced; the existing roles (`admin`, `doctor`, `reception`, `laboratory`,
`pharmacy`, `nurse`, `patient`) and the ADR-042/047 scopes (`system`, `platform`, `hospital`, `patient`,
`self`) are kept.

## Decision

### 1. One policy representation, enforced in the resolver and in the database

| Rule | API (unchanged) | Database (new) |
|---|---|---|
| Category ceiling per role | `CEILING` in `authz-policy.ts`, applied last by `PermissionResolver` | `app_rls.permission_ceiling(category)`; a trigger refuses a custom-role grant outside the base category's ceiling, in every scope |
| Custom roles derive from a staff/clinical role, never `admin`/`patient` | `RolesService.createRole` | trigger on `roles`: base must be a system `doctor`/`nurse`/`reception`/`laboratory`/`pharmacy`; the base cannot be changed |
| Platform-only capabilities (`roles.manage`, `settings.manageSystem`, `integrations.manage`) | matrix locks (409), `ADMIN_ONLY` ceiling | `app_rls.platform_only_permissions()`; trigger refuses them on any non-admin system role |
| System roles and per-user overrides are platform configuration | routes without `@HospitalScope` | existing policies: `system`/`platform` writes only (`20261205120000`) — re-verified by test |
| Administrators hold no standing clinical access | `ADMIN_DENIED_PHI`, `PatientScopeService` | **clinical-actor restriction** (below) |

`authz-policy.ceiling-parity.spec.ts` fails when the SQL ceiling and `CEILING` drift; the e2e spec compares
the live function too. A ceiling change is a new migration redefining the function.

The triggers act only on roles Row-Level Security binds (the runtime role); the owner (migrations, seeds,
fixtures) is exempt exactly as it is from every policy. `POST /roles` now copies only the base role's grants
that lie inside the ceiling (a platform-matrix grant outside it was inert anyway), so it can never trip the
trigger.

**Hospital-specific configuration can only restrict.** A hospital (Hospital Admin, `hospital` scope) can create
custom roles for its own hospital and grant them a subset of the base category's ceiling; it cannot write
system roles, other hospitals' roles, or `user_permissions`. **There is no per-hospital settings table**
(verified: no `*setting*`/`*config*`/`*policy*` column outside `platform_settings` / `platform_integrations`), so
nothing else exists to cap. `user_permissions` overrides are written only by the platform; an override
outside the ceiling is stored but inert (tested contract `roles-permissions.e2e-spec.ts`), unchanged.

### 2. Clinical content needs a clinical actor (database)

`app_rls.non_clinical_actor_ctx(scope, user)` (SECURITY DEFINER, reads `users`/`roles` only, context passed as
InitPlans) is true when a `hospital`-scope statement acts for an `admin` or `reception` account (or a custom
role derived from either). Restrictive policies on 28 clinical-content tables (12 roots: `medical_records`,
`patient_allergies`, `patient_clinical_alerts`, `patient_documents`, `patient_medical_history`,
`patient_medications`, `patient_notes`, `patient_studies`, `patient_vital_signs`,
`hospital_medical_record_conditions`, `lab_orders`, `prescriptions`; 16 children of `medical_records`,
`lab_orders`, `prescriptions`) then allow:

- **read** only through the existing controlled-access path (`has_controlled_access_ctx`, same arguments as
  the permissive read policy; children: through the parent row, whose restriction applies);
- **no write** at all.

Unchanged: doctors; `system` and `patient` scope; `platform` scope (already saw no clinical row); appointments,
`hospital_medical_records`, `patients`, queue and waiting room (the non-clinical reception/admin flows). The
Hospital Admin's EXCEPTIONAL-access read (Q5 of the exposure matrix) keeps working exactly as before — the
semantics of controlled access belong to the break-glass workstream and are not changed here.

Composition with category-scoped break-glass (`20261206161000`, review G-M2): when
`app_rls.has_controlled_category_access_ctx` exists as `20261206100000` runs, the exceptional-access branch of
each `<t>_clinical_actor_read` policy is built with it (`medical_records`→records, `lab_orders`→labs,
`prescriptions`→prescriptions, `patient_allergies`→allergies; other roots deny by default; children follow their
parent), and the migration asserts no `_clinical_actor_` policy keeps the uncategorised helper. Either deploy order
gives the same result: admin and reception read clinical rows only through exceptional access.

### 3. Row-Level Security on the remaining tables (D9)

| Table | Class | Read | Write |
|---|---|---|---|
| `job_dead_letters`, `job_schedule_leases` | Internal/system | `system` | `system` |
| `platform_integrations` | Internal/system | `system`, `platform` | `system`, `platform` |
| `platform_settings` | Internal/system | any verified context | `system`, `platform` |
| `admin_profiles` | Global/reference | `system`, `platform`, own row | `system`, `platform` |
| `doctor_verification_documents` | Global/reference | `system`, `platform`, the doctor's own | same |
| `doctors` | Global/reference | any verified context | INSERT/DELETE `system`/`platform`; UPDATE `system`/`platform` or own row (`user_id` cannot be re-pointed); outside `system`/`platform` a trigger keeps `verified_by` and `practice_status` fixed and lets `verification_status`/`verified_at` only step down to `pending`/NULL (review G-M1) |
| `staff_members` | Global/reference | any verified context | `system`, `platform` |

"Any verified context" is the existing `roles_read` rule: a verified scope or a verified user id. No context and
any forged context see nothing. `doctors`' UPDATE `USING` equals its read rule on purpose: `SELECT … FOR NO KEY
UPDATE` (the schedule lock of booking, reassignment and time-off, in any scope) needs it; what can be *written*
is the `WITH CHECK`. Every table gets the `signed_tenant_context` restrictive policy.

Background work uses an explicit signed `system` scope, never "no context": the dead-letter and schedule-lease
stores run every statement under `runAsSystem`, and the three platform-settings readers that run outside a
request (policy source, clinic timezone, availability timezone) do too. All readers and writers were checked
against the routes that reach them: platform-settings, integrations, dead-letter and admin-doctor routes have
no `@HospitalScope`, so only a Platform Admin (`platform` scope) reaches them.

### 4. Classification of every other table without a permissive policy

Reference/catalogue data (no tenant data; no change): `_conventions_reference`, `ai_prompt_templates`,
`announcements`, `chronic_conditions`, `clinic_working_days`, `departments`, `document_templates`,
`drug_interactions`, `holidays`, `icd_codes`, `insurance_providers`, `lab_analyte_specs`, `lab_test_catalogue`,
`medication_monographs`, `medication_strengths`, `medications`, `policies`, `specialties`, `visit_types`.
`legacy_clinical_entries`: RLS with no permissive policy (owner only, `20261205145000`), unchanged. Per-user or
platform data that is not hospital data, left for a follow-up (see Blocked): `backups`, `incident_bookmarks`,
`saved_reports`, `scheduled_reports`, `scheduled_report_runs`, `doctor_specialties`.

## Blocked — owner input needed

1. **Laboratory, pharmacy and nurse at the database.** Which clinical tables may each read/write in `hospital`
   scope (today the API's `PatientScopeService` refuses all non-doctors, the database admits them)? Needed: a
   per-role × per-table read/write list. Until then they are unchanged.
2. **Hospital-filtered read of `doctors` and `staff_members`.** Should a hospital scope see only doctors/staff
   affiliated with it? Today a Hospital Admin affiliates staff from a shared pool, a patient books any
   hospital's doctor, and nested reads (appointments → doctor) assume the row is visible. Needed: who may see an
   unaffiliated doctor/staff row, per scope.
3. **Hospital-scope access without a user id**, and a patient's own booking (which runs in `hospital` scope with
   the patient's user id): treated as today (not restricted by the clinical-actor rule). Needed: confirmation.
4. **Per-user report tables** (`saved_reports`, `scheduled_reports`, `scheduled_report_runs`,
   `incident_bookmarks`) and `backups`: owner-only/self policies need the report scheduler moved to
   `runAsSystem`; needed: confirmation that these are user-private and the retention of their runs.
5. **Exceptional access by a Hospital Admin** (exposure matrix Q5) and the category-unlimited database read under
   a grant (D2): break-glass workstream; documented, not changed.

## Consequences

- A bug in a non-clinical service running under a receptionist's or administrator's hospital scope can no
  longer read or change clinical content; a hospital cannot configure its way past the platform baseline.
- A platform-matrix grant outside a category's ceiling is still accepted by `PUT /roles/matrix` (inert, as
  before); it is no longer copied into new custom roles.
- Rollback restores the previous behaviour exactly (rollback files above); the application changes are correct
  with or without the migrations.
