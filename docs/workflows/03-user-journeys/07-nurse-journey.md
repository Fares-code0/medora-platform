# JRN-107: Nurse Role — No Dedicated User Workflow

## A. Role overview

- **Authentication role:** `nurse`, a seeded backend role.
- **Job position:** `StaffRole.NURSE` is also available for staff-roster records. This is separate from the user's authentication role.
- **Status:** **BACKEND_ONLY / no nurse-specific end-user workflow**.
- **Purpose and clinical responsibilities:** Not defined by a nurse-specific application workflow in the repository. Do not infer clinical duties from the role label or from mock roster entries.
- **Applications:** No nurse web workspace; patient mobile app is patient-only and rejects nurse identities.

The nurse authentication role does not have a dedicated journey to share with Doctor, Reception or Laboratory: each has a different default grant set and role-specific screens that Nurse does not have. Nurse can share only generic backend staff authorization mechanics when an eligible per-user capability is explicitly granted. The repository does not establish a nurse-specific screen, dashboard, appointment, charting, prescribing, lab or messaging workflow.

Evidence: `backend/prisma/seed/permissions.ts:130-158,217`; `backend/src/shared/authz/authz-policy.ts:62-71,105-143,174-182`; `frontend/src/types/auth/index.ts:15-18`; `frontend/src/app/router/index.tsx:215-355,408-464`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## B. Account lifecycle

- **Public registration:** Not available for the `nurse` authentication role. Backend registration is a discriminated union of only `patient` and `doctor` (`backend/src/modules/auth/dto/register.schema.ts:127-179`); `RegistrationService` creates a doctor profile only for `doctor` and otherwise follows the patient-account path (`backend/src/modules/auth/services/registration.service.ts:124-151`).
- **Professional category is not the auth role:** The doctor registration form's `professionalCategory` vocabulary includes `nurse`, but it still registers `role: 'doctor'`. It does not create a `nurse` authentication identity. Evidence: `backend/src/modules/auth/dto/register.schema.ts:108-115,150-179`; `frontend/src/features/auth/schemas/signup.ts:43-60,107-120`.
- **Invitation:** The admin-invitation role enum excludes `nurse`; it accepts `admin`, `reception`, `laboratory`, `pharmacy` (`backend/src/modules/auth/dto/admin-invitation.schema.ts:29-53`).
- **Existing-account assignment:** A platform administrator can change an existing user's role through the platform user service, which resolves a known stored role code. A unit test confirms assignment to `nurse` (`backend/src/modules/users/services/platform-user.service.ts:166-221`; `backend/src/modules/users/services/platform-user.service.spec.ts:180-198`).
- **Hospital affiliation:** Nurse is included in the backend's staff-role set for tenant context. The API resolves an active `HospitalStaffAffiliation` at an active hospital; without it the context is `self` rather than hospital scope (`backend/src/shared/authz/tenant-context.resolver.ts:18-25,67-81`; `backend/src/shared/authz/permission-resolver.service.ts:76-88`).
- **Seed fixture:** A demo nurse account and hospital staff affiliation exist; they are fixtures, not a public onboarding workflow (`backend/prisma/seed/demo-accounts.ts:202-208`; `backend/prisma/seed/multihospital.ts:307`).
- **Email verification, password recovery, MFA, suspension and logout:** Shared identity/auth capabilities may apply, but no nurse-specific lifecycle or onboarding path is defined. The repository's supported login/session behavior is further limited by both clients' unsupported-role handling.

## C. Initial application entry

1. If an account with role code `nurse` exists, the backend permission resolver treats it as an authentication principal; tests explicitly cover this role without a matrix column.
2. The seed contains no nurse grants. The resolver returns an empty permission list by default; `@Can(...)` routes are consequently denied.
3. If an authorized platform administrator sets a per-user override, the nurse category ceiling still limits effective permissions. Eligible capabilities are `patients.view`, `records.view`, `appointments.manageOwn`, `messages.send`, and `communications.viewMetadata`; none are granted by default.
4. Staff standing is separately required for capabilities. Tenant context is derived from the nurse's active hospital affiliation and is limited to that hospital. A missing/ended affiliation means no hospital tenant.
5. Backend login/session resolution can issue a token for the stored role, but the web client rejects `nurse` as unsupported and has no route tree. Patient mobile eligibility accepts only role `patient`; it does not provide a nurse screen.

Evidence: `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`; `backend/src/shared/authz/authz-policy.ts:105-143,174-182`; `backend/src/shared/authz/tenant-context.resolver.ts:18-25,67-81`; `backend/src/modules/auth/services/login.service.ts:289-313`; `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/auth/pages/LoginPage.test.tsx:100-116`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## D. Dashboard and screens

**No nurse dashboard or nurse screens are implemented.** The web SPA's authenticated role union and route workspaces include only Doctor, Administrator, Reception, Laboratory and Pharmacy. The patient app is not a fallback nurse workspace. A staff roster row, a nurse label in recipient search, mock clinical records naming a nurse, or a demo account is not a nurse workflow.

The frontend does include `nurse` in staff-roster data types, mock clinic operations and colleague labels. Those are staff data/recipient representations, not an authenticated nurse route or permission grant. Evidence: `frontend/src/features/shared-domain/clinic-operations/types.ts:1-20`; `frontend/src/features/doctor/messaging/model/recipients.ts:14-18,55-64`; absence of `nurse` from `frontend/src/types/auth/index.ts:15-18` and `frontend/src/app/router/index.tsx:408-464`.

## E. Backend capabilities and scope

| Capability | Default nurse grant | May be granted per user? | Preconditions / limits |
|---|---:|---|---|
| Patient directory (`patients.view`) | No | Yes, within nurse ceiling | Staff standing and hospital tenant; non-doctor directory is masked and hospital-scoped by patient service. |
| View records (`records.view`) | No | Yes, within nurse ceiling | Endpoint still applies its own resource/tenant checks; no nurse-specific record workflow or screen. |
| Own appointments (`appointments.manageOwn`) | No | Yes, within nurse ceiling | Generic appointment route and service checks remain applicable; no nurse-specific appointment workflow is defined. |
| Send messages (`messages.send`) | No | Yes, within nurse ceiling | Generic messaging membership/recipient checks remain applicable; there is no nurse-specific messaging workspace. |
| View communication metadata | No | Yes, within nurse ceiling | Generic route checks still apply; message content is not included in the nurse ceiling. |
| Reveal identity, edit records, prescribe, review labs, use AI, administer platform | No | **No** | These capabilities are outside the nurse ceiling; overrides do not bypass the server policy. |

Evidence: empty seed bundle (`backend/prisma/seed/permissions.ts:217`); nurse ceiling (`backend/src/shared/authz/authz-policy.ts:105-143`); resolver grant and ceiling tests (`backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`, `backend/src/modules/auth/services/permission.service.spec.ts:103-115`); staff-standing tests include nurse (`backend/src/shared/authz/permission-resolver.service.spec.ts:437-445`).

This table lists possible API capabilities, not a working nurse application. A capability override alone does not create a dashboard, make an unsupported client accept the role, bypass route-specific authorization, or broaden patient/resource scope.

## F. Decision points

- Existing nurse account and active affiliation vs no/ended affiliation.
- No effective grant (the default) vs an explicit per-user grant within the nurse ceiling.
- Supported generic API route and matching hospital/resource scope vs 403 or scope denial.
- Backend token issued vs web app refuses the role as unsupported; mobile rejects the non-patient role.
- Account may be provisioned by an administrator vs public registration/invitation, neither of which supports nurse authentication role today.

## G. Error handling and recovery

- A nurse without an active affiliation has no hospital tenant and fails staff-standing checks for protected routes.
- A nurse with no permission grants resolves to `[]`; capability-protected API operations are forbidden.
- Attempts to use an unsupported role in the web client raise `UnsupportedRoleError`; login UI uses a generic no-workspace message. The patient app rejects nurse during eligibility.
- No nurse-specific fallback route, dashboard, or recovery flow is implemented. An admin changing grants or role requires the existing shared auth/session lifecycle; it does not add a nurse UI.

Evidence: `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`; `backend/src/shared/authz/tenant-context.resolver.ts:67-81`; `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/auth/pages/LoginPage.test.tsx:100-116`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## H. End-to-end flowchart

```mermaid
flowchart TD
  Start[Existing nurse account] --> Provision{How is account created?}
  Provision -->|Public registration| NoRegistration[Rejected: role is not in registration union]
  Provision -->|Admin invitation| NoInvitation[Unavailable: nurse is not an invitation role]
  Provision -->|Existing account role assignment or seed fixture| Login[Backend login]
  Login --> Affiliation{Active hospital staff affiliation?}
  Affiliation -->|No| NoStanding[No hospital tenant or staff standing]
  Affiliation -->|Yes| Resolve[Resolve nurse permissions]
  Resolve --> Grant{Effective permission granted?}
  Grant -->|No: default| Denied[Capability route returns forbidden]
  Grant -->|Yes, within nurse ceiling| API[Call generic API with resource checks]
  API --> Scope{Hospital and resource scope pass?}
  Scope -->|No| Denied
  Scope -->|Yes| Result[Generic API operation succeeds]
  Login --> Client{Client supports nurse workspace?}
  Client -->|Web: no| WebDenied[Unsupported role; no nurse workspace]
  Client -->|Patient app: no| MobileDenied[Patient-only eligibility rejects role]
  Result --> NoScreen[No nurse-specific screen or journey]
  NoRegistration --> End[No nurse end-user workflow]
  NoInvitation --> End
  NoStanding --> End
  Denied --> End
  WebDenied --> End
  MobileDenied --> End
  NoScreen --> End
```

## I. Workflow table

| Step | Actor | Preconditions | Action | Screen | Backend authorization / scope | Success state | Failure state | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Nurse applicant | None | Attempt public registration as nurse | Signup | Registration schema accepts only patient/doctor | No nurse-auth account created | Validation rejection; nurse as doctor professional category would create a doctor role, not nurse | NOT_IMPLEMENTED | `backend/src/modules/auth/dto/register.schema.ts:127-179` |
| 2 | Administrator | Existing user/account to assign; platform scope | Assign existing user role `nurse` | Platform user administration | Platform-tier user update; target role must exist | User role updated | Unauthorized scope, unknown role, or invalid target | BACKEND_ONLY | `backend/src/modules/users/services/platform-user.service.ts:166-221`; test `platform-user.service.spec.ts:180-198` |
| 3 | Hospital Admin or Platform Admin | Nurse identity and target hospital; local hospital scope | Start staff affiliation | Hospital staffing | `@HospitalScope()` and same-hospital service checks | Active staff affiliation and hospital standing | Wrong hospital, inactive hospital, duplicate/invalid standing | BACKEND_ONLY | `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:84-101`; `backend/src/shared/authz/tenant-context.resolver.ts:67-81` |
| 4 | Nurse | Account can authenticate | Log in to backend | Login | Shared authentication; nurse role resolves with empty permissions by default | Backend session/token can be issued | Invalid credentials/account state; downstream clients may reject role | BACKEND_ONLY | `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`; `backend/src/modules/auth/services/login.service.ts:289-313` |
| 5 | Nurse / Platform Admin | Active staff affiliation; a capability is deliberately granted | Call a supported generic staff API | No nurse UI | `@Can` capability, nurse ceiling, active standing, hospital/resource checks | Only the permitted generic operation is available | 403, missing standing, cross-hospital/resource denial; no role-specific UI | PARTIALLY_IMPLEMENTED | `backend/src/shared/authz/authz-policy.ts:105-143,174-182`; `backend/src/shared/authz/tenant-context.resolver.ts:67-81` |
| 6 | Nurse | Backend login succeeds | Open web or patient app | Login / app bootstrap | Web role union is five staff roles; mobile admits patient only | No nurse application state | Web displays unsupported-role message; mobile eligibility refuses role | NOT_IMPLEMENTED | `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/auth/pages/LoginPage.test.tsx:100-116`; `patient-app/src/features/auth/eligibility.ts:61-67` |

## J. Screen inventory

| Screen | Path |
|---|---|
| Nurse signup | None |
| Nurse invitation / acceptance | None |
| Nurse dashboard or web route tree | None |
| Nurse mobile navigation | None |
| Existing shared login / unsupported-role response | `frontend/src/features/auth/pages/LoginPage.tsx`; behavior test at `frontend/src/features/auth/pages/LoginPage.test.tsx:100-116` |

## K. Unimplemented functionality

- No dedicated nurse user journey after account provisioning.
- No nurse public-registration or invitation path.
- No nurse web workspace, mobile workspace, dashboard, navigation or role-specific screens.
- No default nurse permissions and no nurse role-wide matrix editor; per-user grants are limited to the nurse ceiling.
- Generic API capabilities must not be interpreted as a complete nurse workflow. Product decisions are needed before describing nurse responsibilities or enabling a nurse-facing app.

