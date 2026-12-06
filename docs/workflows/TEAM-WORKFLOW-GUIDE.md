# Medora Team Workflow Guide

This guide is an accessible starting point for the four people working on Medora. It connects the existing workflow documentation and describes the repository's verified behavior; it is not a product specification or a claim that every feature is production-ready.

## 1. Introduction

Medora is a healthcare management platform with a patient mobile app, a staff web application and a shared backend API. It aims to help patients find care and manage appointments while helping clinicians and hospital staff handle related operational and clinical workflows.

The applications are separate clients of the backend; the patient app does not communicate directly with the staff web application. The backend owns shared business rules and authorization. PostgreSQL stores the system's durable records. Some clients can use fixture or mock adapters instead of live APIs, and integrations such as AI generation and push delivery depend on configuration or providers that are not currently present.

The system has seven seeded authentication role codes: `admin`, `doctor`, `reception`, `laboratory`, `pharmacy`, `nurse` and `patient`. A guest is an unauthenticated visitor, not an eighth authentication role. See [Roles and Permissions](01-roles-and-permissions.md) and [Administrative Hierarchy](01-administrative-hierarchy.md).

## 2. What Medora Does

The patient-facing application supports account access, hospital and doctor discovery, appointment booking, appointment management, selected health information, messaging, AI assistant screens and emergency guidance. Patient access to protected workflows depends on the patient's own identity and, for record-backed tasks, an appropriate patient-record link.

The staff-facing web platform provides role-specific areas for doctors, administrators, reception, laboratory and pharmacy. A visible page or button does not itself authorize an operation: the backend checks the user, capability, hospital scope and resource relationship.

At a high level:

1. A patient or staff member uses an application.
2. The application sends a request to the backend API, unless that feature is currently using a mock/fixture adapter.
3. The backend authenticates and authorizes applicable requests, runs the business operation and uses Prisma to access PostgreSQL.
4. The backend returns a response; the client updates its state or shows an error.
5. Some operations create outbox events or notification jobs. Email, object storage, AI generation and other external services work only to the extent their providers are configured.

The source-backed [System Overview](00-system-overview.md) and [API and Database Traceability](06-api-and-database-traceability.md) contain deeper diagrams and traces.

## 3. System Architecture

The API is a NestJS application served under `/api/v1`; its domain modules are registered by the root application module. The client applications are independent consumers. PostgreSQL and Prisma are the database source of truth in `backend/prisma/`. The backend can use Redis/BullMQ for jobs, but inline jobs are the default. File, AI, email and notification provider availability is configuration-dependent.

### High-level architecture

```mermaid
flowchart LR
  Visitor[Guest or patient] --> Mobile[Patient app]
  Staff[Doctor or staff user] --> Web[Staff web frontend]
  Mobile -->|HTTP or SSE| API[NestJS API /api/v1]
  Web -->|HTTP or selected mock adapter| API
  Web -. selected mock adapter .-> Fixtures[Frontend fixtures]
  Mobile -. selected fixture adapter .-> Fixtures
  API --> Authz[Authentication and authorization]
  Authz --> Domain[Domain controllers and services]
  Domain --> Prisma[Prisma]
  Prisma --> PG[(PostgreSQL)]
  Domain --> Outbox[Outbox and job services]
  Outbox --> Inline[Inline job driver by default]
  Outbox -. if JOBS_DRIVER=bullmq .-> Redis[(Redis / BullMQ)]
  Domain --> Files[S3-compatible file storage]
  Domain --> Mail[SMTP email]
  Domain --> Notify[In-app notification records]
  Domain --> AIGateway[AI gateway]
  AIGateway -->|Current binding: unconfigured / 503| NoProvider[No active model provider]
  Notify --> Channels[Email provider-dependent; SMS/push no provider]
```

The API prefix is set in `backend/src/main.ts:20-35`; module registration is in `backend/src/app.module.ts:38-61`. The AI gateway binds to an unconfigured inner adapter in `backend/src/shared/ai/ai.module.ts` and `unconfigured-ai-gateway.ts`. “S3-compatible,” “SMTP” and “BullMQ” describe supported code paths, not proof that a particular deployment has configured them.

### 4. Applications and Components

### System interaction map

This view emphasizes which component hands information to the next. Dashed paths are optional or configuration-dependent, not guaranteed integrations.

```mermaid
flowchart TD
  User[Patient or staff member] --> Client[Mobile app or web SPA]
  Client --> Adapter{Feature adapter}
  Adapter -->|Live| API[Backend API]
  Adapter -->|Mock/fixture selected| LocalData[Local fixture response]
  API --> Auth[Authenticate and authorize]
  Auth --> Controller[Controller and validation]
  Controller --> Service[Domain service]
  Service --> Data[Prisma and PostgreSQL]
  Service --> Event[Outbox or notification event]
  Event --> JobChoice{Configured job driver}
  JobChoice -->|Default inline| InProcess[In-process job worker]
  JobChoice -. JOBS_DRIVER=bullmq .-> Broker[Redis and BullMQ]
  InProcess --> Worker[Run scheduled or event work]
  Broker --> Worker
  Worker --> Delivery[In-app records or SMTP email]
  Worker --> Background[Other registered background work]
  Service -. file operation .-> ObjectStore[S3-compatible storage]
  Delivery -. no provider .-> Skipped[SMS/push recorded as skipped]
  Service -. AI message .-> Gateway[AI gateway]
  Gateway -->|Current unconfigured binding| Unavailable[503 for normal generation]
  Service --> Controller
  Controller --> ApiResponse[Response, stream or error]
  ApiResponse --> Client
  Client -->|Render result or recovery state| User
  LocalData --> Client
  Data --> Service
```

| Component | What it does and who uses it | Information in and out | Current implementation status |
|---|---|---|---|
| `frontend/` | React web SPA for Doctor, Admin, Reception, Laboratory and Pharmacy workspaces. | Takes staff input; sends live HTTP requests or uses the selected mock adapter; renders API or fixture results. | Authentication and route guards exist, but adapters vary by feature. `frontend/src/features/auth/service.ts` selects HTTP or mock auth; route trees are in `frontend/src/app/router/index.tsx`. |
| `patient-app/` | React Native/Expo mobile application, intended for patients only. | Takes patient input; `ApiClient` sends HTTP requests with mobile-specific auth behavior and can stream AI events; the app renders responses and offline/unavailable states. | Live HTTP services coexist with fixtures. `patient-app/src/navigation/RootNavigator.tsx:66-111` restricts the authenticated app; `patient-app/src/api/client.ts` owns network requests. |
| `backend/` | NestJS API: controllers receive requests, guards enforce access, services apply domain rules, repositories/Prisma persist or retrieve data. | Receives validated HTTP input and authentication context; returns API responses, streams or errors; may publish outbox/job work. | Core API and domain modules exist. Route integration with both clients is feature-dependent. `backend/src/main.ts:24-35`; `backend/src/app.module.ts:38-61`. |
| `backend/prisma/` | Database definitions, seeds and migration history. | Defines the models and constraints used by backend data operations. | This is the repository's database source of truth; PostgreSQL is declared in `backend/prisma/schema/00-conventions.prisma:33-35`. |
| PostgreSQL | Durable relational data store used through Prisma and selected SQL operations. | Stores accounts, roles, affiliations, appointments, clinical/operational records, messages, notification state and other domain data. | Implemented as the configured database dependency. Constraints and migrations enforce selected invariants; do not assume every rule is database-enforced. |
| Redis and BullMQ | Optional broker for scheduled/background jobs. | Receives jobs/schedules and provides broker-backed processing when selected. | `JOBS_DRIVER=inline` is the default; BullMQ is selected with `JOBS_DRIVER=bullmq`. See `backend/src/shared/jobs/jobs-kernel.module.ts:28-65` and `backend/.env.example:194-199`. |
| File/object storage | Backend file service for documents, attachments and other stored files. | Accepts file content and metadata; stores objects through an S3-compatible adapter and metadata in the application database. | S3-compatible adapter is bound, but working storage depends on environment configuration. Malware scanning is unconfigured unless ClamAV is supplied; in that state files remain unavailable behind the scan gate. See `backend/src/shared/files/file-storage.module.ts:15-52`. |
| AI gateway | Provider-independent backend boundary used by AI features. | Receives prompt/context requests; would stream model output if a provider adapter is configured. | Current inner binding is `UnconfiguredAiGateway`; normal generation returns 503. Patient red-flag responses are deterministic local text and do not call a model. See `backend/src/shared/ai/ai.module.ts` and `backend/src/modules/ai/services/patient-ai.service.ts:178-217`. |
| Communication and notifications | Backend conversation/message services and event-driven notification records/delivery. | Stores threads/messages and notification records; email can go through SMTP, while channels without providers are skipped as `no-provider`. | Messaging is partial across clients; in-app notifications are records, email is provider-dependent, and SMS/push providers are not configured. See `backend/src/modules/notifications/services/notification-delivery.service.ts:15-25,279-304`. |

The patient app uses a single API client; its request path sends `X-Client-Type: mobile` and bearer authorization where available (`patient-app/src/api/client.ts:325-410`). There is no verified direct client-to-client connection between `frontend/` and `patient-app/`.

## 5. Users, Roles and Administrative Scopes

### Terms that must not be confused

- **Authentication role:** the role code attached to a user account, such as `doctor` or `patient`. Seven codes are seeded; the database also supports custom role rows (`backend/prisma/seed/permissions.ts:160-219`; `backend/prisma/schema/02-lookups.prisma:30-57`).
- **Administrative scope:** the organizational authority resolved for an `admin` account. The two positive scopes are `platform` and `hospital`; `none` is a fail-closed result, not a third scope (`backend/src/shared/authz/admin-scope.service.ts:1-29`).
- **Hospital membership/standing:** an active hospital affiliation for non-doctor staff, an employment for doctors, or a hospital role assignment for Hospital Admin. These provide organizational context; they do not automatically grant every capability.
- **Job position:** a roster value such as Nurse or Receptionist. It is not necessarily a sign-in role; `receptionist` is a staff-position alias for the `reception` authentication role.
- **Permission/capability:** a specific operation such as `patients.view` or `labs.review`. Runtime grants are narrowed by role ceilings, locks, standing, route decorators and resource scope.
- **Department:** a data association, not a general authorization scope. No general department-level authorization decorator, role or membership boundary was found (`backend/src/shared/authz/authz.decorators.ts:80-96`; see [GAP-021](08-implementation-gaps.md)).

### Role and scope summary

| Role or category | Account entry | Application and landing page | What is supported | Scope and important limits | Journey |
|---|---|---|---|---|---|
| Guest (not an auth role) | Public entry; patient/doctor registration, login, recovery, email verification, or invitation acceptance where invited. | Web public/auth routes; mobile onboarding, welcome, auth and Emergency. No dashboard. | Public account entry and unauthenticated emergency guidance. | No authenticated role or permission bundle. Registration does not create a linked patient record automatically. | [Guest](03-user-journeys/00-guest-journey.md) |
| `patient` | Public registration, then verification and sign-in; patient record linking is a separate step. | Patient app; Home tabs after patient eligibility succeeds. | Discovery, booking, cancellation/reschedule requests, permitted profile/test status, messages and AI/Emergency screens. | Self/ownership access; record-backed booking and personal AI require the relevant link. Does not use staff web workspace or receive staff capabilities. | [Patient](03-user-journeys/01-patient-journey.md) |
| `doctor` | Public doctor registration; verification and active hospital employment are distinct lifecycle conditions. | Web `/doctor`, normally `/doctor/overview`; mobile rejects Doctor. | Clinical patient access, appointment work, records, prescriptions, labs, messaging and AI as route and capability checks allow. | Active hospital employment and patient/care scope apply. Platform-level user/administrative functions are not doctor authority. | [Doctor](03-user-journeys/02-doctor-journey.md) |
| `admin` — Platform Admin | Bootstrap or admin invitation with MFA lifecycle; explicit platform grant. | Shared web `/admin` shell. | Cross-hospital organizational administration; account/role operations, invitations, doctor verification, platform settings, global matrix and audit export where implemented. | Organization-wide administration does not grant standing access to clinical PHI. Platform Admin is explicitly refused some hospital operational actions, including appointment oversight. | [Administrator](03-user-journeys/03-admin-journey.md) and [authority matrix](01-administrative-hierarchy.md) |
| `admin` — Hospital Admin | Admin identity plus one active hospital admin assignment. | Same web `/admin` shell as Platform Admin. | Own-hospital configuration, department setup, local staff affiliation start/end, masked patient directory, local appointment oversight and hospital custom-role creation. | Confined to its assigned hospital. Platform-tier invitation, global account/role, doctor verification and global matrix operations are denied; no standing PHI. Department membership is not a general authorization boundary. | [Administrator](03-user-journeys/03-admin-journey.md) and [authority matrix](01-administrative-hierarchy.md) |
| `reception` | Platform-issued invitation and hospital affiliation; no public Reception registration. | Web `/reception`. | Masked patient directory, appointment oversight if capability permits, reschedule queue and queue/waiting-room screens. | Active hospital context; queue/waiting-room API access is narrower than the full administration API. No clinical authoring, prescribing or lab review by role ceiling. | [Reception](03-user-journeys/04-reception-journey.md) |
| `laboratory` | Platform-issued invitation and hospital affiliation; no public Laboratory registration. | Web `/laboratory`, catalogue landing. | Catalogue and patient directory screens; backend lab APIs require `labs.review`. | Hospital/resource checks still apply. Lab order/result/review API operations do not amount to a complete lab-owned screen workflow. | [Laboratory](03-user-journeys/05-laboratory-journey.md) |
| `pharmacy` | Platform-issued invitation and hospital affiliation; no public Pharmacy registration. | Web `/pharmacy`, with patient directory and settings. | Limited directory/messaging capabilities and backend medication/prescription code for authorized roles. | Pharmacy ceiling excludes `prescriptions.create`; no dedicated pharmacy prescription/dispensing journey is implemented. | [Pharmacy](03-user-journeys/06-pharmacy-journey.md) |
| `nurse` | No public registration or invitation path. A Platform Admin can assign the role to an existing account; a demo seed is not an onboarding workflow. | No supported web workspace; patient app rejects Nurse. | Backend principal and limited generic API capability ceiling; no default grants. | Protected staff operations still require active hospital standing, explicit per-user grants within the nurse ceiling, and resource checks. No nurse-specific workflow is defined. | [Nurse: no dedicated workflow](03-user-journeys/07-nurse-journey.md) |

The role table reflects seven seeded authentication codes, not seven completed user-facing workspaces. `Platform Admin` and `Hospital Admin` are scopes for the same `admin` role, not two extra role codes. No separate System Admin, Hospital Manager, Department Admin or Department Manager implementation was found.

### Custom roles

The backend can create hospital-scoped roles from a base role and resolve their stored grants and per-user overrides, subject to the base-category ceiling. A Platform Admin can assign an existing account a custom role when hospital checks pass. The standard invitation allowlist, five-role permission editor and frontend role union do not support a complete custom-role lifecycle: there is no custom-role invitation, role-wide permission editor or supported web/mobile workspace. See [Custom roles](01-roles-and-permissions.md) and [GAP-010](08-implementation-gaps.md).

## 6. User Journeys

The journeys below are summaries to orient a new teammate. Each linked file contains the detailed workflow table, failure cases, evidence and screens. A journey document can describe an unavailable workflow; it does not imply the workflow itself is operational.

### Guest

Start at a public web or mobile entry point. A visitor can log in, recover an account, verify email, use OTP where required, register as a patient or doctor, or accept an invitation. Registration accepts patient/doctor roles, not Nurse or other staff roles. After successful authentication, the backend resolves the account role; the patient app admits only Patient, and the web app supports five staff workspaces. An unsupported role such as Nurse has no usable web workspace. Emergency guidance is available without a session, but dispatch is not. Failures include invalid credentials, locked/inactive account, unverified email, OTP failure, offline session confirmation and unsupported role. See [JRN-100](03-user-journeys/00-guest-journey.md).

### Patient

Register and verify a Patient account, sign in, and let the root navigator restore or establish the session. A patient may need to link an existing patient record separately. Home and the five-tab navigation provide discovery, appointments, messages and profile; the app also exposes AI and Emergency surfaces.

For booking, the app requests published slots, collects the visit details and submits the selected slot. Backend checks include patient link, slot availability, hospital/insurance rules, open-appointment cap and concurrent booking conflicts. A successful booking starts `pending`; a Doctor or permitted staff member then handles the appointment. Cancellation and reschedule requests have separate policy checks; a reschedule request does not itself change the booked time. A non-red-flag AI message normally receives 503 while no provider is configured; a matched deterministic red flag returns local escalation guidance without a model call. Health-record screens do not expose all clinical records or prescriptions; lab results are status-only. Messaging, notification delivery, data export and account closure have incomplete or unresolved parts. See [JRN-101](03-user-journeys/01-patient-journey.md).

### Doctor

A Doctor account can be registered publicly, but verification and active hospital employment are separate conditions for clinical access. After login, the web route resolves the Doctor role and context and opens `/doctor/overview`. Patient reads and actions depend on capability plus hospital and patient-care scope; identity reveal has a separate audited/elevated path.

Doctor pages cover appointments, patient profiles, medical records, lab orders, prescriptions, AI, messages and notifications. Backend state machines and API services exist for many of these, but some UI paths use fixtures or lack complete live integration. Records can be directly edited only in allowed states; finalized content needs an amendment/version path. Prescription safety checks and lab states exist, but gaps remain in authoring, lab-order/review UX and reliable live workflows. See [JRN-102](03-user-journeys/02-doctor-journey.md).

### Platform Admin and Hospital Admin

Both use `admin` authentication and the same `/admin` screen tree. After login, backend scope resolution—not a different login form—determines which actions may proceed.

- **Platform Admin:** explicit platform grant; manages organization-wide data across hospitals, including supported hospital creation/status, account invitations/status/role changes, doctor verification, global permission matrix, platform settings and audit export. It has no standing clinical PHI access and is explicitly refused some hospital operational functions.
- **Hospital Admin:** exactly one hospital admin assignment; handles supported configuration and local staffing/department operations for that hospital, plus masked patient directory and appointment oversight. It cannot use platform-tier account/invitation/verification/global-matrix operations. Starting or ending a local affiliation is not the same as suspending a global account.

Shared screens may still expose links that result in a backend 403. Neither scope creates department-level authorization. See [JRN-103](03-user-journeys/03-admin-journey.md), the [authority matrix](01-administrative-hierarchy.md) and [GAP-011/GAP-022](08-implementation-gaps.md).

### Reception

An invited Reception account needs active hospital affiliation. Login routes it to `/reception`. It can use the masked patient directory, appointment oversight when the required capability is present, reschedule-request queue and queue/waiting-room screens. Hospital scope is enforced by backend routes/services; queue endpoints are limited and should not be read as permission to all administration operations. Live/mock coverage and some patient write actions require verification. See [JRN-104](03-user-journeys/04-reception-journey.md).

### Laboratory

An invited Laboratory user enters `/laboratory`, with catalogue and patient-directory screens. The account has the seeded `labs.review` capability, subject to hospital/resource checks, and backend lab order, result and review endpoints exist. However, the Laboratory workspace does not provide dedicated order/result/review screens. The operational path is therefore backend-only or partial, not a complete laboratory user journey. See [JRN-105](03-user-journeys/05-laboratory-journey.md).

### Pharmacy

An invited Pharmacy user enters `/pharmacy`, where the available workspace is limited to patient directory/settings. Although prescription models and endpoints exist for authorized roles, the Pharmacy role ceiling excludes `prescriptions.create`, which the prescription routes require. Pharmacy cannot complete a prescription/dispensing workflow in the current implementation. See [JRN-106](03-user-journeys/06-pharmacy-journey.md).

### Nurse

Nurse is a seeded role and staff-position value, but has no public registration, invitation flow, route tree, dashboard or mobile workspace. An existing account can be assigned Nurse and affiliated with a hospital. The role has no default capabilities; eligible per-user grants are limited by the Nurse ceiling and still require standing and resource checks. These generic backend rules do not create a Nurse-facing workflow. See [JRN-107](03-user-journeys/07-nurse-journey.md).

## 7. Shared Business Workflows

The table gives the short version of the shared lifecycle. Detailed states and transitions are in [Business Rules and State Machines](02-business-rules-and-state-machines.md); cross-role flows are in [Shared Workflows](04-shared-workflows.md).

| Workflow | Who starts/participates | Main path and outcome | Failure or incomplete part |
|---|---|---|---|
| Registration and authentication | Guest; Patient, Doctor, invited staff/Admin | Registration is validated; email verification and login/session resolution follow. Admin invitation includes MFA setup. | Only Patient/Doctor public registration; Nurse/custom roles are not invite roles. Login can fail for invalid, inactive, locked or unsupported accounts. |
| Hospital affiliation and scope | Platform/Hospital Admin; Doctor/staff | Backend resolves one active doctor employment, staff affiliation or admin assignment into trusted hospital/admin context. | Missing/ambiguous/inactive context is denied; no general department scope. |
| Patient account linking | Patient; hospital staff | Patient account is associated with a patient record via the supported link/claim workflow; later self-service uses that association. | Patient registration alone does not create/link a patient record; invalid/expired code or wrong scope fails. |
| Patient appointment booking | Patient, then Doctor or permitted staff | Published slot -> linked-patient/eligibility checks -> transaction -> `pending` appointment -> doctor/staff action. | Taken/expired slot, unlinked patient, coverage/limit/conflict; client integration varies outside the patient booking path. |
| Cancellation and reschedule | Patient; Doctor/staff decision-maker | Patient can cancel under status/time policy. Reschedule begins as a request with a 48-hour lifecycle; approval applies a new time. | Terminal/past appointments, duplicate/expired request or hospital context errors. |
| Doctor/staff management | Platform Admin; Hospital Admin for local standing | Platform Admin handles invitations/global account role/status and doctor verification; either admin scope may manage permitted local employment/affiliation operations for an allowed hospital. | Hospital Admin cannot perform platform-tier account/invitation/verification operations. Global suspension and local affiliation end are different. |
| Medical records | Doctor/authorized clinical actors; patient only where route/decision allows | Record lifecycle is draft -> active -> completed -> archived, with amendments/versioning rather than direct edits to finalized records. | Authoring UI is incomplete in some live paths; patient visibility is limited/unresolved. |
| Prescriptions | Doctor; backend safety/approval flow | Draft -> safety checks -> active or pending approval; later dispense/completion states exist for authorized routes. | Pharmacy role is not authorized by its ceiling; draft cancellation behavior conflicts with older decision/schema artifacts. |
| Laboratory | Doctor and Laboratory role | Orders move through ordered, collected, processing, completed/cancelled; results are entered while processing. | Lab-owned order/result/review screens and some doctor ordering/critical review integrations are incomplete. |
| AI and emergency | Patient or Doctor for AI; Patient/Guest for Emergency UI | Patient red-flag matching can return fixed local guidance; configured-provider path would stream responses. Emergency screen shows guidance and configured local call affordances. | No provider currently configured; no verified emergency dispatch or human escalation. Red-flag policy needs clinical/product approval. |
| Messaging and notifications | Patients and authorized staff | Membership-scoped conversations/messages are stored; domain events create notification records and delivery attempts. | Patient unread/push UX is incomplete; email depends on SMTP; SMS and push have no configured provider. |
| Session expiry and permission changes | Any authenticated user; administrator changes | Refresh/session resolution restores access; changed permissions are re-resolved when a new token is issued. | Expired refresh, offline confirmation or revoked scope can require re-login or produce 401/403. |

### Authentication and account-entry path

```mermaid
flowchart TD
  Start[Guest opens web or mobile app] --> Entry{Choose entry}
  Entry -->|Patient or Doctor signup| Register[Validate allowed registration role]
  Register --> Verify[Email verification]
  Verify --> Login
  Entry -->|Existing account or invited account| Login[Login]
  Login --> Checks{Credentials, account state and MFA}
  Checks -->|Invalid, inactive or locked| AuthError[Show auth error or recovery]
  Checks -->|MFA required| OTP[Verify OTP or recovery code]
  Checks -->|Valid without MFA| Session[Create or restore session]
  OTP --> Session
  Session --> Resolve[Resolve role, capabilities and scope]
  Resolve --> Client{Supported client role?}
  Client -->|Patient in mobile app| PatientHome[Patient tabs]
  Client -->|Doctor/admin/reception/laboratory/pharmacy in web| StaffHome[Role workspace]
  Client -->|Nurse, custom role or wrong app| Unsupported[No supported workspace]
```

### Appointment lifecycle

```mermaid
flowchart TD
  Discover[Patient discovers Doctor] --> Slots[Request published slots]
  Slots --> Available{Slot available and future?}
  Available -->|No| Retry[Choose another slot]
  Available -->|Yes| Eligibility{Patient linked and booking rules pass?}
  Eligibility -->|No| BookingError[Return validation, link, coverage or limit error]
  Eligibility -->|Yes| Commit[Create pending appointment in transaction]
  Commit --> Event[Publish appointment.created]
  Event --> Decision{Doctor or permitted staff action}
  Decision -->|Approve| Confirmed[Confirmed/scheduled state]
  Decision -->|Reject or cancel| Cancelled[Cancelled]
  Decision -->|Propose different time| Awaiting[Awaiting patient response]
  Awaiting -->|Resolve proposal| Resolved[Updated appointment state]
  Confirmed --> PatientAction{Patient action before start?}
  PatientAction -->|Cancel| Cancelled
  PatientAction -->|Request reschedule| Request[Pending request; 48-hour expiry]
  Request -->|Approved| Resolved
  Request -->|Rejected, withdrawn or expired| Original[Original appointment remains]
```

The initial patient booking state is `pending`, not automatically confirmed. The backend controller requires an idempotency key and the service applies patient ownership, slot, cap, overlap and hospital rules (`backend/src/modules/appointments/controllers/patient-booking.controller.ts:47-69`; `backend/src/modules/appointments/services/patient-booking.service.ts:146-218`). The complete state machine is in `backend/src/modules/appointments/services/appointment-status.machine.ts` and the [business-rules document](02-business-rules-and-state-machines.md).

### Hospital staff and account management

```mermaid
flowchart TD
  AdminLogin[Admin login] --> Scope{Resolved admin scope}
  Scope -->|Platform| PlatformOps[Platform-tier operations]
  Scope -->|One hospital| HospitalOps[Hospital-tier operations]
  PlatformOps --> Invite[Invite supported role or change global account/role]
  PlatformOps --> VerifyDoctor[Verify Doctor or assign hospital standing]
  HospitalOps --> LocalStaff[Start or end local staff affiliation]
  HospitalOps --> Department[Configure own hospital departments]
  Invite --> Check[Backend role, route tier and scope checks]
  VerifyDoctor --> Check
  LocalStaff --> Check
  Department --> Check
  Check -->|Allowed| Outcome[Persist permitted operation]
  Check -->|Wrong tier, hospital or capability| Denied[403 or scope denial]
```

Hospital Admin can manage local affiliations but does not thereby invite users or change global account status/authentication roles. Platform Admin can perform supported cross-hospital organizational operations but has no standing PHI access. For action-by-action boundaries see the [administrative authority matrix](01-administrative-hierarchy.md).

### AI and emergency behavior

```mermaid
flowchart TD
  PatientInput[Patient enters AI message] --> Ownership[Check patient role and conversation ownership]
  Ownership --> RedFlag{Deterministic red flag match?}
  RedFlag -->|Yes| LocalAnswer[Persist fixed local escalation answer; no model call]
  RedFlag -->|No| Provider{AI provider configured?}
  Provider -->|No| Unavailable[503; no normal message persisted]
  Provider -->|Yes| Context{Personal mode?}
  Context -->|Yes| Link{Patient record linked?}
  Link -->|No| ContextDenied[Refuse personal context]
  Link -->|Yes| Generate[Read permitted context and request generation]
  Context -->|No| Generate
  Generate --> Stream[Persist/stream response]
  Emergency[Patient or Guest opens Emergency screen] --> Guidance[Show bundled guidance]
  Guidance --> Call[Optional configured phone call action]
  LocalAnswer --> NoDispatch[No human dispatch or verified escalation]
  Call --> NoDispatch
```

The emergency screen is local guidance, optionally with build-configured call numbers; the mobile emergency service has no HTTP contacts route (`patient-app/src/features/emergency/service.ts:14-38`). A red-flag answer is not a diagnosis and does not alert a clinician or emergency service. Normal patient AI generation currently returns 503 before writing a turn if the gateway is unconfigured (`backend/src/modules/ai/services/patient-ai.service.ts:178-217`).

## 8. End-to-End Scenarios

### Scenario A: A patient books an appointment

1. The patient opens Discover and selects a published slot. The mobile UI does not invent slots; it requests them from the API (`patient-app/src/features/appointments/booking/BookingFlow.tsx:17-34`).
2. The client submits the appointment through its HTTP service. The API controller requires an authenticated patient and an idempotency key; the service resolves the patient from the session rather than accepting an arbitrary patient ID (`backend/src/modules/appointments/controllers/patient-booking.controller.ts:47-69`).
3. The backend checks that the patient record is linked and the slot remains bookable, then applies hospital, visit type, insurance/limit and concurrency rules. Repository writes are transactional and use the hospital tenant context (`backend/src/modules/appointments/services/patient-booking.service.ts:146-218`; `backend/src/modules/appointments/repositories/patient-booking.repository.ts:519-565`).
4. The appointment is created as `pending`, and an `appointment.created` event can be published. A Doctor or permitted staff member performs the next supported action; the booking is not automatically confirmed.
5. The patient sees updated appointment state or a validation/conflict error and may later cancel or request rescheduling under policy. Tests include patient-action policy boundaries (`backend/src/modules/appointments/services/patient-appointment.policy.spec.ts`).

Status: the patient API/client booking path is implemented; the wider staff-facing experience is mixed/live-mock by feature.

### Scenario B: A Doctor handles a patient

1. The Doctor signs in; the backend resolves role, effective permissions and active clinical/hospital standing.
2. A patient read requires the route capability and relevant hospital/patient-care scope. Identifiers remain masked unless a separate audited reveal/elevation path succeeds.
3. Record actions are constrained by role capability, patient/resource scope and record state. Draft/active records can be edited directly; completed/archived records use amendment/versioning.
4. The Doctor can use appointment, prescription and lab APIs where permissions and workflow state allow. UI integration is not complete across all modules; an API/model does not prove a full clinical workflow.

Status: backend clinical capabilities exist, but user-facing live coverage is partial. See [Doctor journey](03-user-journeys/02-doctor-journey.md), [BR-000](02-business-rules-and-state-machines.md) and [GAP-004/GAP-005](08-implementation-gaps.md).

### Scenario C: A Hospital Admin manages local staff

1. An `admin` session resolves to exactly one `hospital` scope; no hospital is inferred when scope data is missing or ambiguous.
2. Hospital Admin uses a hospital-tier staffing route for its assigned hospital. Backend decorators and service checks enforce the boundary.
3. Starting/ending an affiliation changes local hospital standing; it is not equivalent to changing the global user account's active state.
4. Platform-tier invitation, global role/status changes, Doctor verification and administrator scope assignment remain Platform Admin operations. Both scopes use the same visible admin shell, so some requests can return 403.

Status: backend scope separation is implemented; scope-aware frontend navigation and full local account onboarding remain gaps. See [JRN-103](03-user-journeys/03-admin-journey.md), [GAP-011](08-implementation-gaps.md) and [DEC-016](09-product-owner-decisions.md).

### Scenario D: A patient uses the AI assistant

The app sends a patient message to the patient-specific API. The service checks role and conversation ownership, then checks deterministic red flags. A match produces and persists fixed local guidance without calling the gateway. A normal request checks provider configuration; with the current unconfigured adapter it returns 503 and does not persist a normal turn. If later configured, personal mode also requires a linked patient record and reads allowed context before streaming. This is not a clinical diagnosis or human escalation.

Status: AI screens, storage/prompt infrastructure and red-flag behavior exist; model generation is provider-dependent and currently unavailable. See [WF-05](04-shared-workflows.md), [GAP-001/GAP-015](08-implementation-gaps.md) and [DEC-001/DEC-002](09-product-owner-decisions.md).

### Scenario E: A patient or guest opens Emergency

Emergency can be opened while signed in or signed out. The app renders bundled guidance offline and can offer a call action only when an operator-configured number exists. The app currently has no backend emergency-contact endpoint and Medora does not dispatch or confirm a human response. Do not describe the AI red-flag answer as an alert.

Status: UI guidance/call affordance is implemented; dispatch and clinical escalation are not found. See [WF-06](04-shared-workflows.md) and [DEC-002/DEC-013](09-product-owner-decisions.md).

### Scenario F: Laboratory and Pharmacy operations

Laboratory has a catalogue/patient workspace and protected backend lab APIs, but lacks dedicated order/result/review screens; its journey stops before a complete staff-operated workflow. Pharmacy has a patient directory shell, but its role ceiling excludes the capability required by prescription routes, so its journey stops at authorization denial. Doctor-side prescription/lab UI and backend states do not remove these role-specific gaps.

Status: both are partial; no complete Pharmacy dispensing journey or complete Lab staff workflow was verified. See [JRN-105](03-user-journeys/05-laboratory-journey.md), [JRN-106](03-user-journeys/06-pharmacy-journey.md), [GAP-004/GAP-006](08-implementation-gaps.md) and [DEC-008](09-product-owner-decisions.md).

## 9. Data Flow and Authorization

### Typical request

```mermaid
sequenceDiagram
  actor User
  participant Client as Web or patient app
  participant API as NestJS API
  participant Auth as Authentication
  participant Guard as Authorization and scope
  participant Service as Domain service
  participant Prisma
  participant DB as PostgreSQL
  User->>Client: Perform action
  Client->>API: HTTP request /api/v1
  API->>Auth: Validate session/token when route requires auth
  Auth-->>Guard: User and role context
  Guard->>Guard: Check route role/capability and scope
  alt Unauthorized or out of scope
    Guard-->>Client: 401 or 403/404
  else Authorized
    Guard->>Service: Allow request
    Service->>Prisma: Read or write domain data
    Prisma->>DB: SQL transaction/query
    DB-->>Prisma: Rows or constraint result
    Prisma-->>Service: Domain result
    Service-->>API: Result or domain error
    API-->>Client: Response envelope, stream or error
    Client-->>User: Update screen or show recovery state
  end
```

The flow varies by route: public registration does not start with an authenticated principal, patient routes often use authenticated self-scope rather than a staff capability, and only selected operations involve database triggers/RLS or an outbox/job. Prisma's database declaration is PostgreSQL (`backend/prisma/schema/00-conventions.prisma:33-35`); the backend sets the API prefix in `backend/src/main.ts:24-35`.

### Authorization terms in practice

- **Authentication** answers “Who is making this request?” Medora validates the session/token and account state; MFA is required for the admin invitation/login flow.
- **Authorization** answers “May this identity perform this operation on this resource now?” The backend guard checks route requirements and effective permissions; the UI guard is not a security boundary (`backend/src/shared/authz/authorization.guard.ts:125-169`).
- **Role** is the account's role code. It groups a user into an authentication/workspace category but does not alone imply all actions.
- **Permission/capability** is an operation such as `labs.review`. A grant is limited by the role ceiling and route-specific policy.
- **Hospital scope** is trusted organization context resolved from an active affiliation/employment/admin assignment. For example, a Hospital Admin may call only hospital-tier routes for its assigned hospital.
- **Patient relationship** is separate from hospital membership. Patient self-service derives the patient from the authenticated account/link; Doctor clinical access also checks patient/care scope.
- **Database protection** is the last line for selected invariants, such as constraints/triggers and tenant-aware operations. It supplements, rather than replaces, API authorization.

Example: a Patient has no staff permission bundle but can book through authenticated patient routes. The controller admits an authenticated caller; the service then requires role `patient`, resolves the linked patient from the session and constrains database rows to that patient (`backend/src/modules/appointments/controllers/patient-booking.controller.ts:47-69`; `patient-booking.service.ts:64-70,146-170`). A Reception user instead needs the relevant capability and hospital standing for appointment operations.

## 10. Implementation Status

The overall status below is intentionally stricter than “there is a screen” or “there is an endpoint.” Client behavior can also depend on whether a mock or live adapter is selected. Status meanings follow [README](README.md).

| Feature | Patient app | Web frontend | Backend | Overall status | Main limitation |
|---|---|---|---|---|---|
| Authentication and sessions | Patient auth, refresh and eligibility | Staff auth and role guards; mock/live auth seam | Registration, verification, MFA, session and authorization services | IMPLEMENTED for core flows | Unsupported roles have no workspace; adapter selection matters. |
| Appointments | Discovery, booking, cancellation/reschedule HTTP paths plus fixtures | Doctor/admin/reception pages with mixed live/mock coverage | Booking and state rules, role/scope checks, conflict handling and events | PARTIALLY_IMPLEMENTED overall | Patient booking path is implemented; end-to-end staff/client live coverage varies. |
| Medical records | Limited record/status screens; not full clinical records | Doctor record pages, some write paths partial | Record lifecycle, versions, access checks | PARTIALLY_IMPLEMENTED | Live record authoring and patient visibility are incomplete/unresolved. |
| Prescriptions | No general patient prescription access | Doctor prescription screens; no Pharmacy dispensing workspace | Prescription lifecycle and safety checks | PARTIALLY_IMPLEMENTED | Pharmacy role is not authorized; draft cancellation is inconsistent. |
| Laboratory | Status-only patient test information | Doctor lab pages and lab catalogue; no lab-owned order/review screens | Order/result/review services and state machine | PARTIALLY_IMPLEMENTED | Doctor ordering/critical review and Laboratory user journey incomplete. |
| Pharmacy | No dedicated workflow | Pharmacy directory shell; Doctor pharmacy screens | Prescription/medication APIs for roles that pass authorization | BACKEND_ONLY for Pharmacy workflow; otherwise PARTIALLY_IMPLEMENTED | Pharmacy ceiling excludes `prescriptions.create`; no dispensing journey. |
| AI assistant | Patient screens and request path | Doctor AI screens | Prompt/context services, red-flag handling, resilient gateway | PARTIALLY_IMPLEMENTED / provider-dependent | No provider adapter is currently configured; ordinary generation returns 503. |
| Emergency | Bundled guidance and optional configured call action | No equivalent verified dispatch workflow | No verified patient emergency dispatch/escalation service | PARTIALLY_IMPLEMENTED UI; dispatch NOT_FOUND | Guidance or phone dialing is not a Medora human-response workflow. |
| Messaging | Thread screens; partial unread/push behavior | Staff messaging screens, mixed integration | Membership-scoped conversations/messages | PARTIALLY_IMPLEMENTED | Patient unread/push and cross-role UX are incomplete. |
| Notifications | In-app list/preferences, partial delivery | Notification screens for staff | Notification records, rules, email delivery seam | PARTIALLY_IMPLEMENTED overall | Email depends on SMTP; SMS/push have no provider and may be skipped. |
| Administration | No admin mobile app | Shared `/admin` tree for two scopes | Scope-checked hospitals, staffing, roles, audit and settings routes | PARTIALLY_IMPLEMENTED overall | Shared links can lead to 403; UI and backend route tiers differ. |
| User/custom-role management | No staff role workspace | Platform role controls and partial custom-role dialog | Role assignment, matrix and hospital custom-role creation | PARTIALLY_IMPLEMENTED | Custom invitation, role-wide permission editor and client shell are missing. |
| Files and attachments | Feature-dependent upload/view integration | Feature-dependent integration | S3-compatible adapter and file metadata; malware scanner configurable | PARTIALLY_IMPLEMENTED overall | Object-store config is required; unconfigured scanner keeps downloads unavailable. |

“IMPLEMENTED” in a particular layer does not prove the entire feature is implemented end to end. For example, a backend state machine can be implemented while its role-specific screen is absent. The [screen inventory](05-screen-inventory.md), [traceability matrix](06-api-and-database-traceability.md) and [implementation gaps](08-implementation-gaps.md) are the detailed references.

## 11. Current Gaps and Pending Decisions

### Confirmed gaps and user impact

- **AI provider (CRITICAL):** normal generation is unavailable until a provider is approved/configured. Users may see a working chat screen but receive 503 for ordinary messages (`GAP-001`, `DEC-001`).
- **Emergency dispatch and clinical safety (CRITICAL):** local guidance/red-flag text does not notify a responder. Clinical/product review of red-flag policy and escalation is still required (`GAP-002`, `GAP-015`, `DEC-002`, `DEC-013`).
- **Pharmacy and laboratory (HIGH):** Pharmacy has no authorized dispensing path; Laboratory lacks an end-to-end order/result/review workspace (`GAP-004`, `GAP-006`, `DEC-008`).
- **Patient clinical-record visibility (HIGH):** some clinical information is withheld or unresolved; do not promise patient access to records, prescriptions or lab results beyond the documented status surfaces (`GAP-009`, `DEC-003`, `DEC-008`).
- **Custom roles (HIGH):** backend rows/grants exist without invite flow, role-wide editor or client workspaces; users may authenticate at API level but cannot use the standard apps (`GAP-010`, `DEC-009`).
- **Admin boundaries (HIGH):** Platform and Hospital Admin share screens but differ at backend route tiers. Department associations exist without a general department authorization scope (`GAP-011`, `GAP-021`, `GAP-022`; `DEC-010`, `DEC-015`, `DEC-016`, `DEC-017`).
- **Notification delivery (HIGH):** in-app records and email code exist, but email needs SMTP configuration and SMS/push lack providers (`GAP-007`, `GAP-017`, `DEC-012`).
- **Privacy lifecycle (HIGH / NEEDS_VERIFICATION):** export and account-closure screens/endpoints are not proven to form a complete user-facing lifecycle. Retention and deletion policy must not be inferred (`GAP-014`, `DEC-014`).

### Decisions versus investigation

Product-owner decisions include AI provider/data boundaries, red-flag escalation, patient record visibility, prescription draft cancellation, appointment/reschedule policy, lab-result disclosure, custom-role usability, Hospital Admin authority, department access, notification channels and privacy retention. These are listed in [09-product-owner-decisions.md]; this guide does not choose answers.

Technical follow-up is still needed to verify deployment-specific adapter selection and provider configuration, storage/malware-scanner setup, full data-export/closure behavior, and the effective live UI/API coverage for mixed mock/live features. These are not claims about a particular production deployment.

## 12. Team Onboarding and Repository Guide

### Repository navigation

- **Web screens and routes:** `frontend/src/app/router/` and `frontend/src/features/`; route composition is in `frontend/src/app/router/index.tsx`.
- **Patient screens and navigation:** `patient-app/src/navigation/` and `patient-app/src/features/`; network boundary is `patient-app/src/api/client.ts`.
- **Backend modules/controllers:** `backend/src/modules/`; application setup is in `backend/src/main.ts` and `backend/src/app.module.ts`.
- **Authorization:** `backend/src/shared/authz/` for guards, scopes, tenancy and permission resolution; role seed/defaults are in `backend/prisma/seed/permissions.ts`.
- **Database:** `backend/prisma/schema/`, `backend/prisma/migrations/` and `backend/prisma/seed/`. Do not look for a separate SQL/DBML source tree.
- **Workflows and requirements:** `docs/workflows/` for evidence-based journeys; `docs/DECISIONS.md` and ADRs for recorded decisions.

### How to trace a feature: patient appointment booking

1. **User interface:** `patient-app/src/features/appointments/booking/BookingFlow.tsx` asks the server for published slots and collects the patient's selection.
2. **API client/service:** `patient-app/src/features/appointments/http-appointment-service.ts` sends booking actions through the app API service; feature selection can also use fixtures.
3. **Controller:** `backend/src/modules/appointments/controllers/patient-booking.controller.ts:47-69` requires an authenticated patient route and idempotency key.
4. **Service:** `backend/src/modules/appointments/services/patient-booking.service.ts:64-70,146-218` checks patient role/link and runs booking rules.
5. **Repository/database:** `backend/src/modules/appointments/repositories/patient-booking.repository.ts:519-565` writes under tenant context and a transaction; `backend/prisma/schema/07-scheduling.prisma:67-130` defines the `Appointment` model.
6. **Authorization:** patient booking uses authenticated self-scope plus a `patient` role/linked-patient check, not a staff capability. Hospital/slot/resource checks still apply.
7. **Tests:** `backend/src/modules/appointments/services/patient-appointment.policy.spec.ts` exercises cancellation/reschedule policy; `patient-app/src/features/appointments/http-appointment-service.test.ts` exercises the HTTP adapter. Read the adjacent service/repository tests when changing deeper booking behavior.

The detailed summary and related endpoints are in [API traceability](06-api-and-database-traceability.md); the business states and edge cases are in [business rules](02-business-rules-and-state-machines.md) and [error handling](07-error-handling-and-edge-cases.md).

### Communicating implementation status

- **Completed UI:** a screen renders and accepts input. This proves neither API connectivity nor authorization.
- **Working API:** a controller/service path can process a request under its authorization rules. This does not prove a user can reach it from their role's application.
- **Complete end-to-end feature:** the correct client adapter calls the intended API; backend authorization/business rules and persistence work; the response and failure cases are handled in the UI.
- **Mocked feature:** selected code returns fixture/local data. It is useful for layout and interaction work, but not evidence of live backend behavior. Medora's frontend explicitly has mock and HTTP auth adapters (`frontend/src/features/auth/service.ts`).
- **Planned or unavailable feature:** a decision, button, model or endpoint note alone is not implementation. Current examples include unconfigured AI generation, no Emergency dispatch, no Pharmacy dispensing workflow and missing Laboratory-owned order screens.

Use the status labels in [README](README.md) consistently. When evidence is incomplete, say `NEEDS_VERIFICATION` rather than promoting the feature to implemented.

## 13. Recommended Reading Order

Start with this guide, then read the existing files in this order:

1. [Workflow index](README.md)
2. [System overview](00-system-overview.md)
3. [Roles and permissions](01-roles-and-permissions.md)
4. [Administrative hierarchy](01-administrative-hierarchy.md)
5. [Guest journey](03-user-journeys/00-guest-journey.md)
6. [Patient journey](03-user-journeys/01-patient-journey.md)
7. [Doctor journey](03-user-journeys/02-doctor-journey.md)
8. [Administrator journey](03-user-journeys/03-admin-journey.md)
9. [Reception journey](03-user-journeys/04-reception-journey.md)
10. [Laboratory journey](03-user-journeys/05-laboratory-journey.md)
11. [Pharmacy journey](03-user-journeys/06-pharmacy-journey.md)
12. [Nurse role: no dedicated workflow](03-user-journeys/07-nurse-journey.md)
13. [Shared workflows](04-shared-workflows.md)
14. [Business rules and state machines](02-business-rules-and-state-machines.md)
15. [Screen inventory](05-screen-inventory.md)
16. [API and database traceability](06-api-and-database-traceability.md)
17. [Error handling and edge cases](07-error-handling-and-edge-cases.md)
18. [Implementation gaps](08-implementation-gaps.md)
19. [Product-owner decisions](09-product-owner-decisions.md)

## 14. Glossary

- **API:** the request/response interface applications use to ask the backend to perform work.
- **Capability/permission:** a specific action grant, such as viewing patients or reviewing lab orders.
- **Clinical standing:** active clinical/hospital relationship required for relevant clinical operations.
- **Fixture/mock:** local test/demo data or behavior substituted for a live service.
- **Hospital scope:** the trusted hospital context used to limit an operation to one organization.
- **MFA:** multi-factor authentication; Medora's admin invitation/login flow uses OTP setup/verification.
- **Outbox:** durable event record written with a business transaction and processed separately for side effects.
- **PHI:** protected health information; in this guide, clinical data access remains subject to explicit authorization and product policy.
- **Prisma:** the generated database client and schema tooling used by the backend with PostgreSQL.
- **SSE:** Server-Sent Events, a response stream used for AI message deltas when generation is configured.
- **Tenant:** the organization context applied to hospital-scoped operations; in Medora this is not automatically a department.

## 15. References to Existing Documentation

These are the existing workflow documents this guide connects; use them for detailed evidence and state/route tables:

- [Workflow README](README.md)
- [System overview](00-system-overview.md)
- [Roles and permissions](01-roles-and-permissions.md)
- [Administrative hierarchy and authority](01-administrative-hierarchy.md)
- [Business rules and state machines](02-business-rules-and-state-machines.md)
- User journeys: [Guest](03-user-journeys/00-guest-journey.md), [Patient](03-user-journeys/01-patient-journey.md), [Doctor](03-user-journeys/02-doctor-journey.md), [Administrator](03-user-journeys/03-admin-journey.md), [Reception](03-user-journeys/04-reception-journey.md), [Laboratory](03-user-journeys/05-laboratory-journey.md), [Pharmacy](03-user-journeys/06-pharmacy-journey.md), [Nurse](03-user-journeys/07-nurse-journey.md)
- [Shared workflows](04-shared-workflows.md)
- [Screen inventory](05-screen-inventory.md)
- [API and database traceability](06-api-and-database-traceability.md)
- [Error handling and edge cases](07-error-handling-and-edge-cases.md)
- [Implementation gaps](08-implementation-gaps.md)
- [Product-owner decisions](09-product-owner-decisions.md)
