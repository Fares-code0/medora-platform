# JRN-000: Roles and Permissions

This document describes authentication role codes, editable capabilities, runtime policy ceilings and organizational scope as separate concepts. For the administrative hierarchy and authority matrix, see [Administrative hierarchy](01-administrative-hierarchy.md).

## 1. Role counts and taxonomy

There are **seven seeded, sign-in role codes**: `admin`, `doctor`, `reception`, `laboratory`, `pharmacy`, `nurse` and `patient`. This is not a closed upper bound: `roles.code` is a `varchar` and the API creates hospital-scoped custom roles. There are five permission-matrix columns and five web role shells; these counts do not equal the role-table count. The patient is a distinct sign-in role but has no staff permission-matrix column; nurse is seeded but also has no matrix column. Evidence: `backend/prisma/seed/permissions.ts:126-160,185-219`, `backend/prisma/schema/02-lookups.prisma:30-57`, `backend/src/shared/authz/permission-catalogue.ts:31-33,290-310`, `frontend/src/types/auth/index.ts:15-18`.

Guest/visitor is unauthenticated and is not one of the seven authentication roles; public routes do not establish a role principal. Nurse has its own “no dedicated user workflow” journey because it has no supported client workspace; this is not a claim that Nurse shares a Doctor, Reception or Laboratory workflow. See [JRN-107](03-user-journeys/07-nurse-journey.md).

| Code / concept | Category | Authentication / application status | Evidence |
|---|---|---|---|
| Guest / visitor | Unauthenticated category, not an auth role | Public routes only; no role principal or permission bundle | `frontend/src/app/router/index.tsx:390-410`; public registration schema `backend/src/modules/auth/dto/register.schema.ts:127-179` |
| `patient` | Application role | Seeded; public registration; patient app only; zero capabilities, self-scoped routes | `backend/src/modules/auth/services/registration.service.ts:20-24,55-62`; seed `backend/prisma/seed/permissions.ts:219`; `backend/src/shared/authz/authz-policy.ts:131`; `patient-app/src/navigation/RootNavigator.tsx:61-94` |
| `doctor` | Authentication role + clinical profession | Seeded; public doctor registration; web `/doctor`; mobile rejects it | `backend/src/modules/auth/services/registration.service.ts:20-24,65-83`; `frontend/src/app/router/index.tsx:408-438` |
| `admin` | Authentication role | Seeded; invitation/bootstrap only; web `/admin`; requires MFA by invitation lifecycle | `backend/src/modules/auth/services/admin-invitation.service.ts:30-44`; `backend/src/modules/auth/services/login.service.ts:389-407`; `frontend/src/app/router/index.tsx:444-464` |
| `reception` | Authentication/workspace role | Seeded; invitation/staff affiliation; web `/reception` | `backend/prisma/seed/permissions.ts:201-210`; `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-43`; `frontend/src/app/router/index.tsx:260-330` |
| `laboratory` | Authentication/workspace role | Seeded; invitation/staff affiliation; web `/laboratory` | `backend/prisma/seed/permissions.ts:212-215`; `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-43`; `frontend/src/app/router/index.tsx:332-346` |
| `pharmacy` | Authentication/workspace role | Seeded; invitation/staff affiliation; web `/pharmacy` | `backend/prisma/seed/permissions.ts:216`; `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-43`; `frontend/src/app/router/index.tsx:348` |
| `nurse` | Authentication role, but outside the matrix | Seeded; can be held by a user and has a demo account; no web shell or patient-app eligibility; no default capabilities | `backend/prisma/seed/permissions.ts:217`; `backend/prisma/seed/demo-accounts.ts:202-208`; `backend/src/shared/authz/authz-policy.ts:62-71,121-127`; `frontend/src/features/admin/access/CreateRoleDialog.tsx:129-132` |
| `receptionist` | Staff position / legacy alias, not a second auth role | `StaffRole` value; seed maps this position to `reception` rather than a separate role | `backend/prisma/schema/01-enums.prisma:665-673`; `backend/prisma/seed/permissions.ts:150-158` |
| Platform Administrator | Administrative scope | `admin` auth role plus active `platform_admin_grants` row | `backend/prisma/schema/15-controlled-access.prisma:111-134`; `backend/src/shared/authz/admin-scope.service.ts:1-18` |
| Hospital Administrator | Administrative scope / hospital role assignment | `admin` auth role plus one active hospital `admin` assignment | `backend/prisma/schema/15-controlled-access.prisma:111-116`; `backend/src/shared/authz/admin-scope.service.ts:1-18` |
| System Administrator | Not a separate implemented role/scope | No `system` role code or `system` admin scope; backend calls the cross-tenant scope `platform` | `backend/src/shared/authz/permission-catalogue.ts:31`; `backend/src/shared/authz/admin-scope.service.ts:22-29` |
| Hospital/Department Manager or Department Administrator | Not found as role or scope | No such role code or department-role assignment model found. A department head and free-text staff/admin titles are not authorization roles. | `backend/prisma/schema/02-lookups.prisma:173-195`; `backend/prisma/schema/04-people.prisma:195-228`; `backend/prisma/schema/14-multihospital.prisma:4-29,62-110` |

`StaffRole` is a clinic-roster/job-position vocabulary (`doctor`, `nurse`, `receptionist`, `laboratory`, `pharmacy`), not the `users.role_id` authentication role. `StaffMember.permissions` is explicitly display text, not authorization grants. Evidence: `backend/prisma/schema/01-enums.prisma:665-673`, `backend/prisma/schema/04-people.prisma:195-228`.

## 2. Administrative scopes

The only two positive administrative scopes are `platform` and `hospital`. They are **not separate authentication roles**. Both use `roleCode === 'admin'`. `none` is the fail-closed result for an unmapped, inactive or ambiguous administrator, not a third administrative level. The database and resolver reject dual platform-plus-hospital scope and multiple hospital-admin assignments. Evidence: `backend/src/shared/authz/admin-scope.service.ts:1-29`, `backend/src/shared/authz/hospital-context.service.ts:61-92`, `backend/prisma/schema/15-controlled-access.prisma:111-134`, `backend/src/shared/authz/authorization.guard.ts:154-169`.

Administrative route tier is platform by default. A Hospital Admin is admitted only to a route explicitly marked `@HospitalScope()` and then service/repository code confines it to the assigned hospital. Platform Admin can reach both platform- and hospital-tier routes; a service may still deny a clinical/hospital operation for Platform Admin. Tests prove both the decorator boundary and the default denial: `backend/src/shared/authz/authorization.guard.spec.ts:326-364`.

## 3. Five matrix roles: defaults, configurable grants and ceilings

Legend:

- **D** = seeded default grant, subject to runtime policy and resource scope.
- **C** = not granted by default, but configurable if inside that role's server-side ceiling.
- **X** = explicitly locked off or denied by the runtime role/category policy.
- **—** = no default grant; whether it can be granted depends on ceiling and scope.

The seed is not a promise that every account has working access to every endpoint. Effective permissions are resolved from stored role grants (or the matrix), per-user grants/revocations, locks, category ceilings, organizational standing and the server policy overlay. The effective list is copied into the access token; changes apply when a token is next issued. Evidence: `backend/src/shared/authz/permission-resolver.service.ts:40-102`, `backend/src/modules/auth/services/permission.service.ts:22-62`, `backend/src/modules/auth/services/login.service.ts:289-313`.

| Role | Seeded grants (D) |
|---|---|
| Administrator (`admin`) | `patients.view`, `patients.revealIdentity`, `appointments.reassign`, `appointments.cancelAdministratively`, `messages.send`, `communications.viewMetadata`, `communications.viewContent`, `communications.resolveFlags`, `doctors.manage`, `doctors.verify`, `patients.manageAccounts`, `roles.manage`, `settings.manageSystem`, `integrations.manage`, `logs.view`, `logs.export` |
| Doctor | `patients.view`, `patients.revealIdentity`, `records.view`, `records.edit`, `prescriptions.create`, `labs.review`, `appointments.manageOwn`, `messages.send`, `communications.viewMetadata`, `ai.use` |
| Reception | `patients.view`, `appointments.manageOwn`, `appointments.reassign`, `messages.send`, `communications.viewMetadata` |
| Laboratory | `patients.view`, `records.view`, `labs.review`, `messages.send` |
| Pharmacy | `patients.view`, `messages.send` |
| Nurse | None; the role is seeded with an empty bundle. Per-user overrides are possible only within the nurse ceiling described below. |
| Patient | None by design; patient routes use self/ownership scope and not staff capability grants. |

Exact source: `backend/src/shared/authz/permission-catalogue.ts:235-275` and matching `backend/prisma/seed/permissions.ts:160-219`. A parity test compares backend catalogue and frontend matrix: `backend/src/shared/authz/permission-catalogue.spec.ts:90-105`.

The matrix can be changed only for its five columns. It does **not** make arbitrary capabilities effective: locks are reapplied after per-user overrides and the server ceiling is applied last. The exact role ceilings are:

| Category | Maximum capabilities, before grants and scope |
|---|---|
| `admin` | `patients.view`, appointment reassignment/cancellation, message send, communication metadata/flag resolution, plus `ADMIN_ONLY` administrative capabilities. Never standing PHI. |
| `doctor` | Patient view/reveal, records view/edit, prescriptions, labs, own appointments, messaging/metadata, AI. |
| `reception` | Patient view, own appointments/reassign/cancel, messaging/metadata. |
| `laboratory` | Patient/record view, lab review, messaging/metadata. |
| `pharmacy` | Patient view, messaging/metadata. |
| `nurse` | Patient/record view, own appointments, messaging/metadata. Seeded grants are empty; available ceiling is not a default grant. |
| `patient` | No capabilities. Patient routes use self-scope instead. |
| Custom role | The base category ceiling, unless base/category is invalid; custom roles derived from `admin` have no effective permissions. |

Source: `backend/src/shared/authz/authz-policy.ts:33-52,105-143,147-168`; `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`.

### Hard locks and effective Administrator permissions

- `roles.manage` and `settings.manageSystem` are locked on for the `admin` matrix column and locked off for other four columns. `integrations.manage` is locked off outside admin. `logs.view` is locked on for admin. Some clinical capabilities have role-specific locks, including `records.edit` and `prescriptions.create` locked off for reception/laboratory/pharmacy and `doctors.verify` locked off for doctor. Source: `backend/src/shared/authz/permission-catalogue.ts:128-198`.
- Runtime policy removes `patients.revealIdentity`, `records.view`, `records.edit`, `prescriptions.create`, `labs.review`, `communications.viewContent` and `ai.use` from **every** administrator's standing effective permissions, despite some appearing in the seed. Administrator access to clinical PHI is exceptional-access workflow only, not a standing grant. Source: `backend/src/shared/authz/authz-policy.ts:29-42,105-115`; resolver `backend/src/shared/authz/permission-resolver.service.ts:69-84`.
- `patients.view` on an administrator does not mean cross-hospital clinical access: Hospital Admin sees a masked hospital directory; Platform Admin gets no patient directory. Source: `backend/src/modules/patients/controllers/patient.controller.ts:81-90`; `backend/src/modules/patients/services/patient.service.ts:675-700`.
- A non-default capability may be configurable only if the role's ceiling permits it. A capability outside the ceiling, a locked cell or a role absent from the matrix is not made effective by UI controls or `user_permissions`. Source: `backend/src/shared/authz/permission-resolver.service.ts:57-84`; `backend/src/shared/authz/authz-policy.ts:105-168`.

## 4. Nurse and custom-role grant behavior

### Nurse

Nurse is a seeded sign-in role and a staff/job-position value but has **no default permission bundle** and no permission-matrix column. The runtime policy defines a nurse ceiling, so a Platform Admin can grant/revoke eligible capabilities per individual through the user-permissions endpoint; no role-wide nurse matrix configuration exists. The five-column matrix save deliberately leaves nurse role-permission rows untouched. Evidence: `backend/prisma/seed/permissions.ts:126-158,217`; `backend/src/shared/authz/permission-resolver.service.spec.ts:373-405`; `backend/src/modules/users/repositories/roles.repository.ts:260-305`.

The web SPA's `Role` union has no `nurse`; it rejects roles absent from its five-role list. The patient app rejects any authenticated identity whose role is not `patient`. So nurse can be an API identity, but the current web and patient apps provide no nurse workspace. Evidence: `frontend/src/types/auth/index.ts:15-18`, `frontend/src/api/endpoints/auth.ts:132-145`, `patient-app/src/features/auth/eligibility.ts:61-67`.

### Custom roles

Custom roles are real hospital-scoped rows, created from an existing base role and seeded with a **copy** of that base role's current role-permission rows. They can be assigned to an existing account by the platform-tier administrator user-update API if the account works at the custom role's hospital. Custom-role permissions are then combined from the custom role's own stored grants and that user's overrides, and capped by the base category. Evidence: `backend/src/modules/users/services/roles.service.ts:270-346`, `backend/src/modules/users/repositories/roles.repository.ts:323-371`, `backend/src/modules/users/services/platform-user.service.ts:254-305`, `backend/src/shared/authz/permission-resolver.service.ts:57-84`.

Limitations:

1. No public registration or admin-invitation flow creates a custom-role account. Invitation role codes are limited to `admin`, `reception`, `laboratory`, `pharmacy`: `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-53`.
2. Role matrix endpoints accept only the five base roles; there is no role-wide custom permission editor. Custom role copies its base grants at creation; the API does not expose a custom role-permission update.
3. Per-user override endpoints can grant/revoke catalogue capabilities, but are PlatformScope-only. Those overrides affect one account, not every member of its custom role: `backend/src/modules/users/controllers/roles.controller.ts:119-139`, `backend/src/modules/users/services/roles.service.ts:377-436`.
4. An existing account assigned a custom role can pass the backend login/session path, which resolves that role's effective permissions and issues its token; no invitation flow creates such an account. The web SPA then rejects the unsupported role code and has no workspace; mobile accepts only patient. Evidence: `backend/src/modules/auth/services/login.service.ts:289-313`; `frontend/src/api/endpoints/auth.ts:132-145`; `frontend/src/features/admin/access/CreateRoleDialog.tsx:15-22,129-132`; `frontend/src/features/admin/access/live-access.test.tsx:505-522`.
5. Backend schema/service can accept an existing non-admin/non-patient role as a template. UI offers only five base roles. A custom role whose base is another custom role does not resolve to one of the known `RoleCategory` codes and therefore fails closed to no capabilities. Evidence: `backend/src/modules/users/dto/roles.schema.ts:56-82`, `backend/src/modules/users/services/roles.service.ts:270-289`, `backend/src/shared/authz/authz-policy.ts:147-168`.

## 5. Staff-role capabilities and restrictions

The following is **default backend permission behavior**, not a guarantee of screen/API availability. `C` means an effective grant may be configured within the server ceiling; specific routes still require their own decorators and scope.

| Capability | Doctor | Reception | Laboratory | Pharmacy | Nurse | Patient | Administrator |
|---|---:|---:|---:|---:|---:|---:|---:|
| Patient directory | D | D | D | D | C (not default) | X | D, but masked/hospital-only; Platform Admin sees none |
| Clear identity | D, care-scope | X | X | X | X | X | X standing; exceptional access separate |
| View records | D | X | D | X | C (not default) | X | X standing |
| Edit records | D | X | X | X | X | X | X standing |
| Create prescriptions | D | X | X | X | X | X | X standing |
| Review labs | D | X | D | X | X | X | X standing |
| Manage own appointments | D | D | X | X | C (not default) | X | X |
| Reassign/cancel appointments | X | D/C | X | X | X | X | D, Hospital Admin operational scope only |
| Messaging | D | D | D | D | C (not default) | X | D, Hospital Admin scope only |
| Platform administration | X | X | X | X | X | X | D only for `admin` with Platform scope |
| Audit view | X | X | X | X | X | X | D; Hospital Admin hospital-filtered, Platform Admin all |
| AI use | D | X | X | X | X | X | X standing |

This table combines the actual seed (`backend/src/shared/authz/permission-catalogue.ts:235-275`) with role ceilings (`backend/src/shared/authz/authz-policy.ts:105-143`). `C` does not mean enabled by default; route-level constraints can narrow it.

## 6. Applications, dashboards and scope

Guest is shown below only to compare application entry; it is not an authenticated role.

| User category / authentication role | Web SPA | Patient app | Default landing / eligibility |
|---|---|---|---|
| Guest | Public/auth routes | Onboarding/auth/emergency | No dashboard |
| Patient | No web workspace | Yes | Home tabs, after patient role check |
| Doctor | `/doctor` | Rejected | `/doctor/overview` |
| Admin | `/admin` | Rejected | `/admin`; same shell for both admin scopes |
| Reception | `/reception` | Rejected | Reception home |
| Laboratory | `/laboratory` | Rejected | Laboratory home |
| Pharmacy | `/pharmacy` | Rejected | Pharmacy home |
| Nurse | No route tree | Rejected | No role-specific dashboard |
| Custom role | No route tree | Rejected | API identity only until a UI role/workspace is supported |

Evidence: `frontend/src/app/router/index.tsx:240-348,408-464`, `frontend/src/types/auth/index.ts:15-18`, `patient-app/src/navigation/RootNavigator.tsx:61-94`, `patient-app/src/features/auth/eligibility.ts:61-67`.

Role-to-hospital behavior is not a frontend trust boundary. Doctors have one active employment; non-doctor staff one active hospital affiliation. Both can carry a department reference, but context is resolved at hospital level. Hospital Admin has one active admin assignment; Platform Admin has an explicit grant. Evidence: `backend/prisma/schema/14-multihospital.prisma:32-112`, `backend/src/shared/authz/hospital-context.service.ts:35-92`, `backend/src/shared/authz/admin-scope.service.ts:22-66`.

## 7. Account lifecycle and access denial

- Patient and doctor can self-register. Admin, reception, laboratory and pharmacy can be invited. Nurse has a seeded role/account path but is not in the invitation role enum. Sources: `backend/src/modules/auth/services/registration.service.ts:20-24`, `backend/src/modules/auth/dto/admin-invitation.schema.ts:29-43`, `backend/prisma/seed/demo-accounts.ts:202-208`.
- Administrative invitations activate an admin only after TOTP enrollment; login requires second factor for `admin`. Source: `backend/src/modules/auth/services/admin-invitation.service.ts:30-44`, `backend/src/modules/auth/services/login.service.ts:389-407`.
- Unmapped or ambiguous admin scope denies administrative requests; no scope is inferred from absence of a hospital assignment. `AdminScopeService` and guard: `backend/src/shared/authz/admin-scope.service.ts:1-29`, `backend/src/shared/authz/authorization.guard.ts:154-169`.
- Backend uses role/capability/scope and resource ownership. Frontend route guards select shells and hide controls, but the backend remains authoritative: `frontend/src/app/router/guards.tsx:68-124`, `backend/src/shared/authz/authorization.guard.ts:154-169`.
- Role/permission changes revoke or invalidate authorization sessions/cache so the next issued token reflects changes. Sources: `backend/src/modules/users/services/platform-user.service.ts:166-221`, `backend/src/shared/authz/permission-resolver.service.ts:94-133`.

## 8. Authorization gaps and unsupported claims

1. Nurse has a nonempty theoretical category ceiling, but no default permissions, matrix column or client workspace.
2. Custom roles have backend grants/overrides but no browser or mobile workspace; creation and assignment are not a complete role lifecycle.
3. `HospitalRoleAssignment` is hospital-level. A department ID on employment/affiliation or a department head is not a department authorization grant.
4. The admin frontend shares one `/admin` route tree for Platform and Hospital Admin; scope-specific access is enforced by backend route decorators/services, and some links may reach 403 responses rather than being hidden.
5. Administrator seed entries such as `patients.revealIdentity` and `communications.viewContent` are not effective standing permissions because the backend policy strips them. Exceptional access is separate.

