# JRN-106: Pharmacy Journey

## 1. Purpose and scope

This journey documents the current `pharmacy` authentication role, its web shell, and the permission boundary around prescriptions. A Pharmacy login does not provide a prescription/dispensing workflow, even though prescription and medication backend modules exist for other authorized roles.

**Status:** Pharmacy shell and masked patient directory are **PARTIALLY_IMPLEMENTED**. Pharmacy prescription/dispensing operations are **NOT_IMPLEMENTED for this role**: the server-side Pharmacy ceiling excludes the capability required by prescription and medication controllers, and the Pharmacy workspace has no prescription route.

## 2. Role identity and access boundaries

- Authentication role: `pharmacy`; staff web client only. Patient app eligibility admits only `patient`.
- Seeded grants include `patients.view` and `messages.send`; default ceiling also contains communication metadata. No `prescriptions.create`, `labs.review`, `records.view/edit`, or appointment management.
- Active hospital staff affiliation is required for protected staff operations. The Pharmacy role cannot overcome a missing grant, role ceiling, route guard, or resource-scope check.
- Prescription data models and a state called `dispensed` do not mean a Pharmacy user can view, sign, dispense, or update prescriptions.
- No Pharmacy-specific inventory or dispensing workflow was verified. Generic catalogue APIs guarded for prescribing are not a Pharmacy permission grant.

Evidence: `backend/prisma/seed/permissions.ts:216`; `backend/src/shared/authz/authz-policy.ts:105-143`; `backend/src/modules/pharmacy/controllers/prescription.controller.ts:60-61`; `frontend/src/app/router/index.tsx` Pharmacy workspace.

## 3. Preconditions and entry conditions

1. A Pharmacy account is provisioned through the supported invitation/account process; no public Pharmacy registration route was found.
2. An Admin establishes the staff member's local hospital affiliation.
3. Login opens `/pharmacy`; only the route tree's available screens are mounted. Protected API operations are checked independently by the backend.

## 4. Stage 1 — Account provisioning, affiliation, and login

```mermaid
flowchart TD
  Start[Pharmacy account required] --> Invite[Platform Admin invites Pharmacy role]
  Invite --> Accepted{Invitation accepted?}
  Accepted -->|No| Denied[No active workspace]
  Accepted -->|Yes| Account[Account is eligible]
  Account --> Affiliation{Active hospital affiliation?}
  Affiliation -->|No| Assign[Admin establishes local affiliation]
  Assign --> Login[Pharmacy signs in]
  Affiliation -->|Yes| Login
  Login --> Auth{Credentials/session valid?}
  Auth -->|No| Denied
  Auth -->|Yes| Workspace[Open /pharmacy]
  Workspace --> End[Limited workspace]
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Platform Admin | Platform scope; `roles.manage` | Invite Pharmacy account | Creates invitation for supported `pharmacy` role | No invitation | Pending invitation | Platform-tier role-management permission | Admin invitation flow | `POST /auth/admin-invitations` | Hospital Admin denied; invalid/duplicate invite | IMPLEMENTED backend |
| 2 | Invitee and Admin | Valid invite and target hospital | Accept invite; create local affiliation | Activates account and separately establishes hospital standing | Invited/no affiliation | Account + active local affiliation | Invitation token; `roles.manage` + hospital-scoped staffing route | Invitation/staffing pages | `/auth/admin-invitations/*`; `/hospitals/:id/staff-affiliations` | Expired invite, wrong hospital, duplicate affiliation | BACKEND_IMPLEMENTED; UI varies |
| 3 | Pharmacy | Active account | Sign in and enter role workspace | Resolves role and renders Pharmacy shell | Unauthenticated | Authenticated Pharmacy session | Auth and role | `/login` → `/pharmacy` | `/auth/login`, `/auth/session`; staff route | Invalid/locked account; missing affiliation blocks protected API | IMPLEMENTED |

## 5. Stage 2 — Actual Pharmacy screens

```mermaid
flowchart TD
  Start[Open Pharmacy shell] --> Route{Role is pharmacy?}
  Route -->|No| Denied[Reject workspace]
  Route -->|Yes| Home[Render Pharmacy home]
  Home --> Choice{Available screen}
  Choice -->|Patient directory| Permission{patients.view and scope pass?}
  Choice -->|Prescription or dispensing| Missing[No Pharmacy prescription route]
  Choice -->|Settings| Settings[Open shared staff settings]
  Permission -->|No| Denied
  Permission -->|Yes| Masked[Render permitted masked directory]
  Missing --> End[No operational Pharmacy workflow]
  Masked --> End
  Settings --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Pharmacy | Authenticated role | Open Pharmacy home | Renders shared staff shell and available home content | No workspace | Home screen | `pharmacy` role | `/pharmacy` | `frontend/src/app/router/index.tsx` Pharmacy workspace | Unsupported role or session failure | IMPLEMENTED navigation |
| 2 | Pharmacy | `patients.view`; hospital standing | Open patient directory | Returns allowed, masked patient data | No directory | Masked directory | `patients.view`; hospital/resource checks | `/pharmacy/patients` | `GET /patients`; Patient service | Missing grant/affiliation, out-of-scope patient, fixture/live mismatch | PARTIALLY_IMPLEMENTED |
| 3 | Pharmacy | Needs a prescription or inventory task | Search Pharmacy shell/navigation | No dedicated prescription/dispensing route or Pharmacy inventory workflow is present | No task UI | Journey stops | No corresponding route | No Pharmacy prescription screen | Prescription controller exists but is separately permission-gated | NOT_FOUND in Pharmacy UI |

Evidence: `frontend/src/app/router/index.tsx` defines `pharmacyWorkspace(..., [])`; shared `staffWorkspace` adds only common directory/settings. `frontend/src/features/pharmacy/` is absent; the only prescription screens are under `frontend/src/features/doctor/pharmacy/`. See [screen inventory](../05-screen-inventory.md).

## 6. Stage 3 — Prescription API permission boundary

```mermaid
flowchart TD
  Start[Pharmacy user seeks prescription] --> Screen{Pharmacy prescription screen exists?}
  Screen -->|No| Stop[No user-facing operation]
  Screen -->|Hypothetical direct API request| Request[Call prescription or medication API]
  Request --> Guard{prescriptions.create effective?}
  Guard -->|No: Pharmacy ceiling| Forbidden[403 before service operation]
  Guard -->|Yes for another authorized role| Service[Prescriber-side service checks]
  Service --> State{Prescription action valid?}
  State -->|No| Conflict[Return state/safety conflict]
  State -->|Yes| Persist[Persist allowed prescription action]
  Stop --> End[Pharmacy workflow unavailable]
  Forbidden --> End
  Conflict --> End
  Persist --> End
```

Prescription and medication controller routes are class-guarded by `@Can('prescriptions.create')`. The Pharmacy ceiling does not include that permission, and the seeded Pharmacy role has only the Patient-view and message-send grants. Therefore Pharmacy requests are denied before prescription service logic; a route's existence for Doctor does not imply Pharmacy access.

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Pharmacy | Authenticated Pharmacy principal | Attempt list/detail/create/sign/cancel/medication API | Authorization guard rejects because Pharmacy ceiling excludes `prescriptions.create` | Existing prescriptions, if any | No Pharmacy-visible data or mutation | `prescriptions.create` is required but unavailable to Pharmacy | No Pharmacy screen | `GET/POST /prescriptions*`; medication routes, controller `@Can` | 403, no Pharmacy operation | NOT_IMPLEMENTED for Pharmacy role |
| 2 | Doctor | Clinical scope and `prescriptions.create` | Create draft, safety-check, sign/renew, discontinue or discard own draft | Prescriber-side service checks patient scope and prescription state | No/draft prescription | Draft, active/pending approval, or supported later state | Doctor capability and resource checks | Doctor Pharmacy screens | `PrescriptionController`; `PrescriptionService` | Safety issue, state conflict, validation/scope errors | PARTIALLY_IMPLEMENTED for overall prescription feature |
| 3 | Pharmacy | Any role | Attempt to dispense using the `dispensed` state | No Pharmacy-authorized dispense endpoint or screen was found; state vocabulary alone is not an operation | `active` or other state | No Pharmacy state change | No effective Pharmacy permission/endpoint | No screen | `prescription-status.machine.ts` includes `dispensed`; controller has no dispense action | Authorization failure/no route | NOT_IMPLEMENTED |

**Draft handling clarification:** `POST /prescriptions/:id/cancel`/`discontinue` refuses a draft under current service rules, while `DELETE /prescriptions/:prescriptionId` provides a separate soft-delete/discard route for the prescriber. This does not enable Pharmacy access. The existing shared business-rules page describes the draft discrepancy; retain it as a product/schema-documentation inconsistency and do not infer Pharmacy cancellation. Evidence: `backend/src/modules/pharmacy/controllers/prescription.controller.ts:175-212`; `prescription-status.machine.ts:116-147`; `PrescriptionService.discard()`; [DEC-004](../09-product-owner-decisions.md#dec-004-prescription-draft-cancellation).

## 7. Stage 4 — Cross-role workflow and where it stops

**Doctor prescription → Pharmacy dispensing:** Doctor-side API/UI can create and sign a prescription under `prescriptions.create`. Prescription backend contains status/safety lifecycle and a `dispensed` status vocabulary. The Pharmacy journey stops before prescription receipt: Pharmacy has no supported prescription screen, its permission ceiling blocks prescription APIs, and no Pharmacy-authorized dispense endpoint was found. Consequently no Pharmacy user can be documented as completing a dispensing workflow.

**Status:** Doctor prescription authoring is **PARTIALLY_IMPLEMENTED** overall; Pharmacy dispensing is **NOT_IMPLEMENTED for the Pharmacy role**. There is no verified patient-facing confirmation resulting from a Pharmacy action.

Failure alternatives: direct API request receives 403 due to missing capability; an authorized Doctor action can still fail safety/state/patient-scope checks; an apparent UI fixture cannot establish persisted dispensing.

## 8. Messaging, notifications, and account lifecycle

| Area | Verified behavior | Status / limits |
|---|---|---|
| Messaging | Pharmacy has `messages.send` in role ceiling/default grants; generic conversation API checks membership and recipient policy. | PARTIALLY_IMPLEMENTED; no Pharmacy-specific medication communication flow is established. |
| Notifications | Shared notification API and delivery pipeline exist. | PARTIALLY_IMPLEMENTED; no Pharmacy-specific dispensing notifications can be assumed. |
| Account/profile/security | Shared staff login, profile and security/session mechanisms apply where routed. | IMPLEMENTED shared path; no Pharmacy-specific account controls. |
| Hospital affiliation | Admin starts/ends local staff standing; Pharmacy cannot assign its own hospital. | BACKEND_IMPLEMENTED; ending local affiliation blocks protected hospital operations but is distinct from global account suspension. |

## 9. Implementation status summary and unsupported operations

| Capability | Status | Limitation |
|---|---|---|
| Pharmacy authentication and shell | IMPLEMENTED | Navigation exists; feature data can be mocked. |
| Masked patient directory | PARTIALLY_IMPLEMENTED | Hospital standing and Patient masking apply. |
| Prescription list/detail/create/sign | NOT_IMPLEMENTED for Pharmacy | Controller requires `prescriptions.create`; Pharmacy ceiling excludes it. |
| Dispensing | NOT_IMPLEMENTED for Pharmacy | No Pharmacy route or authorized dispense API operation found; `dispensed` model state is not a user workflow. |
| Inventory/catalogue | NOT_FOUND as a Pharmacy workspace workflow | Do not confuse medication read APIs with Pharmacy authority; medication controller requires the prescriber capability. |
| Doctor prescription workflow | PARTIALLY_IMPLEMENTED | Separate Doctor UI and backend; safety and state rules apply. |
| Patient clinical record visibility | NOT_IMPLEMENTED as a Pharmacy permission | No `records.view` grant in Pharmacy ceiling. |
| Department-scoped Pharmacy access | NOT_IMPLEMENTED as a general boundary | Hospital/resource checks apply; department is not a general authorization scope. |

## 10. Source evidence and related documentation

- Role/access: `backend/prisma/seed/permissions.ts:216`; `backend/src/shared/authz/authz-policy.ts:105-143`
- UI routing: `frontend/src/app/router/index.tsx` Pharmacy workspace; `frontend/src/features/doctor/pharmacy/routes.tsx:11-46`
- Prescription/medication API guard and operations: `backend/src/modules/pharmacy/controllers/prescription.controller.ts:60-212`; `medication.controller.ts:27-44`
- State/service: `backend/src/modules/pharmacy/services/prescription-status.machine.ts`; `prescription.service.ts`; `backend/prisma/schema/09-labs-pharmacy.prisma:218`
- See [Doctor journey](02-doctor-journey.md), [roles and permissions](../01-roles-and-permissions.md), [business rules](../02-business-rules-and-state-machines.md), [API traceability](../06-api-and-database-traceability.md), [implementation gaps](../08-implementation-gaps.md), and [product-owner decisions](../09-product-owner-decisions.md)
