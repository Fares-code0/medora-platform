# ADR-053 — Global Hospital Policy, and Row-Level Security on the remaining tables

- **Status:** Accepted (owner decisions D1 and D9, 2026-12). Registered in `docs/DECISIONS.md` by the lead.
- **Date:** 2026-12-06
- **Migrations:** `20261206100000_global_hospital_policy`, `20261206101000_remaining_rls`,
  `20261206102000_reports_bookmarks_backups_rls`
- **Pre-apply check:** `backend/prisma/roles/ghp-preapply-check.sql`
- **Rollbacks:** `backend/prisma/rollbacks/20261206100000_global_hospital_policy.down.sql`,
  `backend/prisma/rollbacks/20261206101000_remaining_rls.down.sql`,
  `backend/prisma/rollbacks/20261206102000_reports_bookmarks_backups_rls.down.sql`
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
platform data: `backups`, `incident_bookmarks`, `saved_reports`, `scheduled_reports` and `scheduled_report_runs`
are now covered (section 5); `doctor_specialties` (a join of the global doctor directory to the specialty
catalogue, no hospital or patient column) remains without a policy, with `doctors` and `specialties`.

### 5. Reports, incident bookmarks and backups (owner decisions, 2026-12-06)

`20261206102000_reports_bookmarks_backups_rls`. No hospital column exists on these tables; "the correct hospital"
is the hospital the owner is staff of (`app_rls.identity_staff_of_hospital`, any doctor employment, staff
affiliation or hospital-admin assignment) when the context is `hospital` scope, and the platform administrator
themselves in `platform` scope. Role-based access is the database copy of the API's permission
(`app_rls.holds_permission_ctx`: role grants plus user overrides; the API's locks, ceilings and standing only
narrow further).

| Table | Rule |
|---|---|
| `saved_reports`, `scheduled_reports` | owner only, `appointments.manageOwn` (the `ReportsController` permission), hospital/platform scope; `system` for background work |
| `scheduled_report_runs` | read as the parent report's owner; write `system` only (no application path writes runs yet) |
| `report_exports` | existing "via files" hospital policy, plus a RESTRICTIVE owner boundary (requester, same permission; `system`) |
| `incident_bookmarks` | owner only, `logs.view` (the `IncidentBookmarkController` permission), hospital/platform scope; `system` |
| `backups` | `system`, or `platform` scope for a user with an ACTIVE `platform_admin_grants` row; never a hospital scope or a Hospital Admin |

Incident participants: the schema has no incident-participant model (a bookmark has `owner_id` and a free-text
`incident_ref`). None was invented: bookmarks are owner-only until the owner defines who a participant is.
Backups reuse the existing model: `/platform-settings/*` requires `settings.manageSystem` (admin role only), and
platform scope itself requires an active, audited platform administrator grant (OD-07); the database re-checks
that grant.

## Blocked — owner input needed

1. **Laboratory, pharmacy and nurse at the database.** Which clinical tables may each read/write in `hospital`
   scope (today the API's `PatientScopeService` refuses all non-doctors, the database admits them)? Needed: a
   per-role × per-table read/write list. Until then they are unchanged, except lab orders, their children and
   lab-attachment files: since `20261231090000_lab_order_isolation` only doctor and laboratory accounts reach
   them, the categories that may hold `labs.review`.
2. **Hospital-filtered read of `doctors` and `staff_members`.** Should a hospital scope see only doctors/staff
   affiliated with it? Today a Hospital Admin affiliates staff from a shared pool, a patient books any
   hospital's doctor, and nested reads (appointments → doctor) assume the row is visible. Needed: who may see an
   unaffiliated doctor/staff row, per scope.
3. **Hospital-scope access without a user id**, and a patient's own booking (which runs in `hospital` scope with
   the patient's user id): treated as today (not restricted by the clinical-actor rule). Needed: confirmation.
4. **(Decided 2026-12-06, see section 5.)** Per-user report tables, bookmarks and backups are now confined. Still
   open: the retention of scheduled-report runs, and the future report scheduler/exporter must run under
   `runAsSystem` (nothing in the application reads or writes them outside a request today).
5. **Exceptional access by a Hospital Admin** (exposure matrix Q5) and the category-unlimited database read under
   a grant (D2): break-glass workstream; documented, not changed.

## Consequences

- A bug in a non-clinical service running under a receptionist's or administrator's hospital scope can no
  longer read or change clinical content; a hospital cannot configure its way past the platform baseline.
- A platform-matrix grant outside a category's ceiling is still accepted by `PUT /roles/matrix` (inert, as
  before); it is no longer copied into new custom roles.
- Rollback restores the previous behaviour exactly (rollback files above); the application changes are correct
  with or without the migrations.

## Rationale

Every hospital shares one mandatory minimum baseline; a hospital may be stricter, never weaker. A database rule
is the last line of defence when a service, a query or SQL run as the runtime role is wrong, so each rule the API
already enforces has a database copy that a test proves with a restricted role, not by reading policy text.
Tenant isolation is mandatory, and neither a Hospital Admin nor a Platform Admin acquires clinical access by
being an administrator. Ambiguous tables stay restrictive (deny) rather than guessing an ownership rule.

## Scope

In: the category ceilings and platform-only capabilities for roles, the clinical-actor rule on the clinical
content tables, RLS on the eight D9 tables, and the six report/bookmark/backup tables (section 5).
Out: laboratory/pharmacy/nurse table lists, hospital-filtered `doctors`/`staff_members`, incident participants,
FORCE ROW LEVEL SECURITY, exceptional access (break-glass workstream), the report exporter/scheduler itself.

## Implementation status

Implemented on branch `claude/global-hospital-policy-rls` (PR #196), verified on disposable databases only:
migrations `20261206100000`, `20261206101000`, `20261206102000` with down files; restricted-runtime-role tests in
`backend/test/global-hospital-policy-rls.e2e-spec.ts` (cross-hospital denial, owner-only bookmarks and reports,
backups closed to every hospital user and open to an active platform operator); `schedule-lease.e2e-spec.ts`
updated to the approved state (RLS enabled, `system` policy). Tenant-owned table audit: every table with a
`hospital_id` or `patient_id` column has RLS and a permissive policy except `legacy_clinical_entries` (deny-all by
design); no table uses FORCE (RLS_DESIGN.md Appendix A). Not complete: see Outstanding owner decisions. The
rls-inventory, rls-proposal, rls-runtime-role and rls-patient-clinical-files specs run against `medora_test` and
are run centrally.

## Security implications

- A Hospital Admin can no longer read or write `backups`, other users' bookmarks or reports, or any clinical
  content; platform scope without an active grant also reads no backup.
- The database role-check for reports and bookmarks is a floor, not the API's full check: a role holding the
  permission but failing the API's standing rule is stopped by the API, not by RLS.
- `system` scope sees all rows of these tables; callers of `runAsSystem` are reviewed in
  `tenant-scope-callsites.spec.ts`. This migration adds none.
- Rolling back `20261206102000` re-opens all six tables to any SQL run as the runtime role (down file warns).

## Outstanding owner decisions

1. Who is an "incident participant" (needs a model before a bookmark can be shared).
2. Retention of scheduled-report runs and of report exports.
3. FORCE ROW LEVEL SECURITY on the owner role (would subject migrations/seeds to policies).
4. Items 1 to 3 and 5 of "Blocked" above.
5. Whether a hospital-scope user without a hospital employment/affiliation record may keep own saved reports
   (today: no).

## Production rollout pending

**Yes.** Nothing here is deployed. The migrations have run only on disposable databases. Production rollout needs
the pre-apply check (`ghp-preapply-check.sql`), the runtime role provisioned, and the application changes released
with the migrations.
