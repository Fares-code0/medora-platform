# JRN-102: Doctor Journey

## 1. Purpose and scope

This journey documents the Doctor's supported web workspace and the backend capabilities available to the `doctor` authentication role. It separates account creation, professional verification, hospital employment, login, patient scope, and clinical workflows: those are related but are not one state or one approval.

**Status:** Doctor registration, verification and hospital-employment APIs exist. The web workspace has live/mock seams across features. Medical-record authoring has a verified multistep UI, HTTP adapter, guarded API and persistence path; Laboratory ordering/review remains incomplete. Overall Doctor journey remains **PARTIALLY_IMPLEMENTED** because the modules do not all have complete live user-facing workflows.

## 2. Role identity and access boundaries

- Authentication role: `doctor`; intended application: staff web SPA `/doctor`. The patient app rejects Doctor identities.
- Default grants include `patients.view`, `patients.revealIdentity`, `records.view`, `records.edit`, `prescriptions.create`, `labs.review`, `appointments.manageOwn`, `messages.send`, `communications.viewMetadata`, and `ai.use`. Runtime role ceiling and endpoint checks still apply.
- Doctor clinical access requires active hospital employment/clinical standing and patient/resource scope. Employment can reference a department, but there is no general department authorization scope.
- Identity reveal is separately audited/elevated; a directory/profile route or Doctor role does not imply unrestricted patient access.
- The Doctor has no platform administrative powers and no standing cross-hospital administrator scope.

Evidence: `backend/src/shared/authz/authz-policy.ts:105-143`; `backend/src/shared/authz/permission-resolver.service.ts:40-102`; `backend/src/shared/authz/tenant-context.resolver.ts`; `backend/prisma/schema/14-multihospital.prisma:32-60`; [role matrix](../01-roles-and-permissions.md).

## 3. Preconditions and entry conditions

1. Doctor identity is created through public Doctor registration; the invitation endpoint does not accept `doctor`.
2. Verification status, account status, and active hospital employment are independent conditions.
3. Login creates a session for an eligible account; the session resolves current role/grants/scope. Clinical endpoints additionally check standing and applicable care/resource relations.
4. Route presence is not proof of backend access, and frontend route guards do not replace backend guards.

## 4. Stage 1 — Account registration, verification, and hospital affiliation

```mermaid
flowchart TD
  Start[Doctor applicant registers] --> Create{Registration valid?}
  Create -->|No| Error[Show validation or registration error]
  Create -->|Yes| Pending[Create Doctor identity/profile]
  Pending --> Documents[Submit verification documents]
  Documents --> Review[Platform-tier verification review]
  Review --> Decision{Verification decision}
  Decision -->|Request documents| More[Applicant submits requested documents]
  More --> Review
  Decision -->|Reject| Rejected[Verification rejected]
  Decision -->|Verify| Verified[Doctor verification accepted]
  Verified --> Employment{Active hospital employment?}
  Employment -->|No| NoStanding[No clinical hospital standing]
  Employment -->|Yes| Clinical[Hospital-scoped clinical operations may be eligible]
  Error --> End[Onboarding remains incomplete]
  Rejected --> End
  NoStanding --> End
  Clinical --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor applicant | No existing account | Register as Doctor | Creates account and Doctor profile under public registration rules | Guest | Doctor account with verification/account state | Public registration accepts `doctor`; no admin invite needed | Web `/signup` | `POST /auth/register`; `RegistrationService` | Invalid/duplicate input, verification pending | IMPLEMENTED |
| 2 | Doctor | Account exists; document requirements apply | Submit or review verification documents | Stores verification documents and state; exposes applicant document endpoints | Pending/unverified | Documents submitted or status unchanged | Authenticated Doctor self-service | `/me/verification-documents` | `GET/POST /me/verification-documents`; `DoctorVerificationService` | Invalid document, state conflict, file/scanner unavailable | PARTIALLY_IMPLEMENTED across UX/configuration |
| 3 | Platform Admin | Platform-tier account and `doctors.verify` | Verify, reject, request documents, approve/reject documents, suspend or reactivate Doctor | Updates verification/practice lifecycle as separate states | Awaiting review/current state | Verification decision and related account/doctor state | `doctors.verify` or `doctors.manage`; default platform route tier | Admin Doctor routes; availability varies by adapter | `/doctors/:doctorId/{verify,reject,request-documents,...}` | Wrong tier, unmet prerequisites, invalid status transition | BACKEND_IMPLEMENTED; UI coverage varies |
| 4 | Platform Admin or Hospital Admin | Target hospital and eligible Doctor account | Start/end local Doctor employment | Adds or ends one hospital employment; ending affects local clinical standing | No/current employment | Active/ended employment | `doctors.manage` + explicit `@HospitalScope()`; service confines to hospital | Admin staffing screens are mixed live/mock | `POST /hospitals/:hospitalId/doctor-employments`; `.../:employmentId/end` | Wrong hospital, duplicate/invalid employment, inactive target hospital | BACKEND_IMPLEMENTED; UI coverage varies |

No single “active Doctor” bit proves every condition: verification, user account, hospital employment and resource scope are separate. Hospital Admin can manage local employment but cannot use the platform-tier Doctor verification controller. Evidence: `backend/src/modules/auth/dto/register.schema.ts:127-179`; `backend/src/modules/doctors/controllers/doctor-verification.controller.ts:30-42`; `backend/src/modules/doctors/controllers/admin-doctor.controller.ts:53-170`; `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-86`; [Doctor lifecycle implementation gap](../08-implementation-gaps.md).

## 5. Stage 2 — Login, scope resolution, and Doctor workspace

```mermaid
flowchart TD
  Start[Doctor submits credentials] --> Login{Account credentials/status pass?}
  Login -->|No| Refuse[Return authentication error]
  Login -->|Yes| Otp{Step-up required?}
  Otp -->|Yes| Verify[Verify OTP/recovery code]
  Verify -->|Invalid| Refuse
  Verify -->|Valid| Session[Create session]
  Otp -->|No| Session
  Session --> Resolve[Resolve Doctor role and current grants]
  Resolve --> Standing{Active hospital employment?}
  Standing -->|No| Limited[Session may exist; clinical endpoints deny missing standing]
  Standing -->|Yes| Workspace[Open /doctor/overview]
  Workspace --> Guard{Route capability/resource scope passes?}
  Guard -->|No| Denied[Hide route or return 403/404]
  Guard -->|Yes| Work[Load authorized feature]
  Refuse --> End[Recover or sign in again]
  Limited --> End
  Denied --> End
  Work --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | Account can authenticate | Submit login and MFA if challenged | Creates session and resolves role/effective permissions; current employment is resolved for clinical requests | Unauthenticated | Authenticated Doctor principal | Auth; Doctor role; current scope required for relevant endpoints | `/login`, `/verify-otp` | `POST /auth/login`, `/auth/otp/verify`, `GET /auth/session` | Wrong password, account locked/inactive/suspended, OTP failure | IMPLEMENTED |
| 2 | Doctor | Session confirmed | Open workspace or deep-link | Redirects to Doctor landing; route guard checks role/capability; backend independently applies scope/resource checks | Authenticated | Doctor workspace or denied request | `doctor`; feature-specific permission; active employment/care scope | `/doctor/overview` and role routes | `RootRedirect`, `frontend/src/app/router/index.tsx:408-438`; backend authorization/tenant-context guards | Unsupported/expired session, no employment, permission revoked, resource out of scope | IMPLEMENTED navigation; feature API/UI integration varies |

## 6. Stage 3 — Dashboard and appointment management

The Doctor route tree includes overview, appointments, published slots, time off, and reschedule requests. The backend returns available actions for each appointment and rejects invalid state/date transitions; the UI still has live/mock variation.

```mermaid
flowchart TD
  Start[Open Doctor appointments] --> List[Load hospital/care-scoped schedule]
  List --> Select{Select appointment or schedule action}
  Select -->|View| Detail[Load appointment detail and available actions]
  Select -->|Publish slot or time off| Availability[Update own availability]
  Detail --> State{Current appointment state}
  State -->|Pending| PendingAction[Approve, reject, or propose slots]
  State -->|Scheduled/confirmed/rescheduled| ActiveAction[Reschedule, cancel, or date-eligible completion]
  State -->|Awaiting patient| Resolve[Resolve proposal or cancel]
  State -->|Terminal| ReadOnly[No further state action]
  PendingAction --> Valid{Backend transition and scope valid?}
  ActiveAction --> Valid
  Resolve --> Valid
  Valid -->|No| Conflict[Return 403/404/409]
  Valid -->|Yes| Persist[Persist appointment/event and emit supported event]
  Availability --> End[Refresh schedule]
  ReadOnly --> End
  Conflict --> End
  Persist --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | Authenticated with current clinical standing | Open schedule/list/detail | Reads appointment data scoped by backend rules | Existing appointment rows | Scoped schedule/detail | `appointments.manageOwn` | `/doctor/appointments`, detail | `GET /appointments`, `/appointments/:appointmentId`; `AppointmentController` | No scope, patient/resource not assigned, missing permission | BACKEND_IMPLEMENTED; UI mixed live/mock |
| 2 | Doctor | Appointment is `pending` | Approve, reject, or propose slots | Applies allowed transition and records event; proposal can await patient action | `pending` | `confirmed`, `cancelled`, or `awaiting-patient` | `appointments.manageOwn` plus hospital/resource scope | Appointment detail/reschedule queue | `POST /appointments/:id/approve`, `/reject`, `/propose-slots` | Invalid state, lost race, unauthorized hospital, invalid proposed slot | BACKEND_IMPLEMENTED; UI mixed |
| 3 | Doctor | Nonterminal appointment and valid action/date | Reschedule, cancel, complete, or mark no-show | Applies state machine; `completed`/`no-show` require the hospital-local slot date to arrive | Scheduled/confirmed/rescheduled/awaiting-patient | Allowed next state or unchanged on failure | `appointments.manageOwn` and resource scope | Appointment detail | `POST /appointments/:id/{reschedule,cancel,complete,no-show}` | Invalid transition/date, stale state, 409 conflict | BACKEND_IMPLEMENTED; UI mixed |
| 4 | Doctor | Appointment requests require staff response | Review a patient's reschedule request | Approves/rejects a separate request; request expires/supersedes after 48 hours | Request `pending`; appointment unchanged | Request decided; approval may alter appointment | `appointments.manageOwn`, hospital scope | `/doctor/appointments/reschedule-requests` | `GET /appointments/reschedule-requests`, `POST .../:requestId/{approve,reject}` | Expired/withdrawn request, wrong hospital, slot conflict | BACKEND_IMPLEMENTED; UI mixed |
| 5 | Doctor | Existing employment and valid schedule data | Publish slots or mark time off | Creates/withdraws availability used by patient discovery | Slot unavailable/unpublished | Published or unavailable slot | `appointments.manageOwn`; own Doctor employment | Published Slots / Time Off | `GET/POST/DELETE /me/published-slots`; `/me/time-off` routes | Invalid time window, appointment conflict, inactive employment | BACKEND_IMPLEMENTED; UI coverage varies |

Exact state rules are in `backend/src/modules/appointments/services/appointment-status.machine.ts` and `patient-appointment.policy.ts`; persistence is `backend/prisma/schema/07-scheduling.prisma:67` (`Appointment`), `187` (`AppointmentEvent`), and `263` (reschedule request). No status action should be inferred from a button; the server's available-actions response and transition guard control it.

## 7. Stage 4 — Patient search, selection, and authorized access

```mermaid
flowchart TD
  Start[Open patient directory] --> Search[Search scoped directory]
  Search --> Results{Matching Patient in permitted scope?}
  Results -->|No| Conceal[Show empty or concealed not-found result]
  Results -->|Yes| Select[Open masked Patient profile]
  Select --> Reveal{Need clear identity?}
  Reveal -->|No| Limited[Continue with permitted masked data]
  Reveal -->|Yes| Elevate{Reveal permission and required audit/elevation?}
  Elevate -->|No| Denied[Keep identity masked or deny]
  Elevate -->|Yes| Clear[Reveal with audit record]
  Limited --> Resource{Requested clinical resource in care scope?}
  Clear --> Resource
  Resource -->|No| Denied
  Resource -->|Yes| End[Open authorized resource]
  Conceal --> End
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | Authenticated; `patients.view`; hospital/clinical standing | Search/open Patient directory | Returns rows permitted by hospital/patient care scope; masking is applied where relevant | No selected Patient | Scoped directory result | `patients.view`; `@HospitalScope()` and resource constraints | `/doctor/patients` | `GET /patients`; `PatientController`/`PatientService` | Missing grant/standing, out-of-scope or concealed patient | PARTIALLY_IMPLEMENTED across live/mock UI |
| 2 | Doctor | A matching Patient row | Open profile; request clear identity only if necessary | Profile/related resources are independently scoped; identity reveal requires additional grant/elevation and audit | Masked row | Authorized profile or still masked | `patients.view`; clear reveal requires `patients.revealIdentity` and controlled-access checks | Patient profile / reveal affordance | `GET /patients/:patientId`, `POST /patients/:patientId/reveal`; controlled-access service | 403, concealed 404, elevation/audit denial | BACKEND_IMPLEMENTED; UI integration varies |
| 3 | Doctor | Patient/resource exists within care scope | Open records, labs or appointment resource | Service checks the resource and relationship; it does not trust a client-supplied hospital or patient identifier | Profile context | Authorized resource read or refusal | Each route's capability (`records.view`, `labs.review`, `appointments.manageOwn`) plus resource scope | Patient Profile / feature routes | Relevant domain controller/service and Prisma query | Missing relationship, wrong hospital, inactive employment | PARTIALLY_IMPLEMENTED |

## 8. Stage 5 — Medical record authoring and lifecycle

```mermaid
flowchart TD
  Start[Open Medical Records] --> Select{Read or author}
  Select -->|Read| Read[Load scoped record and versions]
  Select -->|Create| Create[Submit new record]
  Create --> Draft{Validation and access pass?}
  Draft -->|No| Refuse[Show validation or authorization error]
  Draft -->|Yes| DraftState[Persist draft record]
  Read --> State{Record state}
  DraftState --> State
  State -->|Draft with no signed note| Edit[UI allows field edit]
  State -->|Active| Active[Add/sign note; UI hides field editor]
  Active -->|Direct API field update| ApiEdit[Backend accepts author update]
  State -->|Completed| Amend[UI offers addendum]
  State -->|Archived| ReadOnly[Read-only; no addendum action]
  Edit --> Save{Permission, version and state valid?}
  Save -->|No| Refuse
  Save -->|Yes| Version[Persist record change/version and audit]
  ApiEdit --> End
  Active -->|Add/sign note| Note[Submit note operation]
  Note --> Save
  Amend --> AmendRequest[POST note endpoint]
  AmendRequest --> AmendGuard{Backend record status editable?}
  AmendGuard -->|No: completed is final| Refuse
  AmendGuard -->|Yes: draft or active| Addendum[Persist new unsigned note]
  Addendum --> End
  Version --> End[Refresh detail]
  ReadOnly --> End
  Refuse --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | Patient/resource scope and `records.view` | List/open record, detail, and version history | Reads clinical record only within Doctor's care scope; out-of-scope records are concealed | Existing record | Record detail/version list | `records.view` | `/doctor/medical-records`, detail | `GET /medical-records`, `/:recordId`, `/:recordId/versions`; `RecordService` | Out-of-scope resource, missing grant, not found | IMPLEMENTED backend and HTTP client; selected builds may use fixtures |
| 2 | Doctor | `records.edit`; valid Patient in directory/care scope | Complete Patient, visit, clinical and review steps, then create record | UI submits `POST /medical-records`, then separately `POST /medical-records/:recordId/notes`; backend creates a `draft` record and unsigned note | No record | `draft` record + unsigned note | `records.edit`; Doctor role, author/Patient scope | `/doctor/medical-records/new` | `NewMedicalRecordPage`; `httpRecordService`; `RecordController`; `RecordService`/repository | Validation/scope denial; first request failure creates nothing; second-request failure leaves record without note and UI reports its ID to avoid duplicate retry | IMPLEMENTED core Doctor HTTP workflow |
| 3 | Doctor | `records.edit`; eligible author and Patient scope | Edit fields where the UI permits; add a note or sign the authored note | Field edits create a version; note creation/signing are separate operations | `draft`/`active`; unsigned note | Updated version or signed/unsigned note | `records.edit`; record author for edit, note author for signature | Record detail/Edit dialog | `PATCH /medical-records/:recordId`; `POST /notes`; `POST /notes/:noteId/sign`; `RecordService` | Non-author, final status, stale update, note already signed | PARTIALLY_IMPLEMENTED; UI and API edit eligibility differ |
| 4 | Doctor | Record carries a signed note or has no notes | Add an addendum through the detail UI | Client enables the action for non-archived records and sends a new-note request; backend accepts only `draft`/`active` records | `draft`/`active`/`completed`/`archived` | New unsigned note for editable state; completed record unchanged on refusal; archived has no UI action | `records.edit` plus record scope; backend `assertEditable` | Record detail / Add addendum dialog | `POST /medical-records/:recordId/notes`; `RecordService.addNote` | UI permits an addendum on `completed`, but backend returns 409 `record_not_editable`; archived record is read-only | PARTIALLY_IMPLEMENTED; UI/server lifecycle mismatch |

The authoring form collects Patient/visit details, narrative, coded diagnoses, and a clinical note. The API adapter declares `persistsRecords: true` but `attachesVitals: false`; although the form can display/validate vital fields, this API create path does not persist vitals to the record. “Save as draft” is browser-session memory only, not a server-persisted medical record. Creation and note insertion are two API requests, so a failed second request leaves a created record without its note; the UI has a specific partial-success recovery state. Production builds select the HTTP adapter; development/demo builds may select fixtures. There are also lifecycle mismatches: the detail UI enables addenda on completed records, but the live backend note service rejects all states other than `draft` and `active`; archived records do not show the addendum action. The client exposes field editing only for a `draft` record with no signed note, while the backend permits the record author to update both `draft` and `active` records.

Evidence: `backend/src/modules/medical-records/controllers/record.controller.ts:77-246`; `backend/src/modules/medical-records/services/record-status.machine.ts:58-75`; `backend/src/modules/medical-records/services/record.service.ts:232-265,311-350,422-495`; `backend/prisma/schema/08-records.prisma:26,64,68,71`; `frontend/src/features/doctor/medical-records/routes.tsx:12-45`; `frontend/src/features/doctor/medical-records/pages/NewMedicalRecordPage.tsx:50-120,210-231`; `frontend/src/features/doctor/medical-records/http/http-record-service.ts:345-420`; `frontend/src/features/doctor/medical-records/model/record-lifecycle.ts:81-103`; `frontend/src/features/doctor/medical-records/components/detail/RecordQuickActions.tsx:32-70`; `frontend/src/features/doctor/medical-records/components/EditRecordDialog.tsx:40-60`; `frontend/src/features/doctor/medical-records/service.ts:1-15`; `frontend/src/api/seam.ts:58-67`. Tests: `frontend/src/features/doctor/medical-records/pages/NewMedicalRecordPage.test.tsx`; `frontend/src/features/doctor/medical-records/http/http-record-service.test.ts`; `backend/src/modules/medical-records/services/record-status.machine.spec.ts`.

**Documentation discrepancy:** `../08-implementation-gaps.md` lists GAP-005 as incomplete. Current source verifies the live create/note/edit/sign/status path described here, while also exposing the completed-record addendum mismatch documented above. That shared document was not changed under this task's file restriction; its gap classification should be reconciled separately.

## 9. Stage 6 — Laboratory interactions

```mermaid
flowchart TD
  Start[Open Doctor Labs] --> View[Browse catalogue or existing order]
  View --> Order{Create order UI/API available?}
  Order -->|UI integration unavailable| Gap[Workflow stops at partial screen/API seam]
  Order -->|Available| Submit[Submit order]
  Submit --> Authorized{labs.review and Patient scope pass?}
  Authorized -->|No| Denied[Return denial or validation]
  Authorized -->|Yes| Ordered[Persist ordered LabOrder]
  Ordered --> LabOps[Laboratory staff advances order and enters result]
  LabOps --> Complete[Processing/review/completion path]
  Gap --> End[No complete cross-role lab workflow]
  Denied --> End
  Complete --> End
```

Doctor and Laboratory share backend lab capabilities, but the end-to-end lab workflow is not complete. Doctor lab list/detail/catalogue screens exist; new-order UI and critical-result review are called out as incomplete. Laboratory has no dedicated order/result/review screens. The backend supports `LabOrder` create/list/transition/result/review under `labs.review`; status rules constrain result entry to `processing`, and completed orders require an addendum/attachment rather than being rewound.

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | `labs.review`; Patient in scope | Browse test catalogue or existing lab order | Returns catalogue/order read result | No order selected | Catalogue/detail | `labs.review` plus hospital/resource scope | `/doctor/labs`, detail | `GET /lab-tests/catalogue`, `GET /lab-orders`/`:id` | Missing permission, scope, unavailable UI adapter | PARTIALLY_IMPLEMENTED |
| 2 | Doctor | Valid Patient and order data | Create lab order if live form path is available | Backend validates and creates `ordered` order | No order | `ordered` | `labs.review` + Patient scope | New Lab Order | `POST /lab-orders`; `LabOrderService` | Frontend gap, invalid test/patient, denied scope | PARTIALLY_IMPLEMENTED; end-to-end path incomplete |
| 3 | Laboratory / Doctor | Order is `processing` for result entry; relevant role/scope passes | Advance order, enter result, review | Transitions and result/review are state-checked; completion persists result/review | `ordered`/`collected`/`processing` | `collected` → `processing` → `completed`, or cancelled | `labs.review` and hospital/resource checks | Laboratory workspace lacks dedicated operational screens | `POST /lab-orders/:id/transition`, `/results`, `/review` | Invalid transition/status, missing scope, incomplete staff UI | BACKEND_ONLY for lab-owned workflow |

Evidence: `backend/src/modules/labs/controllers/lab-order.controller.ts:86-204`; `lab-status.machine.ts`; `lab-result.service.ts`; `lab-review.ts`; `backend/prisma/schema/09-labs-pharmacy.prisma:21-`; screens `frontend/src/features/doctor/labs/routes.tsx:11-30`.

## 10. Stage 7 — Prescriptions and medication safety

```mermaid
flowchart TD
  Start[Open Doctor Pharmacy] --> Create[Draft prescription]
  Create --> Safety[Run safety check]
  Safety --> Clear{Safety rules pass?}
  Clear -->|No| Warning[Keep draft and show warning/block]
  Clear -->|Yes| Sign[Sign prescription]
  Sign --> Controlled{Controlled medication?}
  Controlled -->|Yes| Approval[Set pending approval]
  Controlled -->|No| Active[Set active]
  Active --> EndActive[Active; Pharmacy dispensing is not verified]
  Approval --> EndApproval[Pending approval]
  Warning --> End[No unsafe order activated]
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | Patient in scope; `prescriptions.create` | Create prescription draft | Validates clinical fields and stores draft | No prescription | `draft` | `prescriptions.create` plus patient/resource scope | `/doctor/pharmacy/new` | `POST /prescriptions`; `PrescriptionService` | Invalid medication, patient scope, unavailable live UI | PARTIALLY_IMPLEMENTED |
| 2 | Doctor | Draft exists | Run safety check and sign if allowed | Safety screen may block; signing moves ordinary medication to `active`, controlled medication to `pending_approval` | `draft` | `active` or `pending_approval` | `prescriptions.create`; safety policy | Doctor prescription detail | `/prescriptions/safety-check`, `POST /prescriptions/:id/sign` | Safety conflict, missing data, signature/state conflict | BACKEND_IMPLEMENTED; client integration partial |
| 3 | Doctor / authorized downstream actor | Active prescription and relevant authorization | Follow a downstream dispense/completion action only where a supported endpoint exists | Prescription state machine includes `dispensed`/`completed` vocabulary; no Pharmacy-authorized dispense endpoint or Pharmacy screen was found | `active` | No verified Pharmacy state change | Prescription controllers require `prescriptions.create`; Pharmacy ceiling excludes it | No Pharmacy dispensing screen | Prescription service/state machine | Do not infer a Pharmacy operation from the `dispensed` state; Pharmacy role is denied | NOT_IMPLEMENTED for Pharmacy user journey |

The `POST .../cancel` and `.../discontinue` path refuses a draft under current service rules, while a separate `DELETE /prescriptions/:prescriptionId` soft-delete/discard path exists for the prescriber. This distinction does not enable Pharmacy access. The existing shared business-rules page still records the draft-transition inconsistency; preserve it as a product/schema-documentation discrepancy rather than silently resolving it here. Evidence: `backend/src/modules/pharmacy/controllers/prescription.controller.ts:175-212`; `prescription-status.machine.ts:116-147`; `PrescriptionService.discard()`; `backend/prisma/schema/09-labs-pharmacy.prisma:218`; [DEC-004](../09-product-owner-decisions.md#dec-004-prescription-draft-cancellation).

## 11. Stage 8 — AI, messages, notifications, and emergency information

| Feature | Doctor capability and UI | Backend behavior | Status / limits |
|---|---|---|---|
| Doctor AI | `/doctor/ai` is behind `ai.use`; route/page is provider-dependent and may render an unavailable state. This is separate from Patient AI conversations. | `/ai/conversations` endpoints require `ai.use`; provider gateway currently unconfigured. | **PARTIALLY_IMPLEMENTED / provider-dependent**; normal generation returns 503. |
| Messages | Doctor messages/new-message/thread routes exist. | `ConversationController` requires `messages.send`; membership, recipient and content access are checked by services. | **PARTIALLY_IMPLEMENTED**; live/fixture selection and cross-role UX vary. |
| Notifications | Doctor notification center exists. | Authenticated notification list/read APIs and event delivery records exist; email depends on SMTP, SMS/push providers are unavailable. | **PARTIALLY_IMPLEMENTED** end-to-end. |
| Emergency alerts | No verified Doctor-facing emergency dispatch or live patient emergency alert workflow was found. | Patient AI red-flag output is persisted local text only and does not alert a Doctor. | **NOT_FOUND** as a Doctor alert/dispatch workflow. |

Evidence: `frontend/src/features/doctor/ai/routes.tsx:18-20`; `frontend/src/app/router/index.tsx` Doctor AI permission wrapper; `backend/src/modules/ai/controllers/ai-conversation.controller.ts:49-101`; `backend/src/modules/messaging/controllers/conversation.controller.ts:58-143`; `backend/src/modules/notifications/controllers/notification.controller.ts:62-147`; `backend/src/modules/ai/services/patient-ai.service.ts:178-222`.

## 12. Stage 9 — Account changes, session expiry, and logout

```mermaid
flowchart TD
  Start[Doctor session active] --> Change{Continue, logout, or access changes?}
  Change -->|Continue| Request[Call protected API]
  Request --> Check{Session and current standing valid?}
  Check -->|Yes| Continue[Return authorized result]
  Check -->|No| Denied[401/403; refresh or re-login]
  Change -->|Logout/revoke| Revoke[Revoke current session]
  Revoke --> Clear[Clear client session]
  Continue --> End[Remain in workspace]
  Denied --> End
  Clear --> LogoutEnd[Return to login]
```

Session refresh, logout, device/session revocation, password/account settings are shared auth services. A changed role, permission or ended employment changes future authorization; a stale client can encounter 401/403 and must refresh or re-authenticate. The exact user-facing result depends on the client and which context changed.

Evidence: `backend/src/modules/auth/controllers/auth.controller.ts:231-334`; `backend/src/modules/auth/controllers/account-security.controller.ts:56-121`; `backend/src/shared/authz/permission-resolver.service.ts:94-133`; `backend/src/modules/hospitals/services/hospital-staffing.service.ts`.

## 13. Cross-role scenario and state sequence

**Patient booking → Doctor decision:** A linked Patient selects a published slot; backend commits an appointment as `pending` and publishes `appointment.created`. The Doctor sees it only if the schedule/resource scope and current employment permit. The Doctor can approve (`confirmed`), reject/cancel, or propose slots (`awaiting-patient`) as allowed by the transition machine. A stale/withdrawn slot, missing Patient link, conflict, invalid status, or lost hospital standing stops the workflow. Staff web loader/adapter variation means the overall path is not a guarantee of full production UI integration.

**Status:** Patient booking and backend transition are **IMPLEMENTED**; the complete role-to-role browser-to-API UI path is **PARTIALLY_IMPLEMENTED**.

Evidence: `backend/src/modules/appointments/services/patient-booking.service.ts:146-238`; `appointment.controller.ts:66-174`; `appointment-status.machine.ts`; `backend/prisma/schema/07-scheduling.prisma:67-`; [Patient journey](01-patient-journey.md).

## 14. Implementation status summary

| Area | Status | What is and is not established |
|---|---|---|
| Registration/authentication | IMPLEMENTED | Doctor self-registration and shared login/session exist; invitation is not the Doctor onboarding path. |
| Verification/employment | PARTIALLY_IMPLEMENTED | Separate backend verification and hospital-employment paths; not one unified lifecycle or complete UI. |
| Dashboard/navigation | IMPLEMENTED navigation; data mixed | Doctor shell and route tree exist; live/fixture behavior varies. |
| Appointments | PARTIALLY_IMPLEMENTED overall | Strong backend transitions; UI/adapter integration varies. |
| Patient search/profile | PARTIALLY_IMPLEMENTED | Backend scope and reveal controls exist; client data source varies. |
| Medical records | PARTIALLY_IMPLEMENTED | Live create/note/sign/edit/status paths exist, but UI/API edit eligibility differs and completed-record addendum is offered by the UI but refused by the backend; vitals are not persisted by the HTTP authoring adapter; save-as-draft is session-only; Patient record visibility remains limited/unresolved. |
| Laboratory | PARTIALLY_IMPLEMENTED | Backend operations exist; ordering/critical review and Laboratory workspace incomplete. |
| Prescriptions | PARTIALLY_IMPLEMENTED | Doctor APIs/UI and safety rules exist; draft cancellation conflict and downstream dispense limitations remain. |
| AI | PARTIALLY_IMPLEMENTED / provider-dependent | No configured provider; 503 for ordinary generation. |
| Messages/notifications | PARTIALLY_IMPLEMENTED | Core backend data paths exist; client/channel integration incomplete. |
| Doctor-facing Emergency dispatch | NOT_FOUND | No verified alert or responder workflow. |

## 15. Source evidence and related documentation

- Routes/screens: `frontend/src/app/router/index.tsx:408-438`; `frontend/src/features/doctor/{appointments,patients,medical-records,labs,pharmacy,ai,messaging,notifications}/routes.tsx`; [screen inventory](../05-screen-inventory.md)
- Registration/verification/employment: `backend/src/modules/auth/dto/register.schema.ts:127-179`; `backend/src/modules/doctors/controllers/doctor-verification.controller.ts:30-42`; `admin-doctor.controller.ts:53-170`; `backend/src/modules/hospitals/controllers/hospital-staffing.controller.ts:44-86`
- Authorization and hospital standing: `backend/src/shared/authz/authz-policy.ts:105-143`; `backend/src/shared/authz/authorization.guard.ts:154-169`; `backend/src/shared/authz/tenant-context.resolver.ts`
- Appointments: `backend/src/modules/appointments/controllers/appointment.controller.ts:66-174`; `appointment-status.machine.ts`; `patient-appointment.policy.ts`; `backend/prisma/schema/07-scheduling.prisma:67,187,263`
- Records/labs/prescriptions: `backend/prisma/schema/08-records.prisma:26,64,68,71`; `09-labs-pharmacy.prisma:21,218`; see Stage 5 for Doctor record UI/API/tests and Stage 6–7 for incomplete Lab/Pharmacy paths.
- See also [business rules](../02-business-rules-and-state-machines.md), [API traceability](../06-api-and-database-traceability.md), [gaps](../08-implementation-gaps.md), [product-owner decisions](../09-product-owner-decisions.md)
