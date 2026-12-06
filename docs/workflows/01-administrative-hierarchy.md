# Administrative Hierarchy and Authority

## Classification

The actual identity remains the single authentication role code `admin`. The authority distinction is an independently resolved administrative scope, backed by different database records. It is not a second/third role enum.

| Candidate level | Actual implementation category | Authentication role? | Scope or membership? | Job title / department? | Classification |
|---|---|---:|---:|---:|---|
| Platform Administrator | Explicit administrative scope | No; role is `admin` | Active `platform_admin_grants` row | No | IMPLEMENTED |
| Hospital Administrator | Hospital administrative scope | No; role is `admin` | Active `hospital_role_assignments` row with `admin` role at one hospital | No | IMPLEMENTED |
| System Administrator | No distinct code/scope found | No | No | No | NOT_FOUND as a separate level; use “Platform Admin” only when referring to the implemented platform scope |
| Hospital Manager | No distinct role/scope found | No | No manager assignment type | A free-text title may say manager, but title conveys no authority | NOT_FOUND |
| Department Administrator | No role/scope/assignment model found | No | No department admin membership | No | NOT_FOUND |
| Department Manager | No role/scope/assignment model found | No | No department manager membership | Department head is a staff reference, not a role | NOT_FOUND |
| Department head | `Department.headStaffId` reference | No | Not an authorization assignment | Can identify a staff member as head | IMPLEMENTED as a data relationship only |
| Nurse | Seeded authentication role and staff job position | Yes | Hospital staff affiliation, but no default capability bundle | Yes | IMPLEMENTED as role/position; no default permissions or workspace |
| Receptionist | Staff-position enum value / alias | No separate auth code | Staff affiliation has role `reception` | Yes | IMPLEMENTED alias, not a separate admin level |

Evidence:

- `backend/prisma/schema/03-identity.prisma:43-85`: user account has one `roleId`.
- `backend/prisma/schema/02-lookups.prisma:30-57`: open string role code, optional base role, hospital scope for custom roles.
- `backend/prisma/schema/15-controlled-access.prisma:111-134`: explicit Platform Admin grant and scope exclusivity rationale.
- `backend/prisma/schema/14-multihospital.prisma:88-112`: hospital role assignment, one active hospital role per user.
- `backend/src/shared/authz/admin-scope.service.ts:1-29`: only `platform`, `hospital`, `none`.
- `backend/prisma/schema/02-lookups.prisma:173-195` and `backend/prisma/schema/04-people.prisma:195-228`: department head and staff job-position fields.
- `backend/prisma/schema/04-people.prisma:160-167`: administrator profile `title` is free text and has no authorization semantics.
- `backend/prisma/schema/01-enums.prisma:665-673`: staff-position enum, not auth role.
- `backend/prisma/seed/permissions.ts:160-219`: seven seeded sign-in role codes, including nurse and patient.

## Authentication role counts

**Seven seeded authentication role codes**, plus an open-ended number of custom role rows:

`admin`, `doctor`, `reception`, `laboratory`, `pharmacy`, `nurse`, `patient`.

Guest/visitor is an unauthenticated user category, not an authentication role and not part of this count.

`receptionist` is not an eighth code: the seed explicitly says it is the `StaffRole` spelling/alias for `reception`. Custom role codes extend the database role set, but the frontend's standard auth/workspace union is the five staff values `doctor`, `admin`, `reception`, `laboratory`, `pharmacy`; patient app recognizes only patient. Evidence: `backend/prisma/seed/permissions.ts:150-158,160-219`, `frontend/src/types/auth/index.ts:15-18`, `frontend/src/api/endpoints/auth.ts:132-145`, `patient-app/src/features/auth/eligibility.ts:61-67`.

## The two administrative scopes

| Scope | How obtained | Effective reach |
|---|---|---|
| `platform` | Active explicit grant for a user with `role === 'admin'` | Platform/organizational administration across hospitals; no standing PHI |
| `hospital` | Exactly one active hospital assignment for a user with `role === 'admin'` | That hospital only; no hospital switching |
| `none` | Not an administrative scope | Denied on administrative routes |

The database enforces scope exclusivity; the context resolver independently fails closed on more than one hospital assignment or simultaneous platform and hospital scope. There is no implicit Platform Admin when the hospital assignment is missing. Evidence: `backend/prisma/schema/15-controlled-access.prisma:111-134`, `backend/src/shared/authz/hospital-context.service.ts:61-92`, `backend/src/shared/authz/admin-scope.service.ts:22-66`.

The route guard defaults administrative routes to **platform tier**. Hospital Admin can pass only when the route carries `@HospitalScope()`; the service must still apply a hospital filter. Platform Admin passes either tier, but some hospital clinical operations intentionally reject platform scope. Evidence: `backend/src/shared/authz/authz.decorators.ts:80-96`, `backend/src/shared/authz/authorization.guard.ts:154-169`, `backend/src/shared/authz/authorization.guard.spec.ts:326-364`.

## Administrative authority matrix

Status definitions: **Allowed** means an implemented path is permitted within the stated scope; **Conditional** means a capability, scope or workflow precondition applies; **Denied** means the current backend policy or explicit service refusal blocks the action; **Not implemented** means no supporting API/workflow was found; **Unknown** means evidence is insufficient.

| Authority | Platform Admin | Hospital Admin | Backend enforcement and evidence |
|---|---|---|---|
| Create/update/suspend hospitals | **Allowed**, all hospitals | **Denied** | `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:61-122`; `backend/src/modules/hospitals/services/hospital-admin.service.ts:4-12`. |
| Read hospital | **Allowed**, any | **Allowed**, own only | `@HospitalScope`; `requireHospital` checks scope and ID. `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:66-90`; `backend/src/shared/authz/admin-scope.service.ts:43-56`. |
| Create/update departments, clinics, locations | **Allowed**, any hospital | **Allowed**, own hospital | Routes are `@HospitalScope`; service calls `requireHospital`. `backend/src/modules/hospitals/controllers/hospital-admin.controller.ts:124-285`; `backend/src/modules/hospitals/services/hospital-admin.service.ts:4-12,185-220,364-398`. No department-admin role exists. |
| Invite admin/reception/laboratory/pharmacy account | **Allowed** | **Denied** by platform-default route tier | `POST /auth/admin-invitations` requires `roles.manage` but is not `@HospitalScope`; invitation enum lists four roles. `backend/src/modules/auth/controllers/admin-invitation.controller.ts:52-63`; `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-53`; guard default `backend/src/shared/authz/authorization.guard.ts:154-169`. |
| Invite a doctor | **Not implemented** as an invitation path | **Not implemented** | Doctors self-register, then enter verification; invitation schema intentionally excludes doctor. `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-43`; `backend/src/modules/auth/services/registration.service.ts:65-83`. |
| Suspend/reactivate any user account | **Allowed**, via account active flag; platform-wide account panel | **Denied** | `PATCH /admin/users/:id` uses `roles.manage`, no `@HospitalScope`; active=false sets inactive and true reactivates. `backend/src/modules/users/controllers/platform-user.controller.ts:44-125`; `backend/src/modules/users/services/platform-user.service.ts:166-221,319-324`. |
| End local staff affiliation / doctor employment | **Allowed**, any hospital | **Allowed**, own hospital | Routes use `@HospitalScope`; service `requireHospital`. Ending affiliation/employment revokes sessions/standing. `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-101`; `backend/src/modules/hospitals/services/hospital-staffing.service.ts:5-15,68-110,200-227`. |
| Transfer doctor across hospitals | **Allowed** | **Denied** | Transfer is `@PlatformScope`; service disallows Hospital Admin cross-tenant movement. `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:70-82`; `backend/src/modules/hospitals/services/hospital-staffing.service.ts:5-15,159-190`. |
| Assign/revoke Hospital Admin | **Allowed** | **Denied** | `@PlatformScope` endpoints. `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:103-127`. |
| Grant/revoke Platform Admin | **Allowed**, no self grant/revoke; last active grant protected | **Denied** | `@PlatformScope`; service enforces no-self and last-admin invariants. `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:129-151`; `backend/src/modules/hospitals/services/hospital-staffing.service.ts:5-15,327-380`. |
| Change an existing user's authentication role | **Allowed**, existing role only and same-hospital check for custom role | **Denied** | `PATCH /admin/users/:userId` is platform-tier; service resolves `roleId`, checks custom role hospital membership, ends sessions. `backend/src/modules/users/controllers/platform-user.controller.ts:44-125`; `backend/src/modules/users/services/platform-user.service.ts:166-221,254-305`. |
| Create/list hospital custom roles | **Allowed**, must specify target hospital | **Allowed**, own hospital only | `/roles` is `@HospitalScope`; `RolesService` binds custom role to scope hospital. `backend/src/modules/users/controllers/roles.controller.ts:49-115`; `backend/src/modules/users/services/roles.service.ts:270-346`. |
| Edit global five-role permission matrix | **Allowed** | **Denied** | `GET/PUT /roles/matrix` is `@PlatformScope`; route test confirms HAdmin denied even with capability. `backend/src/modules/users/controllers/roles.controller.ts:69-105`; `backend/src/shared/authz/authorization.guard.spec.ts:333-348`. |
| Assign per-user permission overrides | **Allowed**, any account | **Denied** | `/users/:userId/permissions` is `@PlatformScope`; locks and server ceilings still apply. `backend/src/modules/users/controllers/roles.controller.ts:119-139`; `backend/src/shared/authz/permission-resolver.service.ts:40-84`. |
| Manage/verify doctor profile | **Allowed**, platform-wide | **Denied** for verification/doctor admin controller | `/doctors` routes have `doctors.manage`/`doctors.verify`, no `@HospitalScope`, so default platform tier. `backend/src/modules/doctors/controllers/admin-doctor.controller.ts:58-169`; guard `backend/src/shared/authz/authorization.guard.ts:154-169`. |
| Start/end doctor employment at one hospital | **Allowed**, any hospital | **Allowed**, own hospital | `doctor-employments` routes are `@HospitalScope`; cross-hospital transfer remains platform-only. `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-82`. |
| Manage reception/lab/pharmacy staff roster | **Allowed**, any hospital | **Allowed**, own hospital | Start/end staff affiliation uses `roles.manage` + `@HospitalScope`; see `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:84-101`. Account invitation and role/status change remain platform-tier. |
| View patient directory | **Conditional**: directory is empty for Platform Admin | **Allowed**, masked and own hospital | `GET /patients` has `@HospitalScope`; service returns no patient reach for platform tenant and hospital reach for Hospital Admin. `backend/src/modules/patients/controllers/patient.controller.ts:81-90`; `backend/src/modules/patients/services/patient.service.ts:675-700`. |
| Manage patient account link | **Conditional**, hospital scope required per target | **Conditional**, own hospital only | `/patients/:id/account-link` has `patients.manageAccounts` + `@HospitalScope`; role service enforces target hospital. `backend/src/modules/patients/controllers/patient-account-link.controller.ts:16-28`. |
| Access clinical records / prescriptions / lab PHI | **Denied** standing access; exceptional-access flow is separate | **Denied** standing access; exceptional-access governance is separate | Admin policy strips PHI capabilities from role; `ADMIN_DENIED_PHI`. `backend/src/shared/authz/authz-policy.ts:29-42,105-115`; controlled access service `backend/src/modules/controlled-access/services/controlled-access.service.ts:8-32`. |
| Appointment oversight, reassignment, administrative cancellation | **Denied** operational access despite admin capabilities | **Allowed**, own hospital | Controller is hospital-tier and oversight service refuses callers without hospital tenant, including Platform Admin. `backend/src/modules/appointments/controllers/admin-appointment.controller.ts:68-116`; `backend/src/modules/appointments/services/appointment-oversight.service.ts:96-108`. |
| Create prescriptions | **Denied** | **Denied** | Admin ceiling excludes prescription capability; only clinical categories can hold it; prescription routes require it. `backend/src/shared/authz/authz-policy.ts:105-143`; `backend/src/modules/pharmacy/controllers/prescription.controller.ts:60`. |
| Review lab orders/results | **Denied** | **Denied** | Admin ceiling excludes `labs.review`; lab routes require it. `backend/src/shared/authz/authz-policy.ts:105-143`; `backend/src/modules/labs/controllers/lab-order.controller.ts:86`. |
| View reports/analytics | **Denied** by current seeded/admin ceiling | **Denied** | Report endpoints require `appointments.manageOwn`; `admin` ceiling excludes it. `backend/src/modules/reports/controllers/reports.controller.ts:51`; `backend/src/modules/reports/controllers/analytics.controller.ts:39`; `backend/src/shared/authz/authz-policy.ts:105-115`. |
| Manage integrations/system settings | **Allowed** | **Denied** | Requires admin-only capability and platform tier. `backend/src/modules/platform-settings/controllers/platform-settings.controller.ts:56-149`; policy `backend/src/shared/authz/authz-policy.ts:44-52`. |
| View audit events | **Allowed**, all hospitals | **Allowed**, hospital-filtered | `GET /audit-events` uses `@HospitalScope`; repository query obtains `hospitalFilterFor`. `backend/src/modules/audit/controllers/audit.controller.ts:35-63`; `backend/src/modules/audit/services/audit-query.service.ts:46-50,70-78`. |
| Export audit events | **Allowed** | **Denied** by platform-default tier | `logs.export` route has no `@HospitalScope`; guard defaults it to platform tier. `backend/src/modules/audit/controllers/audit.controller.ts:65-82`; `backend/src/shared/authz/authorization.guard.ts:154-169`. |
| Access organizational data across hospitals | **Allowed**, platform scope | **Denied**, except no cross-hospital action | `hospitalFilterFor` returns null for platform and one hospital ID for hospital admin. `backend/src/shared/authz/admin-scope.service.ts:58-66`. |
| Access clinical data across hospitals | **Denied** as standing access | **Denied** beyond own hospital, and no default PHI access within it | `backend/src/shared/authz/authz-policy.ts:29-42`; patient directory scope `backend/src/modules/patients/services/patient.service.ts:675-700`; tenant scope uses trusted context. |

### Important distinction: account deactivation vs local clinical standing

Platform Admin can deactivate/reactivate account status through `/admin/users`. Hospital Admin cannot change that global account status via the platform user route, but can end local employment/affiliation; that removes the hospital standing and revokes sessions as implemented by staffing service. These are distinct operations, not synonyms for “suspend staff.” Evidence: `backend/src/modules/users/services/platform-user.service.ts:166-221`, `backend/src/modules/hospitals/services/hospital-staffing.service.ts:5-15`.

## Seven authentication roles: backend defaults and boundaries

| Role | Default capabilities | Main backend functions | Scope / restrictions |
|---|---|---|---|
| Doctor | 10 seeded grants (see `01-roles-and-permissions.md`) | Clinical patients, appointment management, records, prescription, labs, messaging, AI | One active hospital employment. Patient access is care-assignment/hospital constrained; no admin capabilities. |
| Administrator | Admin seed, then PHI stripped by policy | Platform/hospital administration depending explicit scope; exceptional access separately | Platform Admin can cross hospitals organizationally; Hospital Admin confined to one; neither has standing PHI. |
| Reception | 5 default grants | Hospital appointment oversight, queue/waiting-room operations, masked patient list, reschedule queue | Active affiliation and hospital scope. No clinical authoring, prescribing or lab review by role ceiling. |
| Laboratory | 4 default grants | Lab catalogue/orders/results/review | Active hospital affiliation. Can view records and labs, not author records/prescribe. |
| Pharmacy | 2 default grants | Patient directory and messaging by default; prescription endpoints require a capability outside pharmacy ceiling | Active hospital affiliation. No implemented dedicated pharmacy role prescription workspace. |
| Nurse | No default grants; only explicit per-user override within nurse ceiling | No nurse-specific workflow; potentially generic APIs only when individually granted | Active hospital staff affiliation required for protected staff operations; no supported client workspace. |
| Patient | No staff capabilities; self/ownership-scoped routes | Patient self-service API and patient app | Patient record/link determines access to record-backed workflows; no staff workspace. |

Evidence: grants in `backend/src/shared/authz/permission-catalogue.ts:235-275`; ceilings in `backend/src/shared/authz/authz-policy.ts:105-143`; routes in `frontend/src/app/router/index.tsx:260-348`; endpoint decorators in `backend/src/modules/appointments/controllers/admin-appointment.controller.ts:68-116`, `backend/src/modules/labs/controllers/lab-order.controller.ts:80-90`, and `backend/src/modules/pharmacy/controllers/prescription.controller.ts:55-65`.

### Workspaces, screens and representative API access

| Role | Web/mobile screens | Representative API access | Backend authorization and organizational boundary |
|---|---|---|---|
| Doctor | Web `/doctor`: overview, patients, appointments, medical records, labs, prescriptions, AI, messaging, notifications, reports and settings. Patient app rejects doctor identities. | `/dashboard/doctor`, `/patients`, `/appointments`, `/medical-records`, `/lab-orders`, `/prescriptions`, `/ai/conversations` | APIs require the corresponding capabilities; doctor access also requires active clinical standing and patient/care scope. Sources: `frontend/src/app/router/index.tsx:408-438`; `backend/src/modules/dashboard/controllers/doctor-dashboard.controller.ts:40-41`; `backend/src/modules/patients/controllers/patient.controller.ts:81-90`; `backend/src/modules/appointments/controllers/appointment.controller.ts:66-67`; `backend/src/modules/medical-records/controllers/record.controller.ts:77-78`; `backend/src/modules/labs/controllers/lab-order.controller.ts:86-87`; `backend/src/modules/pharmacy/controllers/prescription.controller.ts:60-61`; `backend/src/modules/ai/controllers/ai-conversation.controller.ts:50`. |
| Administrator | Shared web `/admin` shell for Platform and Hospital Admin; no admin mobile workspace. | Hospital, department, staffing, user, role, doctor verification, patient-link, appointment oversight, audit and settings routes described in the [administrative authority matrix](01-administrative-hierarchy.md#administrative-authority-matrix). | Role remains `admin`; route tier and the service determine whether platform scope, a matching hospital or neither may proceed. There is no standing PHI access. Sources: `frontend/src/app/router/index.tsx:444-464`; `backend/src/shared/authz/authorization.guard.ts:154-169`; `backend/src/shared/authz/authz-policy.ts:29-42,105-115`. |
| Patient | Patient mobile app only; no web staff workspace. | Patient self-service endpoints under `/me/*` and patient discovery/booking endpoints. | Patient role has no capability grants; self-service authorization derives from patient ownership/link scope. Sources: `patient-app/src/navigation/RootNavigator.tsx:61-94`; `backend/src/shared/authz/authz-policy.ts:131`; `backend/src/shared/authz/patient-self-scope.service.ts:1-30`. |
| Reception | Web `/reception`: home, masked patient directory, appointment oversight, queue, waiting room, reschedule-request queue and settings. | `/patients`, `/admin/appointments`, read-only `/administration/queue` and `/administration/waiting-room`, `/appointments/reschedule-requests` | Default appointment reassign and own-appointment capabilities; hospital context is used for appointment/reschedule operations. Queue and waiting-room API admits reception to those reads only; it does not grant other administration endpoints. Sources: `frontend/src/app/router/index.tsx:240-330`; `backend/src/modules/patients/controllers/patient.controller.ts:81-90`; `backend/src/modules/appointments/controllers/admin-appointment.controller.ts:68-72`; `backend/src/modules/administration/controllers/administration.controller.ts:286-322`; `backend/src/modules/appointments/controllers/reschedule-request.controller.ts:25-45`. |
| Laboratory | Web `/laboratory`: home, test catalogue, masked patient directory and settings. No separate order/review route was found in the laboratory workspace. | `/lab-tests`, `/lab-orders` endpoints exist. | Both endpoint families require `labs.review`, seeded for laboratory; hospital affiliation and the relevant service scope still apply. The UI/API end-to-end ordering/review workflow remains partial. Sources: `frontend/src/app/router/index.tsx:332-346`; `backend/src/modules/labs/controllers/lab-test.controller.ts:29-30`; `backend/src/modules/labs/controllers/lab-order.controller.ts:86-87`; `backend/prisma/seed/permissions.ts:212-215`. |
| Pharmacy | Web `/pharmacy`: home, masked patient directory and settings only; no dedicated prescription-detail/dispensing route. Patient app rejects pharmacy identities. | Prescription and medication API families exist, but `/prescriptions` requires `prescriptions.create`. | Pharmacy's server ceiling does not include `prescriptions.create`; a default pharmacy identity cannot use these prescription routes. Existing prescription/dispensing backend capabilities do not constitute a pharmacy workspace. Sources: `frontend/src/app/router/index.tsx:348`; `backend/src/modules/pharmacy/controllers/prescription.controller.ts:60-61`; `backend/src/modules/pharmacy/controllers/medication.controller.ts:27-28`; `backend/src/shared/authz/authz-policy.ts:135-137`. |
| Nurse | No nurse web route tree and not eligible for patient mobile. | No dedicated nurse API workspace; only endpoints whose capability and standing checks pass could be called. | No default grants; a per-user override can grant only capabilities within the nurse ceiling, with hospital staff standing still required. Sources: `frontend/src/types/auth/index.ts:15-18`; `frontend/src/api/endpoints/auth.ts:132-145`; `backend/src/shared/authz/authz-policy.ts:127`; `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`. |

The five-role matrix does not imply that every capability has a screen. In particular, pharmacy has a shell but no prescription workflow, and laboratory has backend order APIs but a limited staff workspace. Conversely, front-end route presence does not bypass backend capability, role, hospital or patient/care-scope checks.

## Department boundary: what is and is not enforced

**No general department-level authorization boundary was found.** Authentication scope resolves at hospital level; `AdminScopeService` has no department scope, and there is no `@DepartmentScope()` decorator or department-admin role. Department references on hospital employment and staff affiliation are constrained to the same hospital by composite foreign keys, but those relations do not themselves grant/restrict API permissions by department. Evidence: `backend/src/shared/authz/hospital-context.service.ts:35-92`, `backend/src/shared/authz/admin-scope.service.ts:22-66`, `backend/src/shared/authz/authz.decorators.ts:80-96`, `backend/prisma/schema/14-multihospital.prisma:4-86`.

This is not a statement that every clinical read ignores department: doctor/patient care scope and hospital/RLS checks apply. It means **department membership is not a general authorization scope** comparable to hospital scope; departmental filtering would need endpoint-specific evidence.

## Unresolved authorization decisions

See [DEC-009 through DEC-017](09-product-owner-decisions.md#dec-009-custom-roles) for the decisions on custom role usability, hospital-admin provisioning, departmental access and administrative authority.

