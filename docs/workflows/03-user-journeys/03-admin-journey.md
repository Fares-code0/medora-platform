# JRN-103: Administrator Journey — Platform and Hospital Scopes

## 1. Purpose and scope

This journey documents two distinct operational paths for the same `admin` authentication role:

- **Platform Admin:** explicit platform grant; cross-hospital organizational administration.
- **Hospital Admin:** exactly one active hospital-admin assignment; administration confined to that hospital.

They share a login mechanism, web shell, and route tree. They do **not** share the same backend authority. `none` is a fail-closed unmapped scope, not a third administrative level. Neither Admin has standing clinical/PHI access.

**Status:** Backend scope enforcement and many administrative APIs are implemented. The shared frontend shell is not fully scope-aware; some visible routes can fail with 403. End-to-end screen coverage varies between live and mock adapters.

## 2. Identity and access boundaries

| Concept | Actual behavior |
|---|---|
| Authentication role | Both scopes authenticate as `admin`. There is no separate `system_admin` or `hospital_admin` sign-in role. |
| Platform scope | Requires an active explicit platform grant. Allows supported organization-wide operations, but not standing PHI. |
| Hospital scope | Requires exactly one active hospital `admin` assignment. Requests are restricted to that hospital; no hospital picker/switch grants another hospital. |
| Route tier | Admin routes default to platform tier. Hospital Admin reaches only endpoints explicitly marked `@HospitalScope()` and still subject to service hospital checks. |
| Clinical data | Admin runtime policy strips standing PHI capabilities, including records, prescriptions, lab review, identity reveal and AI. Exceptional access is separate. |
| Departments | Department configuration is an administrative resource at hospital scope, but there is no general department-level authorization or department-admin role. |

Evidence: `backend/src/shared/authz/admin-scope.service.ts:1-29`; `authorization.guard.ts:154-169`; `authz-policy.ts:29-42,105-115`; `backend/prisma/schema/15-controlled-access.prisma:111-134`; [authority matrix](../01-administrative-hierarchy.md#administrative-authority-matrix).

## 3. Preconditions and entry conditions

- Admin account is provisioned/bootstrapped or invited by a platform-authorized administrator; the invitation/activation lifecycle includes MFA setup, and Admin login requires OTP.
- Session resolution must identify exactly one valid positive scope. Missing, ambiguous, inactive, or conflicting assignments fail closed.
- The web client provides one `/admin` shell and route tree; it does not select a separate Platform or Hospital Admin UI.
- Every action remains subject to backend permission, scope, capability, and resource checks.

## 4. Stage 1 — Admin invitation, activation, and login

```mermaid
flowchart TD
  Start[Platform Admin provisions or invites admin] --> Invite[Create supported invitation]
  Invite --> Accepted{Token valid and unused?}
  Accepted -->|No| Refuse[Reject invitation]
  Accepted -->|Yes| Activate[Accept and enroll MFA]
  Activate --> Login[Submit credentials]
  Login --> Otp[Complete required OTP]
  Otp --> Scope{Resolve exactly one admin scope}
  Scope -->|Platform grant| Platform[Platform Admin session]
  Scope -->|One hospital assignment| Hospital[Hospital Admin session]
  Scope -->|None or ambiguous| Denied[Fail closed]
  Platform --> End[Enter shared /admin shell]
  Hospital --> End
  Refuse --> EndDenied[No admin session]
  Denied --> EndDenied
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Platform Admin | Platform scope, `roles.manage`; supported target role | Create Admin invitation | Stores invitation for an allowed admin role | No invitation | Pending invitation | `roles.manage`; route is platform-tier by default | Admin invitation flow | `POST /auth/admin-invitations` | Hospital Admin denied; unsupported role/duplicate invite | IMPLEMENTED backend |
| 2 | Invitee | Invitation token valid | Accept invitation and complete activation/MFA setup | Consumes invite; configures account and required second factor | Invited | Active Admin identity | One-time invitation token | `/accept-invitation` and activation/OTP screens | `/auth/admin-invitations/accept`, `/activate`; `AdminInvitationService` | Invalid/expired/used token, MFA setup failure | IMPLEMENTED |
| 3 | Admin | Credentials and second factor available | Login and submit OTP | Issues session and resolves admin scope from explicit grants/assignments | Unauthenticated | Platform, Hospital, or denied `none` | Authentication + MFA + unambiguous scope | Login / OTP; shared `/admin` shell | `/auth/login`, `/auth/otp/verify`, `/auth/session`; `AdminScopeService` | Invalid credentials, OTP failure, no/ambiguous scope | IMPLEMENTED |

## 5. Stage 2A — Platform Admin path

```mermaid
flowchart TD
  Start[Platform Admin enters shared shell] --> Select{Choose organizational operation}
  Select -->|Hospital| Hospital[Create/update/status across hospitals]
  Select -->|Accounts| Accounts[Invite, change role, or active status]
  Select -->|Doctor governance| Doctor[Review verification or manage Doctor account]
  Select -->|Permissions/settings/audit| PlatformOps[Manage global matrix, platform settings, or audit export]
  Hospital --> Check{Platform scope and capability valid?}
  Accounts --> Check
  Doctor --> Check
  PlatformOps --> Check
  Check -->|No| Denied[Return 403/validation/conflict]
  Check -->|Yes| Persist[Persist organization-level operation]
  Persist --> Clinical{Request clinical or patient data?}
  Clinical -->|Yes| NoPhi[Standing PHI access denied]
  Clinical -->|No| End[Show result]
  Denied --> End
  NoPhi --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Platform Admin | `platform` scope; `settings.manageSystem` | Create/update hospital or its status | Allows supported cross-hospital organizational operation | Existing organization | Hospital updated | `@PlatformScope()` | Admin hospital/clinic pages | `POST/PATCH /hospitals`, `/hospitals/:id/status` | Missing capability, invalid state/input | IMPLEMENTED backend; UI varies |
| 2 | Platform Admin | `platform` scope; user target eligible | Invite supported staff/Admin; change account role or active status | Creates invite or updates account-level status/role; may invalidate sessions | Existing user or no invited user | Account/role/invitation changed | `roles.manage`; platform-tier route | Admin users/invitations | `POST /auth/admin-invitations`; `PATCH /admin/users/:id` | Invalid role, account state, target mismatch; Hospital Admin forbidden | IMPLEMENTED backend |
| 3 | Platform Admin | Doctor record and review prerequisites | Verify/reject/request documents or suspend/reactivate | Applies platform Doctor lifecycle operation | Current verification/employment/account state | Updated Doctor state | `doctors.verify` / `doctors.manage`; default platform tier | Admin Doctors | `/doctors/:doctorId/{verify,reject,request-documents,suspend,reactivate}` | Invalid verification/document state, inactive target | IMPLEMENTED backend; UI varies |
| 4 | Platform Admin | Platform scope; authorized selected hospital or global target | Configure hospital departments/clinic/location, manage global role matrix, platform settings, or export audit | Persists allowed organizational changes; route/service scope may further constrain selected hospital | Existing configuration | Updated config/matrix/audit export | Route-specific platform/hospital scope and capability | Shared Admin settings/roles/logs | `/hospitals/:id/departments*`; `/roles/matrix`; platform-settings; audit export | Wrong scope, lock/ceiling, invalid target | IMPLEMENTED backend; UI mixed |
| 5 | Platform Admin | No standing PHI grant exists | Open clinical record or patient identity | Runtime policy strips admin clinical permissions; some hospital operations explicitly reject platform scope | Admin session | Denied or exceptional-access path only | No standing `records.view`, `prescriptions.create`, `labs.review`, reveal or `ai.use` | Shared shell may expose links | `authz-policy.ts`; clinical service checks | 403/404 or controlled-access policy denial | Denial IMPLEMENTED |

Platform Admin can manage organizational entities across hospitals but has no general Patient directory result and no standing clinical access. Appointment oversight is explicitly a hospital operation and rejects the platform tenant. See [authority matrix](../01-administrative-hierarchy.md#administrative-authority-matrix).

## 6. Stage 2B — Hospital Admin path

```mermaid
flowchart TD
  Start[Hospital Admin enters shared shell] --> Context[Resolve assigned hospital]
  Context --> Valid{Exactly one active hospital scope?}
  Valid -->|No| Denied[Fail closed]
  Valid -->|Yes| Select{Choose local operation}
  Select -->|Departments/config| Configure[Manage own hospital configuration]
  Select -->|Staff| Staffing[Start/end local affiliation or Doctor employment]
  Select -->|Operations| Local[View masked patient directory or local appointments]
  Select -->|Account/global admin| PlatformRoute[Attempt platform-tier operation]
  Configure --> Check{Hospital ID and route tier match?}
  Staffing --> Check
  Local --> Check
  PlatformRoute --> Forbidden[403: platform-tier route]
  Check -->|No| Forbidden
  Check -->|Yes| Persist[Persist or return own-hospital result]
  Persist --> End[Show scoped result]
  Denied --> End
  Forbidden --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Hospital Admin | One active admin assignment | Open own hospital configuration | Resolves hospital scope; reads/configures permitted departments, clinics, locations within same hospital | Admin session | Scoped configuration | `settings.manageSystem` plus `@HospitalScope()` and service `requireHospital` | Admin clinic/departments/settings | `/hospitals/:hospitalId/departments`, clinics/locations | Wrong hospital ID, inactive/missing scope, no capability | IMPLEMENTED backend; UI mixed |
| 2 | Hospital Admin | Staff/Doctor user exists; assigned hospital in scope | Start/end local staff affiliation or Doctor employment | Adds/ends local standing; does not invite user or change global account status/auth role | No/current local affiliation | Active or ended affiliation/employment | `roles.manage` or `doctors.manage` + `@HospitalScope()` | Admin staffing screens | `/hospitals/:hospitalId/staff-affiliations`; `/doctor-employments` and end routes | Wrong hospital, duplicate/invalid standing | IMPLEMENTED backend |
| 3 | Hospital Admin | `patients.view` and assigned hospital | View patient directory or appointment oversight | Returns masked hospital directory; permits local appointment oversight | No selected row | Hospital-scoped masked rows/appointments | Hospital-scope route and operational capability | Admin Patients/Appointments | `GET /patients`; `/admin/appointments/*` | Platform-only route, wrong hospital, PHI not granted | IMPLEMENTED backend; UI varies |
| 4 | Hospital Admin | Wants to invite user, change global role/status, verify Doctor, edit global matrix, or administer another hospital | Open shared link or call endpoint | Backend rejects platform-tier operation; UI may still expose shared navigation | Hospital Admin session | No account/global state change | Platform tier required; `@PlatformScope()` or default platform tier | Shared `/admin` route tree | Admin invitation, `/admin/users`, Doctor verification, `/roles/matrix` | 403; shared screen visibility is not authorization | Denial IMPLEMENTED |

Ending a local affiliation is not equivalent to deactivating a global user account. Hospital Admin cannot create staff account invitations or globally suspend/reactivate the identity through platform-user routes. This is a documented product boundary, not a derived policy recommendation. See [implementation gaps](../08-implementation-gaps.md) and DEC-016.

## 7. Stage 3 — Role/custom-role management and authority check

```mermaid
flowchart TD
  Start[Admin opens Access or Roles] --> Scope{Admin scope}
  Scope -->|Platform| Matrix[Read/edit five-role global matrix or user override]
  Scope -->|Hospital| Custom[Create/list custom role for own hospital]
  Scope -->|None| Denied[403]
  Matrix --> Lock{Capability inside role ceiling and unlocked?}
  Lock -->|No| Refuse[Reject grant]
  Lock -->|Yes| ReResolve[Persist; new session resolves effective grants]
  Custom --> Base[Copy eligible base-role grants]
  Base --> Assign{Account assignment supported?}
  Assign -->|No| Limitation[No invitation/workspace for custom role]
  Assign -->|Existing account + platform admin| Assigned[Assign existing user if same-hospital check passes]
  ReResolve --> End[Effective access remains server-capped]
  Refuse --> End
  Limitation --> End
  Assigned --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Platform Admin | Platform scope and `roles.manage` | Read/edit global five-role matrix or per-user overrides | Stores permitted grants; server locks/ceilings remain authoritative | Current grant set | New grant set/version; effective token changes on next issue | `@PlatformScope()` | Roles/access settings | `/roles/matrix`; `/users/:userId/permissions` | Hospital Admin forbidden; locked/out-of-ceiling capability rejected | IMPLEMENTED backend; UI partial |
| 2 | Hospital Admin or Platform Admin | Hospital scope for selected hospital | Create/list custom hospital role from eligible base | Creates scoped role copying base permissions | No custom role | Custom role row and copied grants | `@HospitalScope()`; role policy | Create Role dialog/list | `POST /roles`; `RolesService` | Invalid base, wrong hospital; no role-wide grant editor | PARTIALLY_IMPLEMENTED |
| 3 | Platform Admin | Existing account and custom role at same hospital | Assign custom role to existing account | Role can resolve server-side up to base category ceiling | Existing standard role | Custom-role backend principal | Platform-tier user update; same-hospital constraints | User administration | `PATCH /admin/users/:userId` | No invitation flow; app rejects unsupported role code | PARTIALLY_IMPLEMENTED; no client workspace |

Custom role backend creation is not a complete user-facing role lifecycle: there is no custom-role invitation, role-wide permission editor, or web/mobile workspace. See [custom-role policy](../01-roles-and-permissions.md#custom-roles).

## 8. Stage 4 — Audit and operational oversight

| Operation | Platform Admin | Hospital Admin | Backend evidence / failure |
|---|---|---|---|
| View audit events | Allowed across hospitals | Allowed, filtered to own hospital | `GET /audit-events` uses hospital scope; repository applies platform/no-filter or hospital filter. Scope mismatch denied. |
| Export audit events | Allowed, platform-tier | Denied | Export route has no hospital-scope opt-in and guard defaults admin routes to platform tier. |
| Appointment oversight | Denied by service despite platform reach | Allowed, own hospital | Controller is hospital-tier; `AppointmentOversightService` requires hospital tenant. |
| Patient directory | No results for platform scope | Masked, assigned hospital only | `PatientService` intentionally distinguishes the two admin contexts. |
| Communications content | Not a standing clinical-content grant; exceptional workflow is separate | Same restriction | Metadata/flags are distinct from content access; audit and elevated controls apply. |

Evidence: `backend/src/modules/audit/controllers/audit.controller.ts:35-82`; `audit-query.service.ts`; `backend/src/modules/appointments/controllers/admin-appointment.controller.ts:68-118`; `appointment-oversight.service.ts:96-108`; `backend/src/modules/patients/services/patient.service.ts:675-700`; `backend/src/shared/authz/authz-policy.ts:29-42,105-115`.

## 9. Stage 5 — Session, scope changes, and failure handling

```mermaid
flowchart TD
  Start[Admin session active] --> Request[Call admin endpoint]
  Request --> Recheck{Current account, scope, permission valid?}
  Recheck -->|Yes| Tier{Route tier matches scope?}
  Recheck -->|No| Revoke[401 or fail closed]
  Tier -->|Yes| Resource{Hospital/resource service check passes?}
  Tier -->|No| Denied[403]
  Resource -->|No| Conceal[403 or concealed 404]
  Resource -->|Yes| Result[Return scoped result]
  Revoke --> End[Refresh or re-authenticate]
  Denied --> End
  Conceal --> End
  Result --> End
```

Account, role, permission or admin-scope changes can invalidate/revoke sessions; the next authentication/refresh resolves the current state. An existing screen does not preserve prior authority. A scope mismatch, non-positive `none` result, or resource outside the assigned hospital fails closed.

## 10. Screen inventory and navigation

- Shared web root: `/admin`, with overview, clinic, doctors, patients, appointments, communications, logs, reports, staff, departments, settings and role surfaces where configured.
- Same route tree and navigation for both scopes; no separate Platform Admin/Hospital Admin dashboard was found.
- No admin mobile workspace.
- Visible links or controls can still call routes the current scope cannot use.

Evidence: `frontend/src/app/router/index.tsx:444-464`; `frontend/src/features/admin/routes.tsx:95-365`; backend scope enforcement cited above; [screen inventory](../05-screen-inventory.md).

## 11. End states and implementation status

| Workflow | Status | What is implemented / where it stops |
|---|---|---|
| Admin invitation/MFA/login/scope resolution | IMPLEMENTED | Scope remains shared role, explicit DB-backed grant/assignment, and fail-closed ambiguity. |
| Platform organizational administration | PARTIALLY_IMPLEMENTED overall | Backend operations exist; route/UI coverage and screen scope-awareness vary. |
| Hospital-local configuration/staffing | PARTIALLY_IMPLEMENTED overall | Backend enforces hospital boundary; no local invitation/global account status authority. |
| Clinical/PHI access | Denied by default | No standing Admin chart/prescription/lab/AI access; exception requires separate controlled access. |
| Audit / appointment oversight | IMPLEMENTED backend with different scope | Platform can view/export audit; only Hospital Admin has local appointment oversight. |
| Custom roles | PARTIALLY_IMPLEMENTED | Backend create/list/copy and assignment to an existing account; no invite/editor/client workspace. |
| Department authorization | NOT_IMPLEMENTED as a general boundary | Department configuration exists; no department role or general department scope. |

## 12. Sources and related documentation

- Identity and scope: `backend/src/shared/authz/admin-scope.service.ts:1-29`; `authorization.guard.ts:154-169`; `backend/prisma/schema/15-controlled-access.prisma:111-134`; `14-multihospital.prisma:88-112`
- Invitations/account administration: `backend/src/modules/auth/controllers/admin-invitation.controller.ts:46-102`; `backend/src/modules/users/controllers/platform-user.controller.ts:59-125`
- Hospital configuration/staffing: `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:71-285`; `hospital-staffing.controller.ts:44-156`
- Roles and verification: `backend/src/modules/users/controllers/roles.controller.ts:48-139`; `backend/src/modules/doctors/controllers/admin-doctor.controller.ts:53-170`
- Patient, appointment, audit, PHI restrictions: sources cited in Stages 2–4
- See [Administrative hierarchy](../01-administrative-hierarchy.md), [roles and permissions](../01-roles-and-permissions.md), [business rules](../02-business-rules-and-state-machines.md), [gaps](../08-implementation-gaps.md), [decisions](../09-product-owner-decisions.md)
