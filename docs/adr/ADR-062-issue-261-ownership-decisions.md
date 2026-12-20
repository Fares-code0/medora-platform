# ADR-062 — Platform and hospital ownership of administration data (Issue #261)

**Status:** Accepted — owner decision, 2026-12-19 (D-261-01 to D-261-07).  
**Date:** 2026-12-19  
**Owner source:** the Product Owner's decision set for Issue #261, given in the working conversation on 2026-12-19.  
**Issue:** [#261](https://github.com/Fares-code0/medora-platform/issues/261). It answers [#265](https://github.com/Fares-code0/medora-platform/issues/265) Q2 and the `staff_members` and working-week questions raised in #261.  
**Builds on:** [ADR-061 §10](ADR-061-owner-product-and-operational-decisions.md#10-hospital-operational-data-scope--d-02--issue-56-2026-12-10) (D-02: hospital-owned operational data; Platform Admin reads, audited, and does not write).  
**Decision register:** [docs/DECISIONS.md](../DECISIONS.md).

## 1. How to read this ADR

Two kinds of statement are kept apart:

- **Owner decision (§2).** These are the Product Owner's words in meaning. Only the owner may change them.
- **Engineering notes (§3 to §9).** These say how each decision maps onto the existing Medora model, what already satisfies it, what was changed, and what is blocked. They are not owner decisions and may be revised by engineering review.

This ADR records decisions; it does not authorise merging, deployment, or any work outside Database and Backend.

## 2. Owner decisions

**D-261-01 — Announcements.** Hospital-owned. Each hospital controls its own announcements. Preserve existing announcement functionality and lifecycle unless a specific change is required by this ownership decision. Enforce hospital-level data isolation.

**D-261-02 — Policies.** Hospital-owned. Each hospital manages its own policies. Preserve the existing Publish / Revise / Retire lifecycle and historical update behaviour, and the existing Last Updated behaviour. Hospital policies must not override platform-level security, privacy, or mandatory system rules.

**D-261-03 — Document templates.** Platform-wide. Templates are centrally managed and shared across hospitals. No hospital-owned template management and no independent hospital template catalogues. Preserve existing template functionality and historical document integrity. Retain versioning where the existing architecture supports it; do not invent a new versioning workflow without confirming it is required.

**D-261-04 — Insurance.** Insurance data is platform-wide; hospital-specific coverage and contracts remain hospital-owned. Keep separate: (1) insurance companies, (2) insurance plans, (3) hospital-specific coverage, (4) hospital-specific insurance contracts. Do not duplicate platform insurance entities per hospital. Preserve existing billing, claims, and insurance workflows.

**D-261-05 — Staff members.** Staff identity is platform-wide; hospital affiliation details are hospital-specific. Separate: (1) global staff identity, (2) hospital membership / affiliation, (3) hospital-specific employment information, (4) hospital-specific role and permissions. A staff member may have affiliations with multiple hospitals if the existing domain model supports it. Removing a hospital affiliation must not automatically delete the global staff identity. Do not expose staff information across hospitals without explicit authorisation. Do not weaken existing RBAC or permission boundaries.

**D-261-06 — Default working week.** Keep the existing platform-wide default working week and allow hospital-specific overrides. Overrides must not modify or overwrite the platform defaults. Preserve existing scheduling behaviour (enabled/disabled days, working hours, break configuration). No new scheduling features and no changes to scheduling rules without approval.

**D-261-07 — Deletion and name reuse.** Keep the existing deletion rules and name-reuse rules. No change to deletion behaviour or name-uniqueness policy is authorised under #261: no change to soft/hard delete, retention, uniqueness constraints, or historical reference handling, unless required to preserve an existing rule during an approved change. If an implementation conflicts with existing deletion or name-reuse behaviour, stop and report.

## 3. Ownership matrix (engineering mapping)

| Concept | Owner | Table(s) | Write path today | Isolation mechanism |
| --- | --- | --- | --- | --- |
| Announcements | Hospital (D-261-01) | `announcements` | `/administration/announcements` | See §5.1 |
| Policies | Hospital (D-261-02) | `policies` | `/administration/policies` | See §5.2 |
| Document templates | Platform (D-261-03) | `document_templates` | `/administration/document-templates`, Platform Admin only | Platform-tier routes; Hospital Admins 403 |
| Insurance companies | Platform (D-261-04) | `insurance_providers` | `POST/PATCH /insurance-providers`, Platform Admin only (`requirePlatform`) | Backend tier; no RLS (global table) |
| Insurance plans | Platform (D-261-04) | none (a plan is `plan_code` + `plan_name` on a coverage row) | — | — |
| Hospital coverage | Hospital (D-261-04) | `hospital_insurance_coverage` (`hospital_id NOT NULL`) | `/hospitals/:hospitalId/insurance-coverage` | Read and remove `requireHospital`; create and update `requireHospitalAdminOf` (§8a); hospital RLS policy |
| Hospital insurance contracts | Hospital (D-261-04) | none exists | — | — |
| Staff identity | Platform (D-261-05) | `staff_members` | `/administration/staff`, platform-tier | Hospital Admins 403 |
| Staff affiliation | Hospital (D-261-05) | `hospital_staff_affiliations` | `/hospitals/:hospitalId/staff-affiliations` | `@HospitalScope` + `requireHospital`; hospital RLS policy |
| Staff role and permissions | Hospital (D-261-05) | `hospital_role_assignments` | staffing and admin routes | Hospital RLS policy; one active assignment per user |
| Default working week | Platform (D-261-06) | `clinic_working_days` (`hospital_id IS NULL`) | `PUT /administration/working-days` by a Platform Admin | #376 |
| Working-week override | Hospital (D-261-06) | `clinic_working_days` (`hospital_id` set) | `PUT /administration/working-days` by a Hospital Admin | #376 |

## 4. Decisions already satisfied by the existing model (no schema or behaviour change)

### 4.1 D-261-03 — document templates

- **Platform-wide:** `document_templates` has no `hospital_id`, and its `/administration/document-templates` routes are platform-tier. A Hospital Admin is refused with 403 (`administration-cross-hospital.e2e-spec`).
- **Versioning:** the existing architecture has none for templates, so none is introduced.
- **Historical documents:** no document row references a template, so there is nothing to preserve beyond the template rows themselves. They are soft-deleted, unchanged.
- **Search:** the administration search lists template names to every scoped administrator, as "platform content every administrator reads" (`search.service.ts`). That is unchanged and consistent with D-261-03.

### 4.2 D-261-04 — insurance

- **Companies:** `insurance_providers` is the single platform catalogue. Only a Platform Admin writes it (`InsuranceAdminService.createProvider` / `updateProvider` → `requirePlatform`). Providers are deactivated, never deleted.
- **Plans:** plans have no separate entity. A plan is identified by `plan_code` and `plan_name` on a coverage row. Nothing is duplicated per hospital.
- **Coverage:** `hospital_insurance_coverage` is keyed by `hospital_id NOT NULL`, isolated by `requireHospital` in the service and by its hospital RLS policy. Its unique key `(hospital_id, provider_id, plan_code)` is already per hospital.
- **Contracts:** no contract entity exists. None is created (no new features).
- **Open question (§8, Q-3):** a Platform Admin may still *write* a hospital's coverage (`ADM-03`). ADR-061 §10 (D-02) says read does not imply write for hospital-owned records, but D-261-04 says to preserve existing insurance workflows. Changing it is left to the owner.

### 4.3 D-261-05 — staff

- **Identity:** `staff_members` is the global identity. Its routes are platform-tier, so a Hospital Admin cannot list or edit staff identities.
- **Affiliation:** `hospital_staff_affiliations` is per hospital, under `@HospitalScope` with `requireHospital` and hospital RLS.
- **Roles and permissions:** these live in `hospital_role_assignments` per hospital. `staff_members.permissions` is a display list only; no authorisation reads it.
- **Ending an affiliation:** sets `ended_at` and revokes the role assignments derived from it (`hospital-staffing.repository.ts`). It never deletes or edits `staff_members`.
- **Multiple affiliations:** the existing model allows one active affiliation per staff member (`hospital_staff_affiliations_one_active_per_staff_key`). "If supported by the existing domain model": it is not, and nothing changes.
- **Cross-hospital exposure:**
  - the administration search confines staff to the Hospital Admin's hospital (`hospitalAffiliations.some`);
  - shift writes require an active affiliation at the caller's hospital (#376).
- **Open question (§8, Q-4):** hospital-specific *employment information* (department, presence status, working hours, title, the display permission list) still sits on the global `staff_members` row. Separating it means moving columns to the affiliation and deciding which hospital each existing value belongs to. That is a data transformation that #17 forbids inferring.

### 4.4 D-261-06 — working week

Implemented in **#376** (`20261218110000_clinic_working_days_hospital_ownership`):

- **Default week:** the existing rows stay the platform-wide default (`hospital_id IS NULL`, still one row per day).
- **Hospital overrides:** each hospital saves its own seven rows, unique on `(hospital_id, day)`. A hospital without an override reads the default.
- **Isolation:** RLS lets a hospital read its own week and the default, and write only its own. A hospital save never touches the default rows.
- **Platform Admin:** keeps reading and saving the default only.
- **Rules preserved:** day, open, start/end time (start before end) and break label are unchanged.

## 5. Decisions requiring change

### 5.1 D-261-01 — announcements (implemented on branch `claude/issue-261-owner-decisions`)

- **Database:** migration `20261219100000_announcements_hospital_ownership`.
  - **Column:** a nullable `hospital_id` (FK `hospitals`, `ON DELETE RESTRICT`). No backfill and no inference (#17).
  - **Indexes:** none changed. `announcements` has no unique key, so D-261-07 is not engaged.
  - **Guard:** the reassignment trigger.
  - **RLS:** the rooms shape plus `signed_tenant_context`.
- **Backend:** the four `/administration/announcements` routes follow the D-02 pattern (`HospitalOperationalAccess`), like rooms, resources and shifts.
  - A Hospital Admin lists and writes its own hospital's announcements; the hospital comes from its server-side assignment.
  - A Platform Admin lists every hospital's (audited, narrowed by `?hospitalId=`) and is refused writes.
  - Another hospital's or a hospital-less announcement answers exactly as an unknown id.
  - The administration search confines announcements to the Hospital Admin's hospital.
- **Lifecycle preserved:** create, edit (title, body, priority, pinned, archived, expiry), the active list's expiry and archive filter, `includeExpired`, the soft delete, and the response shape.
- **Consequences:**
  - A Platform Admin can no longer create, edit or delete announcements (D-02, ADR-061 §10).
  - Existing hospital-less announcements stay readable by a Platform Admin and are hidden from Hospital Admins until they are assigned under #17.

### 5.2 D-261-02 — policies (implemented on branch `claude/issue-261-owner-decisions`)

- **The conflict that was stopped and reported:** `policies` was unique on `(title, version)` across the whole platform (`policies_title_version_key`). Under hospital ownership, keeping that key as it was would have meant:
  - Hospital B could not publish a policy whose title and version Hospital A had used. Every policy starts at version 1, so in practice B could not reuse any title A had published.
  - B's failed attempt would reveal that another hospital had a policy with that title.

  Making the key per hospital is a uniqueness change, which D-261-07 does not authorise by itself. It was therefore stopped and put to the owner (§8, Q-1).
- **Owner answer (2026-12-19):** per hospital. Recorded here as an owner decision supplementing D-261-07 for this table only.
- **Database:** migration `20261219110000_policies_hospital_ownership`.
  - **Column:** a nullable `hospital_id` (FK `hospitals`, `ON DELETE RESTRICT`). No backfill and no inference (#17).
  - **Uniqueness:** `policies_title_version_key` keeps its name and rule for the existing hospital-less rows, `UNIQUE (title, version) WHERE hospital_id IS NULL`. A hospital's rows get `policies_hospital_title_version_key`, `UNIQUE (hospital_id, title, version) WHERE hospital_id IS NOT NULL`. Neither is partial on `deleted_at`: a retired (soft-deleted) policy still holds its key, exactly as before.
  - **Guard:** the reassignment trigger.
  - **RLS:** the rooms shape plus `signed_tenant_context`.
- **Backend:** the four `/administration/policies` routes and the administration search follow the same pattern as announcements (§5.1).
- **Lifecycle preserved:**
  - **Publish:** a new policy starts at version 1, and a client cannot choose the version.
  - **Revise:** each edit bumps the version server-side, and `updatedAt` (Last Updated) is stamped by the server.
  - **Retire:** a soft delete.
  - The response shape is unchanged.
- **Platform rules unaffected:** "Hospital policies must not override platform rules" holds. `policies` rows are informational documents that no authorisation, privacy, or system rule reads. Platform rules are resolved by `PolicyService` from configuration and platform-settings overrides, and it never reads the `policies` table.
- **Consequences:**
  - A Platform Admin can no longer publish, revise or retire policies (D-02).
  - Existing hospital-less policies stay readable by a Platform Admin and are hidden from Hospital Admins until assigned under #17.
- **Not changed:** a duplicate `(title, version)` within one hospital still answers 500, as a platform-wide duplicate did before. `createPolicy` / `updatePolicy` have never mapped the unique violation to 409. This is reported separately and left unchanged (§9a).

## 6. Tenant-isolation and integrity requirements (for every hospital-owned table here)

1. **Hospital from the server:** the hospital comes from the caller's server-side assignment. A client-supplied `hospitalId` only narrows a Platform Admin's read; it never selects a write target or widens a read.
2. **Uniform not-found:** another hospital's row and a hospital-less legacy row answer exactly as an unknown id (404, same body), and the row is untouched.
3. **Platform Admin:** reads are audited (`hospital.operations_view`, metadata only); writes answer 403.
4. **Database:** RLS with the restrictive `signed_tenant_context`. Hospital scope sees only its own rows. An assigned `hospital_id` never changes, and a legacy row gains one only with an `ownership_assignments` evidence row.
5. **Existing rows:** never assigned by inference (#17). Never hard-deleted to make a change fit.
6. **Deletion and uniqueness:** unchanged (D-261-07). Where an index must change to express ownership, stop and ask.

## 7. Excluded scope

- Frontend and patient app.
- Insurance contracts and plan entities (none exist).
- Template versioning.
- Multiple active staff affiliations.
- Moving staff employment fields: decided by the owner on 2026-12-20 (§8a, Q-4) but stopped on a conflict with the existing data and model; not implemented.
- Any change to deletion, retention or uniqueness rules.
- Backfill of legacy rows (#17).
- Database-level write restriction on the platform catalogues `insurance_providers` and `document_templates`. The backend tier enforces them today; database enforcement is audit item G-7a, which is not decided.

## 8. Owner approval required

- **Q-1 (D-261-02 × D-261-07): answered 2026-12-19: per hospital.** Hospital rows are unique per hospital, and existing hospital-less rows keep the platform-wide rule (§5.2).
- **Q-2 (D-261-07, retrospective): answered 2026-12-20: confirmed (§8a).** #375 changes `holidays_name_date_key` from platform-wide `(name, date)` to the same rule per hospital, plus the original rule for hospital-less rows. Soft-deleted holidays still hold their key. Confirm this counts as preserving the existing rule within the approved ownership change, or revise #375.
- **Q-3 (D-261-04): answered 2026-12-20: refused (§8a).** Should a Platform Admin keep writing a hospital's insurance coverage (current `ADM-03` behaviour), or be refused as D-02 requires for hospital-owned records?
- **Q-4 (D-261-05): answered 2026-12-20: move them (§8a); stopped on a conflict, not implemented.** Move hospital-specific employment information (department, presence status, working hours, title, display permissions) from `staff_members` to the hospital affiliation? It needs a per-row ownership decision for existing data.

## 8a. Owner decisions, 2026-12-20

Recorded as given by the owner, final and authorised for #261.

1. **Rooms, name reuse:** keep the current rule. A deleted room's name cannot be reused (`rooms_hospital_name_key` and `rooms_legacy_name_key` stay as they are, not partial on `deleted_at`). No change to deletion or name-reuse behaviour. This settles #261's "rooms unique index decision" as no change.
2. **Insurance coverage (Q-3):** only the Hospital Admin of the hospital creates or updates that hospital's coverage. A Platform Admin manages the shared provider catalogue, not hospital coverage, and is refused creation and updates with 403. Reads and removal are unchanged (the decision does not cover removal): a Platform Admin and the hospital's own Hospital Admin may read or remove a coverage row.
3. **Staff employment details (Q-4):** move department, job title, working hours, presence status and display permissions to `hospital_staff_affiliations`, keeping the global identity in `staff_members`. **Not implemented:** this conflicts with the existing data and model (reported to the owner 2026-12-20). The existing `department_id` points at the global `departments` catalogue, while an affiliation's department is a `hospital_departments` row. The only link between them, `hospital_departments.catalogue_department_id`, is optional and not unique per hospital, so a staff member's department can match no, one or several departments at the affiliated hospital. A staff member's values can't be assigned to an affiliation without inferring ownership: a staff member may have no affiliation, or only ended ones. Removing the columns from `staff_members` would be destructive, and `/administration/staff` reads and writes them.
4. **Legacy holidays:** existing holidays with no `hospital_id` stay visible only to Platform Admins (a Platform Admin's unfiltered list). They are not assigned to any hospital without verified ownership evidence (#17), and the records are kept. A Hospital Admin sees and writes only its own hospital's holidays; a Platform Admin reads across hospitals (audited) and never writes (D-02).
5. **Holiday uniqueness (Q-2):** confirmed as `(hospital_id, name, date)`, as #375 built it. Different hospitals may record the same holiday name and date; a duplicate within one hospital is refused (409). Hospital-less rows keep `(name, date)`.
6. **Duplicate policy:** a duplicate `(hospital_id, title, version)` answers 409 Conflict, not 500 (resolves §9a).

## 9. Validation

Each hospital-owned change carries:

- a database spec run as a provisioned runtime role under signed contexts;
- an API spec covering own-hospital access, cross-hospital 404, client-supplied hospital ignored, Platform Admin audited read and refused write, unscoped administrator and doctor refused, and legacy-row behaviour;
- regression of the existing suites.

All of it runs on the disposable PostgreSQL 19 database (port 5433).

## 9a. Reported, not changed

- **Duplicate policy error (fixed by owner decision 2026-12-20, §8a item 6):** a duplicate policy `(title, version)` answered 500, not 409. This is the case before and after #261. The rooms, holidays and shifts services map the same unique violation to 409; the policy service never did. Fixing it is a small backend change, left for separate approval.

## 10. Implementation references

- #375: holidays, database (D-02).
- #376: shifts and working week (D-02, D-261-06).
- #377: this ADR, announcements (D-261-01) and policies (D-261-02).
- Branch `claude/issue-261-final-decisions`: §8a items 2, 4, 5 and 6 (holidays backend scoping, coverage writes, duplicate policy 409).
