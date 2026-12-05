# JRN-103: Administrator Journey

## A. Role overview
- **Purpose:** Platform or one-hospital organizational governance. Platform Admin and Hospital Admin use the same `admin` authentication role but have different scope-bound backend actions. Neither has standing clinical-data access.
- **Application:** Web SPA `/admin` and `/admin/clinic`.
- **Access:** `admin` role plus exactly one resolved scope: `platform` (explicit grant) or `hospital` (one active hospital assignment). Unmapped/ambiguous admin scope is denied. See [JRN-000](../01-roles-and-permissions.md) and [authority matrix](../01-administrative-hierarchy.md).

## B. Account lifecycle
- Bootstrap and invitation/accept/activate flows exist; admin invitation requires MFA setup.
- Platform Admin grants/revokes administrative scopes. Hospital Admin does not create other admins.
- Platform Admin can change account role/active status and use the global permission matrix. Hospital Admin can create hospital custom roles and start/end local staffing but cannot change global account status or role.
- Hospital Admin's local staffing separation is not the same as suspending a global account.

Evidence: `backend/src/modules/auth/controllers/admin-invitation.controller.ts`, `admin-bootstrap.service.ts`, `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts`.

## C. Initial entry
Login/session resolution maps both scopes to `/admin`; the client does not provide separate Platform Admin and Hospital Admin shells. Backend routes default to platform tier. A Hospital Admin can use only routes explicitly marked `@HospitalScope()` and service-confined to the assigned hospital. Platform scope can reach either route tier, but hospital clinical services can refuse it. Changes to account role, permission or scope can invalidate existing sessions.

## D. Dashboard
There are **no separate Platform Admin and Hospital Admin screens**: both render the same `/admin` shell and route tree (`overview`, `clinic`, `doctors`, `patients`, `appointments`, `communications`, `logs`, `reports`, `staff`, `departments`, `settings`). These page links do not grant the same authority. The distinction is enforced by backend scope and may result in different data/actions or a 403 from a shared screen. The source route tree is `frontend/src/features/admin/routes.tsx:95-175,190-365`; backend tier enforcement is `backend/src/shared/authz/authorization.guard.ts:154-169`.

Actual backend availability differs by action:

| Action | Platform Admin | Hospital Admin |
|---|---|---|
| Hospital create/update/status | Yes, all hospitals | No |
| Department/clinic/location configuration | Yes, selected hospital | Yes, own hospital |
| Invite admin/reception/laboratory/pharmacy accounts; change account active status or authentication role | Yes, platform-tier | No |
| Start/end local doctor employment or staff affiliation | Yes, any hospital | Yes, own hospital |
| Transfer doctor / assign or revoke admin scope | Yes | No |
| Doctor verification | Yes | No |
| Create/list custom hospital role | Yes, specify hospital | Yes, own hospital |
| Edit global role matrix / user overrides | Yes | No |
| Patient directory | None | Masked, own hospital |
| Appointment oversight | No; service rejects platform scope | Yes, own hospital |
| Standing clinical PHI | No | No |
| Audit event list | All hospitals | Own hospital |
| Audit export / system integrations and settings | Yes | No |

The shared dashboard must not be interpreted as a grant. Backend enforcement and cited sources are in the [administrative authority matrix](../01-administrative-hierarchy.md#administrative-authority-matrix).

## E. Feature journeys

| Feature | Status | Evidence |
|---|---|---|
| Overview/clinic operations | IMPLEMENTED or live/mock seam varies | `frontend/src/features/admin/`; `frontend/src/app/router/index.tsx:444-464` |
| Platform-scope doctor verification and account management | IMPLEMENTED backend; UI partial/live varies | `backend/src/modules/doctors/controllers/admin-doctor.controller.ts:58-169`; no hospital tier decorator |
| Hospital-scope staffing and patient account linking | IMPLEMENTED backend; scope constrained | `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-101`; `backend/src/modules/patients/controllers/patient-account-link.controller.ts:16-28` |
| Patient directory | IMPLEMENTED as masked, hospital-only admin directory | `backend/src/modules/patients/services/patient.service.ts:675-700` |
| Appointment oversight | IMPLEMENTED for Hospital Admin; Platform Admin explicitly refused | `backend/src/modules/appointments/controllers/admin-appointment.controller.ts:68-116`; `backend/src/modules/appointments/services/appointment-oversight.service.ts:96-108` |
| Communication oversight | PARTIALLY_IMPLEMENTED; API has no frontend consumer | `backend/src/modules/messaging/controllers/oversight.controller.ts:17-35` |
| Audit event list | IMPLEMENTED; Platform all-hospital, Hospital Admin own-hospital | `backend/src/modules/audit/controllers/audit.controller.ts:35-63` |
| Audit export | IMPLEMENTED, platform-tier | `backend/src/modules/audit/controllers/audit.controller.ts:65-82`; `backend/src/shared/authz/authorization.guard.ts:154-169` |
| Global role matrix | IMPLEMENTED, Platform Admin only | `backend/src/modules/users/controllers/roles.controller.ts:69-105` |
| Custom hospital roles | PARTIALLY_IMPLEMENTED; no client workspace or invite flow | `backend/src/modules/users/controllers/roles.controller.ts:111-115`; `frontend/src/features/admin/access/CreateRoleDialog.tsx:15-22,129-132` |
| Hospitals/departments/locations | IMPLEMENTED; create/update hospital is platform-only; department config is hospital-tier | `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:61-285` |
| Platform settings/backups/integrations | IMPLEMENTED backend seams | `backend/src/modules/platform-settings/controllers/platform-settings.controller.ts:56-149` |

## F. Decision points
- Platform scope vs hospital scope.
- Capability granted vs revoked.
- Doctor approve/reject/request documents.
- Content access elevation/grant vs denied.
- Exceptional access request/approval vs denied.
- Patient account active/inactive/suspended.

## G. Error handling
403 for capability scope, 404 for existence concealment, 409 for invalid state, validation for matrix/role locks.

## H. Flowchart

```mermaid
flowchart TD
  Login --> Session
  Session --> Scope{Platform or hospital scope}
  Scope -->|Platform| PlatformAdmin
  Scope -->|Hospital| HospitalAdmin
  PlatformAdmin --> AdminOverview
  HospitalAdmin --> AdminOverview
  AdminOverview --> Task{Select task}
  Task --> Action{Backend route tier and scope}
  Action -->|Platform tier / platform scope| PlatformActions
  Action -->|Hospital tier / matching hospital| HospitalActions
  Action -->|Hospital Admin on platform tier| Forbidden403
  Action -->|Platform Admin on clinical hospital operation| ServiceDenied
  PlatformActions --> GlobalAccounts
  PlatformActions --> DoctorVerification
  PlatformActions --> AllHospitalSettings
  PlatformActions --> GlobalMatrix
  HospitalActions --> LocalStaffing
  HospitalActions --> LocalDepartments
  HospitalActions --> MaskedPatients
  HospitalActions --> AppointmentOversight
  PlatformActions --> AuditAll
  HospitalActions --> AuditLocal
  Forbidden403 --> AdminOverview
  ServiceDenied --> AdminOverview
```

## I. Workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Either admin scope | Login and resolve scope | Login | Auth/session + admin scope resolver | Session and scope grants | Shared `/admin` shell | Invalid login, MFA failure, or no/ambiguous scope | IMPLEMENTED | `backend/src/shared/authz/admin-scope.service.ts:1-29`; `backend/src/modules/auth/services/login.service.ts:289-313` |
| 2 | Platform Admin | Create/update hospital | Hospitals | `POST/PATCH /hospitals*` with `@PlatformScope()` | Hospital status/config | Hospital updated | Hospital Admin receives 403 | IMPLEMENTED | `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:100-121` |
| 3 | Either scope | Configure department | Hospital settings | `/hospitals/:id/departments*`, `@HospitalScope()` | Hospital department records | Local departments updated | Hospital ID mismatch/permission denied | IMPLEMENTED | `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:225-285` |
| 4 | Either scope | Start/end local staff affiliation or doctor employment | Staffing | `/hospitals/:id/*affiliations*` or `doctor-employments`, `@HospitalScope()` | Hospital standing and session effects | Local access begins/ends | Wrong hospital, duplicate active standing | IMPLEMENTED | `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-101` |
| 5 | Platform Admin | Invite admin/reception/laboratory/pharmacy account; change account status or role | User administration | Admin invitation; `PATCH /admin/users/:id` (platform default tier) | Invite/account role/active state | Account lifecycle action | Hospital Admin receives 403; doctors/custom roles are not invite roles; unsupported role/invalid state | IMPLEMENTED | `backend/src/modules/auth/controllers/admin-invitation.controller.ts:46-63`; `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-53`; `backend/src/modules/users/controllers/platform-user.controller.ts:60-125` |
| 6 | Platform Admin | Verify/suspend doctor | Doctor administration | `/doctors/:id/*` with `doctors.verify/manage`; platform-default tier | Verification/practice status | Doctor decision | Hospital Admin receives 403; preconditions fail | IMPLEMENTED backend; UI partial | `backend/src/modules/doctors/controllers/admin-doctor.controller.ts:45-169` |
| 7 | Either scope | Create local custom role | Access / Roles | `POST /roles`, `@HospitalScope()` | Hospital-scoped role + copied base grants | Role created; assigning it to an account is a separate platform-tier operation | Invalid base/hospital; no client workspace | PARTIALLY_IMPLEMENTED | `backend/src/modules/users/controllers/roles.controller.ts:111-115`; `backend/src/modules/users/services/roles.service.ts:270-346` |
| 8 | Platform Admin | Edit global matrix or user overrides | Access / Roles | `/roles/matrix`, `/users/:id/permissions`, `@PlatformScope()` | Role permissions/overrides/version | Effective grant changes after session refresh | Hospital Admin receives 403; lock/ceiling denies grant | IMPLEMENTED | `backend/src/modules/users/controllers/roles.controller.ts:77-139`; `backend/src/shared/authz/permission-resolver.service.ts:57-84` |
| 9 | Hospital Admin | View patients / oversee appointments | Patients / Appointments | `GET /patients`; `/admin/appointments/*`, hospital scope | Read-only masked data or appointment events | Own-hospital operational view/action | Platform Admin sees no directory and is refused appointment oversight | IMPLEMENTED | `backend/src/modules/patients/services/patient.service.ts:675-700`; `backend/src/modules/appointments/services/appointment-oversight.service.ts:96-108` |
| 10 | Either scope | Review audit events | Audit | `GET /audit-events`, `@HospitalScope()` | Read audit ledger | Platform sees all; hospital admin own hospital | Cross-hospital filter violation | IMPLEMENTED | `backend/src/modules/audit/controllers/audit.controller.ts:35-63`; `backend/src/modules/audit/services/audit-query.service.ts:46-50` |

## J. Screens
The shared `/admin` shell includes overview/clinic and navigation to doctors, patients, appointments, communications, logs, reports, roles, hospital settings and preferences. Frontend availability is not an authorization grant. Backend distinguishes scopes as above; reports are not granted by current admin ceiling, and some shared-shell surfaces may return forbidden/unavailable states.

## K. Unimplemented
- Hospital Admin and Platform Admin have different backend workflows despite sharing a frontend role and dashboard.
- Department association exists, but no general department-role or department-authorization scope was found.
- Custom roles resolve in backend but have no supported web/mobile workspace or invitation flow.
