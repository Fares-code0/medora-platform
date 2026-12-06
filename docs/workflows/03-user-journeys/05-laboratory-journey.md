# JRN-105: Laboratory Journey

## 1. Purpose and scope

This journey separates Laboratory's actual web screens from the backend lab-order capability. Laboratory is a seeded authentication role with a hospital affiliation and default `labs.review` grant, but the staff web workspace has no verified Laboratory-owned order, specimen, result-entry, or review screen.

**Status:** Laboratory catalogue and masked-patient screens exist; backend APIs support lab order, result, transition, and review operations. The end-user Laboratory workflow is **PARTIALLY_IMPLEMENTED / BACKEND_ONLY** beyond the available screens. Do not diagram backend operations as a live UI workflow.

## 2. Role identity and access boundaries

- Authentication role: `laboratory`; staff web workspace `/laboratory`; patient app refuses this role.
- Default grants include `patients.view`, `records.view`, `labs.review`, and `messages.send` (plus metadata within server ceiling). No `records.edit`, prescription, or appointment grant.
- Protected staff operations require active hospital affiliation and backend resource/hospital checks.
- Department association is not a general authorization boundary.
- A backend transition/result endpoint does not mean Laboratory users have a supported client path to invoke it.

Evidence: `backend/prisma/seed/permissions.ts:212-215`; `backend/src/shared/authz/authz-policy.ts:105-143,174-182`; `frontend/src/app/router/index.tsx:332-346`; `patient-app/src/features/auth/eligibility.ts:61-67`.

## 3. Preconditions and entry conditions

1. Laboratory account is provisioned through the supported staff invitation/account lifecycle; no public Laboratory registration path was found.
2. Hospital Admin or Platform Admin establishes the user's local hospital staff affiliation.
3. Login can enter the `/laboratory` shell, but each API call still checks role permission, standing, and resource/hospital scope.

## 4. Stage 1 — Provisioning, affiliation, and login

```mermaid
flowchart TD
  Start[Laboratory account required] --> Invite[Platform Admin invites Laboratory role]
  Invite --> Accepted{Invitation accepted?}
  Accepted -->|No| Denied[No active workspace]
  Accepted -->|Yes| Account[Account is eligible]
  Account --> Affiliation{Active hospital affiliation?}
  Affiliation -->|No| Assign[Admin establishes local affiliation]
  Assign --> Login[Laboratory signs in]
  Affiliation -->|Yes| Login
  Login --> Auth{Credentials and session valid?}
  Auth -->|No| Denied
  Auth -->|Yes| Shell[Open /laboratory shell]
  Shell --> End[Catalogue and permitted screens only]
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Platform Admin | Platform scope; `roles.manage` | Invite a Laboratory user | Creates invitation for supported `laboratory` role | No user/invite | Pending invitation | Platform-tier role-management permission | Admin invitation flow | `POST /auth/admin-invitations` | Hospital Admin denied; invalid/duplicate invite | IMPLEMENTED backend |
| 2 | Invitee and Admin | Valid invitation; target hospital exists | Accept invitation; Admin starts local affiliation | Activates account and separately adds hospital staff standing | Invited/no affiliation | Authenticated identity with hospital affiliation | Invitation token; `roles.manage` + hospital-scoped staffing route | Invitation and staffing screens | `/auth/admin-invitations/*`; `/hospitals/:id/staff-affiliations` | Expired invite, wrong hospital, duplicate affiliation | BACKEND_IMPLEMENTED; UI varies |
| 3 | Laboratory | Active account | Sign in and open workspace | Resolves role and routes into Laboratory shell | Unauthenticated | Authenticated Laboratory session | Role/auth; protected endpoints also require affiliation/capability | `/login` → `/laboratory` | `/auth/login`, `/auth/session`; staff route | Invalid/locked account, no standing on protected route | IMPLEMENTED |

## 5. Stage 2 — Actual Laboratory workspace

```mermaid
flowchart TD
  Start[Open /laboratory] --> Route{Laboratory role supported?}
  Route -->|No| Denied[Reject workspace]
  Route -->|Yes| Home[Render Laboratory home]
  Home --> Choice{Available screen}
  Choice -->|Catalogue| Permission{labs.review and scope pass?}
  Choice -->|Patient directory| PatientPermission{patients.view and scope pass?}
  Choice -->|Order, result, or review screen| Missing[No dedicated Laboratory route found]
  Permission -->|No| Denied
  Permission -->|Yes| Catalogue[Load catalogue]
  PatientPermission -->|No| Denied
  PatientPermission -->|Yes| Masked[Load permitted masked directory]
  Catalogue --> End[No operational order lifecycle screen]
  Masked --> End
  Missing --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Laboratory | Valid login | Open catalogue | Route guard checks `labs.review`; page loads from live/demo loader depending configuration | No catalogue view | Catalogue displayed or unavailable state | `labs.review`; backend also checks affiliation/scope | `/laboratory/catalogue` | Lab catalogue API `GET /lab-tests/catalogue` | Permission/scope denied, backend/config error, fixture-only result | PARTIALLY_IMPLEMENTED |
| 2 | Laboratory | `patients.view`, active hospital scope | Open patient directory | Returns masked hospital-permitted entries | No patient list | Masked directory | `patients.view`; no identity-reveal capability | `/laboratory/patients` | `GET /patients` with backend scope/masking | No standing, patient outside scope, data adapter unavailable | PARTIALLY_IMPLEMENTED |
| 3 | Laboratory | Authenticated | Find order/result/review task in workspace | No dedicated Laboratory operational route was found | No lab task UI | Journey stops at catalogue/shared directory | No UI route | No Laboratory-owned order/result/review screen | Backend endpoints exist separately; no user-facing route wiring | A model or API cannot be used as evidence of a complete workspace | NOT_FOUND in current UI |

Evidence: `frontend/src/app/router/index.tsx:332-346`; `frontend/src/features/doctor/labs/routes.tsx:11-30` (Doctor routes, not Laboratory workspace); [screen inventory](../05-screen-inventory.md).

## 6. Stage 3 — Backend-only lab order lifecycle

```mermaid
flowchart TD
  Start[Doctor or authorized caller creates LabOrder] --> Ordered[State: ordered]
  Ordered --> Collect[Transition to collected]
  Collect --> Processing[Transition to processing]
  Processing --> Result[Enter result while processing]
  Result --> Review{Review requirements pass?}
  Review -->|No| Error[Return validation/state/scope error]
  Review -->|Yes| Complete[Persist review and completed state]
  Ordered --> Cancel[Cancel if transition allowed]
  Collect --> Cancel
  Processing --> Cancel
  Complete --> End[Completed; amendments/addenda rather than rewind]
  Cancel --> End
  Error --> End[No successful transition]
```

**This is backend behavior, not a Laboratory user-facing diagram.** Lab status machine allows `ordered → collected → cancelled`, `collected → processing/cancelled`, and `processing → completed/cancelled`. Result entry is permitted while `processing`; completed results require addendum/attachment rather than status rewind. Critical-review workflow is partial and should not be inferred as a complete clinical escalation.

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor / authorized API caller | Valid Patient/order; `labs.review`; resource scope | Create order | Persists order in `ordered` state | No order | `ordered` | `labs.review`; Patient/hospital checks | Doctor `New Lab Order` is partial; no Laboratory screen | `POST /lab-orders`; `LabOrderService` | No complete Doctor live UI; invalid Patient/test or permission | PARTIALLY_IMPLEMENTED |
| 2 | Laboratory API principal with standing | Order is in an allowed prior state | Transition collection/processing state | State machine validates and persists transition | `ordered` or `collected` | `collected` or `processing` | `labs.review`, active hospital/resource scope | No dedicated Laboratory order screen | `POST /lab-orders/:labOrderId/transition` | Invalid transition, order outside scope, stale state | BACKEND_ONLY |
| 3 | Laboratory API principal with standing | Order is `processing` | Submit result and review | Validates result state/values and review state, then updates order | `processing` | Result stored; eventually `completed` | `labs.review` + scoped order | No Laboratory result/review screen | `POST /lab-orders/:labOrderId/results`, `.../review` | Wrong status, failed validation, scope denial, critical review gap | BACKEND_ONLY / PARTIALLY_IMPLEMENTED |
| 4 | Patient | Linked Patient record and available status endpoint | View test status | Returns permitted order status, not result content | Existing order | Status visible | Authenticated patient self scope | Patient `Tests` | `GET /me/lab-orders` | Unlinked record, no order, result disclosure not approved | PARTIALLY_IMPLEMENTED, status-only |

Evidence: `backend/src/modules/labs/controllers/lab-order.controller.ts:86-204`; `lab-status.machine.ts`; `lab-result.service.ts`; `lab-review.ts`; `backend/src/modules/labs/controllers/patient-lab-status.controller.ts:23-28`; `backend/prisma/schema/09-labs-pharmacy.prisma:21`.

## 7. Cross-role scenario and workflow stop

**Doctor order → Laboratory processing → Patient status:** Backend can accept a Doctor-side lab order, then supports Laboratory API operations to collect, process, enter a result, and review. The workflow currently stops at the client boundary: no Laboratory-owned operational screens for orders/results/review were verified. A Patient sees test status only; results are not exposed through the status endpoint. The end-to-end staff-to-patient workflow is therefore **PARTIALLY_IMPLEMENTED**, not a complete laboratory service journey.

Failure alternatives include a missing order UI, `labs.review` or hospital-standing denial, wrong order state, invalid sample/result, or unavailable result-disclosure policy. No human escalation or critical-result alert should be claimed without direct implementation evidence.

## 8. Messaging, notifications, session, and lifecycle

| Area | Verified behavior | Status / limits |
|---|---|---|
| Messaging | Staff message UI/API surfaces exist, and Laboratory has seeded `messages.send`; thread membership and recipient rules still apply. | PARTIALLY_IMPLEMENTED; no Laboratory-specific operational messaging process is established. |
| Notifications | Shared notification API and delivery infrastructure exist. | PARTIALLY_IMPLEMENTED; delivery channel/configuration is not a Laboratory guarantee. |
| Logout/session | Shared refresh/logout/session-revocation mechanisms apply. | IMPLEMENTED shared path; ended affiliation/role changes can make later requests fail. |
| Account changes | Admin controls invitation and local affiliation. Laboratory cannot self-provision or change its own role/scope. | BACKEND_IMPLEMENTED; Admin user journey covers scope. |

## 9. Implementation status summary and unsupported operations

| Capability | Status | Limitation |
|---|---|---|
| Laboratory sign-in and `/laboratory` shell | IMPLEMENTED | Workspace acceptance does not prove a live backend for each screen. |
| Catalogue screen/API | PARTIALLY_IMPLEMENTED | Live/demo adapter can differ. |
| Masked patient directory | PARTIALLY_IMPLEMENTED | Hospital standing and masking apply. |
| Lab order list/transition/result/review backend | BACKEND_ONLY / PARTIALLY_IMPLEMENTED | No Laboratory-owned order/result/review UI; critical review gap. |
| Doctor lab authoring | PARTIALLY_IMPLEMENTED | UI/order integration is incomplete. |
| Patient test status | PARTIALLY_IMPLEMENTED | Status-only, no lab result content. |
| Pharmacy/prescription operations | NOT_AUTHORIZED | Laboratory ceiling excludes `prescriptions.create`. |
| Clinical record authoring | NOT_AUTHORIZED | Laboratory has `records.view`, not `records.edit`. |
| Department-scoped data access | NOT_IMPLEMENTED as a general boundary | Hospital/resource checks apply; department is not a general authorization scope. |

## 10. Source evidence and related documentation

- Role/access: `backend/prisma/seed/permissions.ts:212-215`; `backend/src/shared/authz/authz-policy.ts:105-143,174-182`
- Workspace: `frontend/src/app/router/index.tsx:332-346`; `frontend/src/features/doctor/labs/routes.tsx:11-30`
- Lab API/state: `backend/src/modules/labs/controllers/lab-test.controller.ts:29-36`; `lab-order.controller.ts:86-204`; `backend/src/modules/labs/services/lab-status.machine.ts`; `lab-result.service.ts`; `lab-review.ts`
- Persistence/status-only patient API: `backend/prisma/schema/09-labs-pharmacy.prisma:21`; `backend/src/modules/labs/controllers/patient-lab-status.controller.ts:23-28`
- See [Doctor journey](02-doctor-journey.md), [business rules](../02-business-rules-and-state-machines.md), [API traceability](../06-api-and-database-traceability.md), [implementation gaps](../08-implementation-gaps.md), [DEC-008 lab result disclosure](../09-product-owner-decisions.md#dec-008-lab-result-patient-disclosure)
