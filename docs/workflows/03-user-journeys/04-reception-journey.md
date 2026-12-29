# JRN-104: Reception Journey

## 1. Purpose and scope

Reception is a hospital-affiliated staff role for front-desk appointment and queue operations. This document distinguishes the live backend permissions from the available web screens, which can use fixture/demo data.

**Status:** Reception authentication, hospital standing, masked directory, appointment oversight, reschedule queue, and queue/waiting-room reads are present. The complete live operational UI varies by feature. Reception does not have clinical authoring, prescribing, lab review, patient-record linking, or unrestricted administration authority.

## 2. Role identity and access boundaries

- Authentication role: `reception`; application: staff web workspace `/reception`.
- Default permissions include `patients.view`, `appointments.manageOwn`, `appointments.reassign`, `messages.send`, and `communications.viewMetadata`. Runtime policy/route decorators can narrow them; admin may configure/revoke only within role ceiling.
- Active hospital staff affiliation is required for hospital operations. A department reference does not create a department authorization boundary.
- Patient directory identity remains masked; Reception has no `patients.revealIdentity`.
- The directory is searched by Patient ID or by a whole name, and takes no other filter. A phone number or an MRN is not a search term.
- The reschedule-request queue shows the same masked name, MRN and phone, with the Patient ID. A patient's note is not shown, only that the patient left one for the doctor.
- The appointment oversight route uses `appointments.reassign`; administrative cancel is separately gated by `appointments.cancelAdministratively`.
- Reception can read its hospital's queue/waiting-room endpoints, but their write endpoints remain Admin-only. It cannot link a Patient record because `patients.manageAccounts` is outside the Reception ceiling.

Evidence: `backend/src/shared/authz/authz-policy.ts:105-143`; `backend/prisma/seed/permissions.ts:201-210`; `frontend/src/app/router/index.tsx:230-330`; `backend/src/modules/administration/controllers/administration.controller.ts:270-345`.

## 3. Preconditions and entry conditions

1. A Platform Admin invitation or existing account provides a Reception identity; public registration does not create Reception accounts.
2. Hospital Admin or Platform Admin creates/maintains the local staff affiliation. Invitation/account status and local affiliation are distinct.
3. Login/session resolves `reception`; the staff route tree requires that role. Protected operations additionally need hospital standing, capability, and resource checks.

## 4. Stage 1 — Account provisioning, affiliation, and login

```mermaid
flowchart TD
  Start[Reception identity needed] --> Account{Supported account exists?}
  Account -->|No| Invite[Platform Admin invites Reception]
  Invite --> Accepted{Invite valid and accepted?}
  Accepted -->|No| Refuse[No usable account]
  Accepted -->|Yes| User[Reception account activated]
  Account -->|Yes| User
  User --> Affiliation{Active hospital affiliation?}
  Affiliation -->|No| LocalAdmin[Admin starts local affiliation]
  LocalAdmin --> Login[Reception signs in]
  Affiliation -->|Yes| Login
  Login --> Auth{Credentials/session valid?}
  Auth -->|No| Refuse
  Auth -->|Yes| Workspace[Open /reception]
  Workspace --> End[Hospital-scoped workspace]
  Refuse --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Platform Admin | Platform scope; invitation privilege | Invite a Reception user | Creates invite from supported role enum | No account/invite | Pending invitation | `roles.manage`, platform-tier route | Admin invitation page | `POST /auth/admin-invitations` | Hospital Admin denied; invite invalid/duplicate | IMPLEMENTED backend |
| 2 | Reception invitee | Valid invitation | Accept invite and activate account | Consumes invitation; account becomes eligible for login | Invited | Active Reception identity | One-time invite token | Accept invitation | `/auth/admin-invitations/accept`, `/activate` | Expired/used invite, activation failure | IMPLEMENTED |
| 3 | Hospital Admin or Platform Admin | User and target hospital in scope | Start/end local staff affiliation | Establishes or ends hospital standing; this does not globally suspend account | No/current affiliation | Active or ended affiliation | `roles.manage` + `@HospitalScope()` | Admin staffing screen | `/hospitals/:hospitalId/staff-affiliations` and `.../:affiliationId/end` | Wrong hospital, duplicate/invalid standing | BACKEND_IMPLEMENTED; UI varies |
| 4 | Reception | Account eligible; active affiliation for protected workflows | Sign in and open staff home | Creates session and enters role workspace | Unauthenticated | Authenticated Reception session | Role/auth; per-feature permissions checked separately | `/login` → Reception home | `/auth/login`, `/auth/session`; `frontend/src/app/router/index.tsx` | Invalid/locked account, OTP/session issue, missing standing later returns 403 | IMPLEMENTED |

## 5. Stage 2 — Patient lookup and masked directory

```mermaid
flowchart TD
  Start[Open Reception patients] --> Guard{patients.view and Reception role?}
  Guard -->|No| Denied[Hide route or 403]
  Guard -->|Yes| Context{Active hospital context?}
  Context -->|No| Denied
  Context -->|Yes| Search[Search scoped directory]
  Search --> Match{Patient in permitted hospital scope?}
  Match -->|No| Empty[Return empty or concealed result]
  Match -->|Yes| Mask[Render masked patient information]
  Mask --> Reveal{Reveal capability granted?}
  Reveal -->|No| End[Continue with masked information]
  Reveal -->|Yes| RevealGate[Separate elevation and audit check]
  RevealGate --> End
  Empty --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Reception | `patients.view`, active hospital affiliation | Open/search Patient directory | Returns directory records allowed for the hospital; masks identity for Reception | No directory data | Masked search results | `patients.view`, hospital scope | `/reception/patients` | `GET /patients`; `PatientController` / `PatientService` | Missing grant/affiliation, wrong hospital, concealed/not found | PARTIALLY_IMPLEMENTED: UI/data adapter mixed |
| 2 | Reception | Patient row returned | Open allowed summary | Shows masked data; no clear-identity reveal path is granted by default | Masked row | Masked summary | No `patients.revealIdentity` grant | Shared masked directory | Reveal endpoint requires separate permission and audited/elevated checks | Clear identity remains denied | IMPLEMENTED boundary |

No Reception patient-creation or account-linking workflow is asserted here. `patients.manageAccounts` is an Admin-only capability and link endpoint is separately guarded. Evidence: `backend/src/modules/patients/controllers/patient.controller.ts:81-159`; `patient-account-link.controller.ts:16-46`; `authz-policy.ts:105-143`.

## 6. Stage 3 — Appointment oversight

```mermaid
flowchart TD
  Start[Open Reception appointments] --> Route{appointments.reassign granted?}
  Route -->|No| Denied[Route unavailable or 403]
  Route -->|Yes| List[Load hospital appointment oversight]
  List --> Select{Choose row/action}
  Select -->|View| Detail[Show scoped appointment]
  Select -->|Reassign| Reassign[Choose eligible Doctor/slot]
  Select -->|Administrative cancel| CancelGate{cancelAdministratively granted?}
  CancelGate -->|No| ReadOnly[No cancel action]
  CancelGate -->|Yes| Cancel[Submit cancel with required reason]
  Reassign --> Check{Hospital, slot and state valid?}
  Cancel --> Check
  Check -->|No| Conflict[Return 403/404/409]
  Check -->|Yes| Save[Persist operational action/event]
  Detail --> End[Refresh view]
  ReadOnly --> End
  Conflict --> End
  Save --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Reception | `appointments.reassign`; hospital scope | Open appointment oversight list/detail | Loads hospital-filtered appointment data | Existing appointments | Scoped list/detail | `appointments.reassign` + `@HospitalScope()` | `/reception/appointments` | `GET /admin/appointments`, `/summary`; `AppointmentOversightService` | Missing capability/context, wrong hospital | PARTIALLY_IMPLEMENTED UI; backend path exists |
| 2 | Reception | Appointment action available and local scope valid | Reassign appointment to eligible Doctor/slot | Validates target/same operational scope; updates assignment and event | Existing appointment | Reassigned appointment | `appointments.reassign` | Appointment oversight detail | `POST /admin/appointments/:appointmentId/reassign` | No valid slot/Doctor, invalid state, stale concurrent update | BACKEND_IMPLEMENTED; UI mixed |
| 3 | Reception | Separate administrative-cancel grant and cancellation category/reason | Cancel administratively | Applies cancellation policy and records event | Active appointment | Cancelled | `appointments.cancelAdministratively` also required | Appointment oversight detail | `POST /admin/appointments/:appointmentId/cancel-administratively` | Capability absent, invalid reason/status, scope failure | BACKEND_IMPLEMENTED; UI action gated |

## 7. Stage 4 — Reschedule request queue

```mermaid
flowchart TD
  Start[Open Reception reschedule queue] --> Guard{appointments.manageOwn granted?}
  Guard -->|No| Denied[403 or route guard]
  Guard -->|Yes| Queue[Load requests for Doctor's hospital]
  Queue --> Pending{Request still pending and in scope?}
  Pending -->|No| Stale[Show stale/closed state]
  Pending -->|Yes| Decide{Approve or reject?}
  Decide -->|Approve| Approve[Validate replacement slot and update appointment]
  Decide -->|Reject| Reject[Record rejection; preserve original appointment]
  Approve --> End[Refresh request and appointment]
  Reject --> End
  Stale --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Reception | Active hospital context and `appointments.manageOwn` | List pending requests | Returns the receptionist's hospital queue; no client-supplied hospital picker | Requests pending/other | Scoped queue | `appointments.manageOwn`; `PhiRead` plus hospital relation | `/reception/reschedule-requests` | `GET /appointments/reschedule-requests` | Missing hospital scope, missing grant, wrong Doctor/hospital relation | IMPLEMENTED backend and route; client integration varies |
| 2 | Reception | Request pending; replacement/decision valid | Approve or reject | Approval applies an allowed same-book change; rejection records decision without silently moving appointment | Request pending; appointment unchanged | Request approved/rejected; appointment changes only on approval | Same permission and hospital scope | Reschedule request detail | `POST /appointments/reschedule-requests/:requestId/approve` or `/reject` | Expired/withdrawn request, stale/invalid slot, invalid state | IMPLEMENTED backend; UI mixed |

Reschedule request `pending` is distinct from appointment state. Requests expire after 48 hours as `superseded`; a rejected/withdrawn/expired request leaves the original appointment in place. Evidence: `backend/src/modules/appointments/controllers/reschedule-request.controller.ts:25-85`; `reschedule-request.service.ts`; `patient-appointment.policy.ts`.

## 8. Stage 5 — Queue and waiting-room views

```mermaid
flowchart TD
  Start[Open Queue or Waiting Room] --> Fetch[Request hospital-scoped read]
  Fetch --> ReadAllowed{Reception role and hospital scope?}
  ReadAllowed -->|No| Denied[403 or scope denial]
  ReadAllowed -->|Yes| Render[Render queue/waiting-room data]
  Render --> Action{Attempt operational write?}
  Action -->|No| End[Read view]
  Action -->|Yes| WriteCheck{Admin role?}
  WriteCheck -->|No| Denied
  WriteCheck -->|Yes| AdminWrite[Admin-only queue/waiting-room write]
  AdminWrite --> End
  Denied --> End
```

Reception screens exist for Queue and Waiting Room. Backend explicitly widens only `GET /administration/queue` and `GET /administration/waiting-room` to `admin`/`reception`; queue advance/assign/remove and waiting-room call/seat routes retain class-level Admin role access. Do not describe a Reception write action from the presence of a screen.

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Reception | Active hospital affiliation | Open queue or waiting-room list | Reads local queue/waiting-room data | Current queue | Current list rendered | `reception` role + `@HospitalScope()` | `/reception/queue`, `/reception/waiting-room` | `GET /administration/queue`, `/waiting-room` | Missing hospital context or no data | PARTIALLY_IMPLEMENTED; adapter may be demo/live |
| 2 | Reception | UI exposes an operational write affordance | Attempt queue/waiting-room mutation | Backend role gate denies Reception; write is not supported by this role | Queue unchanged | No mutation | Admin role is required by controller; Hospital scope alone is insufficient | Same screens | POST queue advance/assign/remove; waiting-room call/seat | 403 | NOT_IMPLEMENTED for Reception writes |

Evidence: `backend/src/modules/administration/controllers/administration.controller.ts:270-345`; `frontend/src/app/router/index.tsx:230-330`; `frontend/src/features/shared-domain/clinic-operations/**`.

## 9. Other screens, notifications, and account lifecycle

| Area | Screen/API | Verified behavior | Status / limits |
|---|---|---|---|
| Staff directory | `/reception/patients` | Masked Patient list; hospital/permission checks apply. | PARTIALLY_IMPLEMENTED |
| Patient linking | No Reception permission path established | Account-link API requires `patients.manageAccounts`; this is outside Reception ceiling. | NOT_IMPLEMENTED for Reception |
| Clinical records/prescriptions/labs | No Reception route/workspace | Role ceiling excludes record view/edit, prescriptions and lab review. | DENIED |
| Messaging | Staff message routes exist | `messages.send` is a default grant, but conversation membership/recipient policy still applies. | PARTIALLY_IMPLEMENTED |
| Notifications | Shared notification screens/API may be reached where routed | Delivery channel depends on backend/provider configuration; no Reception-specific push guarantee. | NEEDS_VERIFICATION per live role flow |
| Account/security/logout | Shared auth/session functions | Refresh, logout, session/device revocation and account security are shared features, not Reception-specific operations. | IMPLEMENTED shared path |

## 10. Failure cases and end states

- Missing/ended hospital affiliation: protected local reads/actions fail; no cross-hospital context is inferred.
- Revoked capability: route may disappear or API returns 403; deep links do not grant the capability.
- Masked identity: clear identity remains unavailable without its separate permission/elevation.
- Concurrent/stale appointment/request state: backend returns validation or conflict and the screen must refresh.
- Queue and waiting-room rows: Reception reads the patient's name to check people in and call them; the Hospital Admin reads it masked ([ADR-054 §15](../../adr/ADR-054-clinical-exposure-boundaries.md)).
- Queue write: Reception is denied by backend role guard even though Queue and Waiting Room are visible.
- Mock/live seam: fixtures may show a successful interaction that does not persist to backend.

Successful outcomes are limited to scoped list reads, appointment operations whose capability/state checks pass, and reschedule decisions within the correct hospital. There is no Reception patient account link or clinical chart workflow.

## 11. Implementation status summary

| Workflow | Status |
|---|---|
| Invitation, login, role workspace | IMPLEMENTED |
| Active hospital affiliation | BACKEND_IMPLEMENTED; administrative UI varies |
| Masked Patient directory | PARTIALLY_IMPLEMENTED |
| Appointment oversight/reassignment | PARTIALLY_IMPLEMENTED overall; backend authorization/operations exist |
| Administrative cancellation | BACKEND_IMPLEMENTED; separate capability and reason; UI varies |
| Reschedule queue/decision | IMPLEMENTED backend; client integration varies |
| Queue/waiting-room list | PARTIALLY_IMPLEMENTED UI/live-loader seam |
| Queue/waiting-room mutation by Reception | NOT_IMPLEMENTED / backend denied |
| Patient linking/clinical records/prescriptions/lab review | NOT_IMPLEMENTED for Reception role |

## 12. Source evidence and related documentation

- Role/route: `frontend/src/app/router/index.tsx:230-330`; `backend/src/shared/authz/authz-policy.ts:105-143`
- Patient lookup: `backend/src/modules/patients/controllers/patient.controller.ts:81-159`; `patient.service.ts:675-700`
- Appointment oversight: `backend/src/modules/appointments/controllers/admin-appointment.controller.ts:68-130`; `appointment-oversight.service.ts`
- Reschedule: `backend/src/modules/appointments/controllers/reschedule-request.controller.ts:25-85`; `frontend/src/features/doctor/appointments/routes.tsx:54-72`
- Queue and waiting room: `backend/src/modules/administration/controllers/administration.controller.ts:270-345`
- Affiliation/account-link boundaries: `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:84-109`; `backend/src/modules/patients/controllers/patient-account-link.controller.ts:16-46`
- See [role permissions](../01-roles-and-permissions.md), [business rules](../02-business-rules-and-state-machines.md), [screen inventory](../05-screen-inventory.md), [API traceability](../06-api-and-database-traceability.md), [gaps](../08-implementation-gaps.md)
