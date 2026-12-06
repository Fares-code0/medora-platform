# DEC-000: Product-Owner Decisions

## DEC-001: AI provider and data boundaries
- **Related:** WF-05, JRN-101, JRN-102
- **Why:** AI normal generation is unavailable until a provider adapter and key exist.
- **Code:** No provider is configured; 503 is returned.
- **Unclear:** Provider, hosting region, retention, logging, consent and model behavior.
- **Possible options:** Approved managed provider, self-hosted provider, no public AI.
- **Blocks:** implementation and production claims.

## DEC-002: AI emergency escalation
- **Related:** WF-06
- **Why:** Red flags produce only deterministic advice.
- **Code:** Patient AI persists escalated text; no clinical human dispatch exists.
- **Unclear:** What should happen after red flag detection, location data use, emergency calling or staff notification.
- **Possible options:** Local advice only, optional clinician review, configured emergency call integration.
- **Blocks:** clinical safety and UX acceptance.

## DEC-003: Patient clinical record visibility
- **Related:** WF-07, JRN-101
- **Why:** Route comments state the patient does not see prescriptions, visit summaries, documents, allergies, conditions or history.
- **Code:** Only health status/test/insurance/link surfaces are defined.
- **Unclear:** Whether that is final policy or temporary UI absence.
- **Possible options:** Read-only summaries, full records, role/hospital-specific access.
- **Blocks:** patient journey and prescription implementation.

## DEC-004: Prescription draft cancellation
- **Related:** WF-08, BR-000
- **Why:** Draft → discontinued is contradicted in schema and service.
- **Code:** Machine blocks draft discontinuation; trigger/ADR may permit it.
- **Unclear:** Whether abandoned drafts need an explicit cancelled status or simply remain drafts.
- **Possible options:** Remove contradictory transition; add signed cancellation metadata; retain abandon behavior.
- **Blocks:** DB migration, UI and consistency.

## DEC-005: Reschedule approval semantics
- **Related:** WF-04
- **Why:** Patient reschedule requests require staff approval and a 48-hour expiry.
- **Code:** Approved/rejected/withdrawn/superseded state is implemented.
- **Unclear:** Who approves, when a rejection requires a reason, and how patient sees replacement time.
- **Possible options:** Doctor approval, reception approval, approval only within active same-hospital employment.
- **Blocks:** final operational policy but documentation can describe current behavior.

## DEC-006: Appointment confirmation policy
- **Related:** WF-04
- **Why:** Patient self-booking creates pending; doctor/staff confirm.
- **Code:** Pending and confirmation transitions exist.
- **Unclear:** Is confirmation mandatory for every hospital/department, or could future sites auto-confirm.
- **Possible options:** Always pending, auto-confirm, department-specific policy.
- **Blocks:** owner configuration and SLA expectations.

## DEC-007: Appointment cancellation windows
- **Related:** WF-04
- **Why:** Current policy cancels only before start and has no clinical cancellation window.
- **Code:** Exact status/startsAt checks.
- **Unclear:** Whether cancellation cutoff differs by specialty/hospital.
- **Possible options:** Per-hospital or per-visit-type deadline, no-show or fee policy.
- **Blocks:** final policy documentation.

## DEC-008: Lab result patient disclosure
- **Related:** WF-11
- **Why:** Patient app exposes test status, not result.
- **Code:** ADR-031 remains open.
- **Unclear:** Whether/when patients may view result content or critical findings.
- **Possible options:** Status only, released result, doctor-mediated release.
- **Blocks:** complete patient lab workflow.

## DEC-009: Custom roles
- **Related:** JRN-104/105/106
- **Why:** Backend can create hospital-scoped custom roles by copying a base role bundle and can resolve individual overrides, but the fixed five-role matrix cannot edit custom role grants; invitations do not accept custom role codes and the web SPA rejects unsupported role codes.
- **Code:** `POST /roles` copies an eligible base role's grants; user-specific overrides are platform-scoped and still capped by base-category policy. The client has no custom-role workspace. Evidence: `backend/src/modules/users/services/roles.service.ts:270-346,377-436`; `backend/src/modules/users/controllers/roles.controller.ts:119-139`; `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/admin/access/CreateRoleDialog.tsx:129-132`.
- **Unclear:** Are custom roles intentionally backend permission overlays only, or should they support account invitation, role-wide permission editing, authentication onboarding and a dashboard?
- **Possible options:** Keep limited hospital-scoped overlays; add lifecycle and workspace support; disable custom-role creation until client support exists.
- **Blocks:** Complete custom-role onboarding and usability. Current limitations can be documented without choosing an option.

## DEC-010: Hospital Admin and Platform Admin hierarchy
- **Related:** JRN-103, GAP-011, GAP-022
- **Why:** Both levels use the same `admin` authentication role but have different explicit scope records and route tiers.
- **Code:** Platform Admin has an explicit grant and organization-wide administrative scope; Hospital Admin has one hospital assignment. Platform scope is required by default unless a route opts into hospital scope. Hospital Admin can manage local department configuration and staffing, but cannot use platform-tier account, invite, doctor-verification, role-matrix or administrator-assignment routes. Appointment oversight is a hospital operation and explicitly refuses Platform Admin. Evidence: `backend/src/shared/authz/admin-scope.service.ts:1-29`; `backend/src/shared/authz/authorization.guard.ts:154-169`; `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-151`; `backend/src/modules/appointments/services/appointment-oversight.service.ts:96-108`.
- **Unclear:** Is the current boundary intended? Should Hospital Admin be able to invite or suspend local staff, change local authentication roles, verify doctors, or export local audit logs? Should a generic “System Administrator” be a product term for Platform Admin?
- **Possible options:** Keep current explicit platform/hospital scope split; add selected hospital-tier routes; introduce a new role only if the product owner explicitly wants one.
- **Blocks:** Policy changes and complete scope-specific admin UX. Existing backend behavior is documentable.

## DEC-015: Department-level access boundary
- **Related:** GAP-021, JRN-103, JRN-102
- **Why:** Staff and doctor employment records can reference a hospital department, but the authorization model exposes platform/hospital scope rather than department scope; no department administrator or manager membership was found.
- **Code:** Hospital/department membership references and same-hospital relation constraints exist. No general `DepartmentScope` decorator or department-role assignment was found. Evidence: `backend/prisma/schema/14-multihospital.prisma:4-86`; `backend/src/shared/authz/authz.decorators.ts:80-96`; `backend/src/shared/authz/hospital-context.service.ts:35-92`.
- **Unclear:** Should any staff member be restricted to records, appointments, or administrative configuration for their department rather than the whole hospital? Is a department head intended to have access authority?
- **Possible options:** Keep department as organizational metadata only; define an explicit department membership/scope model and list the affected resources.
- **Blocks:** Any implementation claim or future implementation of department-level restrictions; does not block documentation of current hospital scope.

## DEC-016: Hospital Admin staff lifecycle authority
- **Related:** GAP-022, JRN-103
- **Why:** Hospital Admin can begin/end local doctor employment and staff affiliation, but account invitation, account active-state changes, user-role changes and doctor verification are platform-tier.
- **Code:** Hospital staffing routes explicitly separate `@HospitalScope()` from `@PlatformScope()`. The administrator invitation controller and platform-user controller have no `@HospitalScope()`, so guard policy is platform-tier by default. Evidence: `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-151`; `backend/src/modules/auth/controllers/admin-invitation.controller.ts:46-63`; `backend/src/modules/users/controllers/platform-user.controller.ts:60-125`; `backend/src/modules/doctors/controllers/admin-doctor.controller.ts:45-169`.
- **Unclear:** Should Hospital Admin provision invitations for local reception/lab/pharmacy staff, reactivate accounts, or perform local doctor verification? If permitted, which operations affect global accounts versus only one hospital affiliation?
- **Possible options:** Preserve current split; add specifically hospital-scoped invitation or local account operations while retaining global account controls at platform level.
- **Blocks:** No current behavior description; blocks a product change to local staff lifecycle.

## DEC-017: Cross-hospital administration versus clinical access
- **Related:** GAP-011, JRN-103
- **Why:** Platform scope is cross-hospital for organizational administration, but intentionally has no standing patient/clinical-data access. Hospital Admin is limited to one hospital and receives a masked patient directory.
- **Code:** Runtime policy strips standing PHI capabilities from all admins; patient directory returns no records for Platform Admin and hospital-scoped masked results for Hospital Admin. Evidence: `backend/src/shared/authz/authz-policy.ts:29-42,105-115`; `backend/src/modules/patients/services/patient.service.ts:675-700`.
- **Unclear:** Is no standing clinical access for Platform Admin final policy? Is the current exceptional-access workflow the only approved route to any clinical data?
- **Possible options:** Keep organizational/clinical separation and exceptional access; make a narrowly scoped, audited exception only after explicit clinical/privacy approval.
- **Blocks:** Any proposed expansion of Platform Admin access to patient or clinical content.

## DEC-011: Account suspension and reactivation
- **Related:** JRN-102/JRN-103
- **Why:** Account, verification, employment and affiliation have independent states.
- **Code:** Separate services and statuses.
- **Unclear:** What suspended doctor may access and whether reactivation revives sessions/affiliations.
- **Possible options:** Deny all, retain read-only, role-specific retention.
- **Blocks:** lifecycle policy.

## DEC-012: Notification delivery channels
- **Related:** WF-09
- **Why:** In-app/email paths exist; SMS and push are not complete.
- **Code:** SMS stub and push comments.
- **Unclear:** Which events require push/SMS/email and retry/SLA.
- **Possible options:** In-app only, email mandatory, provider-backed push/SMS.
- **Blocks:** deployment and patient expectations.

## DEC-013: Emergency call/contact configuration
- **Related:** WF-06
- **Why:** Emergency call UI uses configuration/service.
- **Code:** Local guidance and dial actions; no global dispatch.
- **Unclear:** Country-specific numbers, on-call clinic, international behavior.
- **Possible options:** Device emergency call, configured service number, app/operator.
- **Blocks:** production emergency behavior.

## DEC-014: Patient account data export/deletion
- **Related:** JRN-101
- **Why:** Privacy UI and backend data-export/retention features may differ.
- **Code:** `/me/data-export` exists; account closure behavior must be verified.
- **Unclear:** Erasure vs retention, grace period, legal hold, hospital-owned records.
- **Possible options:** Request-only, immediate export, retention-preserving closure.
- **Blocks:** privacy and lifecycle implementation.
