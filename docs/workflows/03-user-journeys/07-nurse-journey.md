# JRN-107: Nurse Role — No Dedicated User Workflow

## 1. Purpose and scope

This document records the current behavior of the seeded `nurse` authentication role without inventing nurse responsibilities or a workspace that is absent from the repository. It is intentionally a **no dedicated end-user workflow** journey.

**Status:** `nurse` exists in the backend role table and as a staff-position value. It has no default permission grants, no public registration or invitation path, no web workspace, and is ineligible for the Patient app. Generic backend APIs could be reachable only through explicitly granted eligible capabilities and existing standing/resource checks; that does not constitute a Nurse product workflow.

## 2. Role identity and access boundaries

- **Authentication role:** `nurse` is a seeded role code.
- **Job position:** `StaffRole.NURSE` is a roster/position value. It is distinct from authentication role and does not create login authority.
- **Hospital affiliation:** Nurse is included in staff tenant-context handling; active affiliation may establish hospital standing. Department association is not a general authorization boundary.
- **Default grants:** empty.
- **Possible per-user grants:** a Platform Admin can grant/revoke eligible capabilities per individual; server-side nurse ceiling limits them. No role-wide nurse matrix editor exists.
- **Clients:** web auth role union/route tree omits Nurse; patient app accepts only Patient.

Evidence: `backend/prisma/seed/permissions.ts:130-158,217`; `backend/prisma/schema/01-enums.prisma:665-673`; `backend/src/shared/authz/authz-policy.ts:105-143,174-182`; `frontend/src/types/auth/index.ts:15-18`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## 3. Preconditions and actual account-entry paths

There are no supported public Nurse registration or Nurse invitation paths:

1. Registration accepts only `patient` or `doctor`; choosing “nurse” as a Doctor professional category still creates a Doctor authentication role.
2. The admin invitation allowlist includes `admin`, `reception`, `laboratory`, and `pharmacy`, not `nurse`.
3. A Platform Admin can change an existing user's authentication role to `nurse`; a demo seed also has a Nurse account. Neither is a public Nurse onboarding journey.
4. An Admin can separately establish a hospital staff affiliation. Account role and affiliation are different records and authority.

## 4. Stage 1 — Account provisioning boundary

```mermaid
flowchart TD
  Start[User needs Nurse identity] --> Path{Provisioning path}
  Path -->|Public registration| Register[Registration permits Patient or Doctor only]
  Path -->|Admin invitation| Invite[Invitation enum excludes Nurse]
  Path -->|Existing account role change| Admin[Platform Admin assigns nurse role]
  Path -->|Demo fixture| Seed[Seeded demo Nurse account]
  Register --> NoAuth[No Nurse auth account created]
  Invite --> NoAuth
  Admin --> Affiliation{Active hospital affiliation?}
  Seed --> Affiliation
  Affiliation -->|No| NoStanding[No hospital staff standing]
  Affiliation -->|Yes| Principal[Backend Nurse principal can be resolved]
  NoAuth --> End[No supported Nurse onboarding]
  NoStanding --> End
  Principal --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Nurse applicant | None | Attempt public registration as Nurse | Registration schema rejects unsupported auth role; Doctor professional category does not create Nurse identity | Guest | No Nurse auth account | Public registration role union is `patient`/`doctor` | Signup | `POST /auth/register`; `register.schema.ts:127-179` | Validation rejection; Doctor category creates Doctor role instead | NOT_IMPLEMENTED |
| 2 | Admin invitee / Platform Admin | Admin invitation flow | Invite a Nurse | Invitation role schema rejects/omits Nurse | No invitation | No Nurse invitation | Supported invite role allowlist | Accept invitation is not reached | `admin-invitation.schema.ts:29-53` | Unsupported role | NOT_IMPLEMENTED |
| 3 | Platform Admin | Existing user; platform scope and user-role authority | Assign existing account role `nurse` | Updates existing account role and resolves role code | Existing account | Backend Nurse identity | `roles.manage`; platform-tier user update | Admin user page | `PATCH /admin/users/:userId`; `PlatformUserService` | Invalid target/role, wrong scope, existing-account requirement | BACKEND_ONLY |
| 4 | Hospital Admin or Platform Admin | Nurse identity and target hospital in own scope | Start/end local staff affiliation | Establishes/ends staff standing independently of role assignment | No/current affiliation | Active/ended affiliation | `roles.manage`, hospital route and service scope | Admin staffing screen | `/hospitals/:hospitalId/staff-affiliations` | Wrong hospital, duplicate/invalid standing | BACKEND_ONLY |

Evidence: `backend/src/modules/auth/dto/register.schema.ts:127-179`; `admin-invitation.schema.ts:29-53`; `backend/src/modules/users/services/platform-user.service.ts:166-221`; `platform-user.service.spec.ts:180-198`; `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:84-109`; demo data `backend/prisma/seed/demo-accounts.ts:202-208`.

## 5. Stage 2 — Backend authentication, permissions, and standing

```mermaid
flowchart TD
  Start[Existing Nurse account signs in] --> Auth{Credentials and account status valid?}
  Auth -->|No| Refuse[Authentication refused]
  Auth -->|Yes| Token[Backend can issue session/token]
  Token --> Resolve[Resolve nurse permission grants]
  Resolve --> Grant{Effective permission?}
  Grant -->|No: default empty| Denied[Capability route denied]
  Grant -->|Yes| Standing{Active hospital staff standing?}
  Standing -->|No| Denied
  Standing -->|Yes| Scope{Resource and hospital scope pass?}
  Scope -->|No| Denied
  Scope -->|Yes| Generic[Only eligible generic API action]
  Refuse --> End[No Nurse workflow]
  Denied --> End
  Generic --> End[No Nurse-specific UI]
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Nurse | Existing Nurse identity | Sign in | Backend validates account and can issue a token for the stored role | Unauthenticated | Backend session | Shared auth | Login | `/auth/login`, `/auth/session`; `LoginService` | Invalid password, inactive/locked/suspended account | BACKEND_ONLY for Nurse client usability |
| 2 | Nurse | Authenticated principal | Call a capability-protected API | Resolver returns empty grants by default; route requiring a capability denies | No effective capabilities | 403/denied API operation | No default capability | No Nurse workspace | `PermissionResolverService`; `AuthorizationGuard` | Missing grant => 403; missing scope may fail closed | IMPLEMENTED authorization |
| 3 | Platform Admin / Nurse | Existing account; role ceiling and hospital-standing rules | Admin grants eligible capability; Nurse calls matching generic API | Resolver combines grants with nurse ceiling, active standing, then service/resource checks | No grant or existing grant | Narrow per-user capability or denied operation | Platform-scope override endpoint; Nurse ceiling still applies | Admin per-user permissions; no Nurse UI | `/users/:userId/permissions`; `PermissionResolverService` | Out-of-ceiling capability, no affiliation, resource/hospital mismatch | BACKEND_ONLY; no role-specific workflow |

Nurse ceiling currently permits, if explicitly granted, `patients.view`, `records.view`, `appointments.manageOwn`, `messages.send`, and `communications.viewMetadata`. These are **not defaults** and do not bypass endpoint-specific scope/relationship checks. It excludes patient identity reveal, record editing, prescriptions, lab review, AI, and administration. Evidence: `backend/src/shared/authz/authz-policy.ts:105-143`; resolver tests `permission-resolver.service.spec.ts:373-405,437-445`.

## 6. Stage 3 — Supported-client checks

```mermaid
flowchart TD
  Start[Backend login/session succeeds] --> Client{Choose standard client}
  Client -->|Staff web SPA| WebRole{Role in supported union?}
  Client -->|Patient app| PatientRole{Role is patient?}
  WebRole -->|No: nurse omitted| WebDenied[Show unsupported role/no workspace]
  WebRole -->|Yes| StaffShell[Open supported staff shell]
  PatientRole -->|No| MobileDenied[End session and show AccessDenied]
  PatientRole -->|Yes| PatientTabs[Open patient tabs]
  WebDenied --> End[No Nurse workspace]
  MobileDenied --> End
  StaffShell --> End
  PatientTabs --> End
```

**Current outcome:** The backend may authenticate the identity, but the web SPA rejects the role as unsupported and has no Nurse dashboard or route tree. Patient mobile explicitly rejects non-Patient accounts. No fallback Doctor, Reception, or Laboratory journey is appropriate because their grants and screens differ.

Evidence: `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/auth/pages/LoginPage.test.tsx:100-116`; `frontend/src/types/auth/index.ts:15-18`; `frontend/src/app/router/index.tsx:215-355,408-464`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## 7. Stage 4 — What a Nurse account can and cannot do

| Capability | Default Nurse access | Possible per-user grant? | Boundary / actual workflow |
|---|---|---|---|
| Patient directory (`patients.view`) | No | Yes, within ceiling | Hospital standing and patient-service masking/scope apply; no Nurse UI. |
| Read records (`records.view`) | No | Yes, within ceiling | Endpoint-specific resource checks remain; no Nurse record screen. |
| Own appointments (`appointments.manageOwn`) | No | Yes, within ceiling | Generic appointment authorization applies; no Nurse-specific appointment workflow. |
| Send messages (`messages.send`) | No | Yes, within ceiling | Conversation membership/recipient checks remain; no Nurse workspace. |
| Communication metadata | No | Yes, within ceiling | Metadata only; does not grant message-content oversight. |
| Reveal patient identity, edit records, prescribe, review labs, use AI, administer platform | No | No | Outside Nurse ceiling; overrides do not bypass server policy. |
| Create accounts/invitations | No | No | No Nurse registration/invitation flow. |
| Use staff web or mobile workspace | No | No | Unsupported role/client. |

## 8. Stage 5 — Session lifecycle and failure handling

```mermaid
flowchart TD
  Start[Existing Nurse session] --> Request[Call generic protected endpoint]
  Request --> Check{Token/account/grant/standing current?}
  Check -->|No| AuthError[401, 403, or scope denial]
  Check -->|Yes| Client{Supported client workspace?}
  Client -->|No| NoUI[No screen to continue task]
  Client -->|Yes| Scope{Resource checks pass?}
  Scope -->|No| Denied[403 or concealed 404]
  Scope -->|Yes| Result[Return only permitted API result]
  AuthError --> End[Shared recovery or re-login]
  NoUI --> End
  Denied --> End
  Result --> End
```

- Missing/ended hospital affiliation removes staff standing; protected APIs deny the operation.
- Empty default grant list means capability routes are denied. A per-user grant still cannot exceed the Nurse ceiling.
- Web login can report an unsupported role/workspace; mobile's ineligible state terminates the non-Patient session.
- Changing grants or role uses shared session invalidation/resolution; it does not create a Nurse UI.

## 9. Database entities and lifecycle

- Authentication identity is a `User` referencing the role lookup; the role code is `nurse`.
- Staff position is a separate `StaffRole.NURSE` enum value.
- Hospital standing is a separate `HospitalStaffAffiliation` association; it can be active/ended independently of role.
- User-specific grants are separate permission rows; a grant remains capped by the category ceiling at runtime.
- Seeded demo account/affiliation is fixture data, not evidence of supported onboarding.

Evidence: `backend/prisma/schema/03-identity.prisma:43-85,218-`; `01-enums.prisma:665-673`; `14-multihospital.prisma:62-86`; `backend/prisma/seed/permissions.ts:217`; `backend/prisma/seed/demo-accounts.ts:202-208`.

## 10. End state, implementation classification, and product limitation

| Journey stage | Status | Verified outcome |
|---|---|---|
| Public Nurse registration | NOT_IMPLEMENTED | Registration union only accepts Patient/Doctor. |
| Nurse invitation | NOT_IMPLEMENTED | Invitation allowlist omits Nurse. |
| Existing account role assignment | BACKEND_ONLY | Platform Admin can assign Nurse role to an existing account. |
| Hospital affiliation | BACKEND_ONLY | Admin can establish local staff standing. |
| Backend authentication | BACKEND_ONLY | Backend can resolve a Nurse principal/session. |
| Default permission grants | IMPLEMENTED as empty | Protected capability routes deny by default. |
| Per-user eligible permission overrides | PARTIALLY_IMPLEMENTED | Platform-admin grant/revoke is possible within Nurse ceiling; no role matrix column. |
| Web workspace | NOT_FOUND | No Nurse route tree/dashboard; client rejects role. |
| Patient mobile workspace | NOT_FOUND | Patient-only eligibility refuses Nurse. |
| Nurse clinical/operational duties | NEEDS_VERIFICATION / NOT_FOUND | No Nurse-specific workflow defines responsibilities; do not infer them from title, fixtures, or generic APIs. |

Product decisions are needed before describing Nurse responsibilities, role-wide permission behavior, or a Nurse client workspace. See [roles and permissions](../01-roles-and-permissions.md#nurse) and [product-owner decisions](../09-product-owner-decisions.md).

## 11. Source evidence and related documentation

- Role and grants: `backend/prisma/seed/permissions.ts:130-158,217`; `backend/src/shared/authz/authz-policy.ts:105-143`
- Provisioning: `backend/src/modules/auth/dto/register.schema.ts:127-179`; `admin-invitation.schema.ts:29-53`; `backend/src/modules/users/services/platform-user.service.ts:166-221`
- Scope: `backend/src/shared/authz/tenant-context.resolver.ts:18-25,67-81`; `backend/prisma/schema/14-multihospital.prisma:62-86`
- Client denial: `frontend/src/types/auth/index.ts:15-18`; `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/auth/pages/LoginPage.test.tsx:100-116`; `patient-app/src/features/auth/eligibility.ts:61-67`
- Authorization tests: `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405,437-445`
- See [README role index](../README.md#user-journey-index-and-authentication-roles), [screen inventory](../05-screen-inventory.md), [administrative hierarchy](../01-administrative-hierarchy.md), and [implementation gaps](../08-implementation-gaps.md)
