# JRN-101: Patient Journey

## 1. Purpose and scope

This journey documents what a `patient` account can do through the React Native patient app and the associated backend self-service APIs. It distinguishes available screens from workflows that depend on a patient-record link, incomplete client/API integration, or an unresolved product decision.

**Status:** Patient authentication, discovery and the appointment booking/cancel/reschedule-request paths are implemented. The broader app is mixed live/fixture; records are limited, messaging is partial, normal AI generation is unavailable with the current gateway, and Emergency is guidance rather than dispatch.

## 2. Role identity and access boundaries

- `patient` is one of seven seeded authentication roles and is the only supported authenticated role in `patient-app/`.
- The Patient has **no staff permission grants**. Patient APIs use authenticated self/ownership scope; record-backed actions resolve the record linked to the signed-in user rather than accepting an arbitrary patient ID.
- Registering a Patient account does not create or link a clinical `Patient` record.
- Patient app access does not imply access to all clinical records. Health records are partial, test information is status-only, and prescription/visit-document visibility remains unresolved.
- Guest remains a separate unauthenticated category. Emergency is reachable before and after authentication.

Evidence: `backend/src/shared/authz/authz-policy.ts:131`; `backend/src/shared/authz/patient-self-scope.service.ts:1-30`; `patient-app/src/navigation/RootNavigator.tsx:48-94`; `patient-app/src/features/auth/eligibility.ts:61-67`; [role policy](../01-roles-and-permissions.md).

## 3. Preconditions and entry conditions

1. A patient account is registered as `patient`, email-verified, and eligible for login.
2. A supported login/session is established. The mobile app can show a session-unconfirmed screen when the stored session cannot be confirmed.
3. A Patient record link is needed for appointment booking and personal AI context. Linking is a separate, staff-mediated workflow.
4. Feature adapters may select HTTP services or fixtures; verify the active build adapter before interpreting a successful screen as live behavior.

## 4. Stage 1 — Registration, verification, and authentication

```mermaid
flowchart TD
  Start[Open patient app] --> Entry{Account exists?}
  Entry -->|No| Register[Submit Patient registration]
  Register --> Created{Input accepted?}
  Created -->|No| Retry[Correct fields or recover]
  Created -->|Yes| Verify[Verify email]
  Verify --> Verified{Verification valid?}
  Verified -->|No| Retry
  Verified -->|Yes| Login[Sign in]
  Entry -->|Yes| Login
  Login --> Auth{Credentials and account status valid?}
  Auth -->|No| Retry
  Auth -->|Yes, OTP required| Otp[Verify OTP or recovery code]
  Auth -->|Yes, no OTP| Session[Create or restore session]
  Otp --> OtpValid{Challenge valid?}
  OtpValid -->|No| Retry
  OtpValid -->|Yes| Session
  Session --> End[Continue to app initialization]
  Retry --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Patient applicant | No existing account | Submit registration with Patient role | Validates and creates account plus verification state | Guest | Unverified Patient identity | Public registration | `Register` | `POST /auth/register`; `RegistrationService` | Invalid/duplicate input or password policy | IMPLEMENTED |
| 2 | Newly registered Patient | Verification message/token available | Verify email | Marks the account verified; login/session can proceed if account is otherwise eligible | Unverified | Verified account | Verification token | `VerifyEmail` | Invalid/expired token, rate/resend limit | IMPLEMENTED |
| 3 | Patient | Verified active account | Sign in; complete OTP if requested | Creates session or returns a step-up challenge; client stores credentials securely | Unauthenticated | Authenticated or challenge pending | Auth endpoint and valid credentials | `Login`, `Otp` | Invalid credentials, lock/suspension, OTP failure, network error | IMPLEMENTED |

Evidence: `patient-app/src/features/auth/screens/RegisterScreen.tsx`; `patient-app/src/features/auth/**`; `backend/src/modules/auth/controllers/auth.controller.ts:96-182,231-334`; `backend/src/modules/auth/services/registration.service.ts`.

## 5. Stage 2 — Session restoration, eligibility, and app initialization

```mermaid
flowchart TD
  Start[Launch app] --> Restore{Stored session state}
  Restore -->|No session| Auth[Show AuthStack]
  Restore -->|Refresh/confirming| Boot[Show boot state]
  Boot --> Result{Server confirms session?}
  Result -->|No network or invalid confirmation| Unconfirmed[Show SessionCheck]
  Result -->|Yes, Patient role| Tabs[Mount patient tabs]
  Result -->|Yes, other role| Denied[End session and show AccessDenied]
  Auth --> Login[Register or sign in]
  Login --> Restore
  Unconfirmed --> Retry[Retry confirmation]
  Retry --> Restore
  Tabs --> End[Patient app initialized]
  Denied --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Patient | App starts | Allow session restore | Checks secure stored credentials and server confirmation; prevents tabs mounting before confirmed Patient eligibility | Booting | Auth stack, unconfirmed state, AccessDenied, or tabs | Only `patient` role can enter patient tabs | Root navigator; `SessionCheck`; `AccessDenied` | Mobile `SessionProvider`; `/auth/refresh` and `/auth/session` | Offline/unconfirmed session; refresh invalid; authenticated non-Patient rejected | IMPLEMENTED |
| 2 | Patient | Patient session confirmed | Navigate within app | Shows five persistent tabs and related nested stacks | Authenticated | Home/Discover/Appointments/Messages/Profile navigation | Patient self scope | Patient tab shell | `patient-app/src/navigation/AppTabs.tsx` and feature services | Some screens show fixture/unavailable data if no live adapter/backend | IMPLEMENTED navigation; feature data varies |

Evidence: `patient-app/src/navigation/RootNavigator.tsx:48-120`; `patient-app/src/navigation/SessionCheckStack.tsx`; `patient-app/src/navigation/AccessDeniedStack.tsx`; `patient-app/src/navigation/AppTabs.tsx:287-340`.

## 6. Stage 3 — Patient-record linking

```mermaid
flowchart TD
  Start[Patient has no linked record] --> Code[Request one-time link code]
  Code --> Issued{Code issued?}
  Issued -->|No| Stop[Show link error]
  Issued -->|Yes| Desk[Present code to hospital staff]
  Desk --> StaffCheck{Staff has hospital scope and patient permission?}
  StaffCheck -->|No| Stop
  StaffCheck -->|Yes| Match{Code valid, unused, and target unlinked?}
  Match -->|No| Stop
  Match -->|Yes| Link[Create account-to-record link]
  Link --> End[Patient sees linked status]
  Stop --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Patient | Authenticated Patient; not already linked | Check link status and request code | Returns own link state; issues a short-lived code and invalidates prior code | Account unlinked | Code issued; still unlinked | Authenticated self scope | Profile → `LinkRecord` | `GET /me/patient-link`; `POST /me/patient-link/code`; `PatientAccountLinkService` | Already linked; invalid account state; code request throttled | IMPLEMENTED |
| 2 | Patient and hospital staff | Patient presents current code; staff has valid hospital standing and account-link capability | Staff enters code against the in-scope patient record | Validates code, hospital/record/account association; links transactionally and audits result | Record and account not linked | Linked or refusal | `patients.manageAccounts`, `@HospitalScope()`, same-hospital resource check | Patient link screen plus staff flow | `POST /patients/:patientId/account-link`; `PatientAccountLinkService` / repository | Expired/used/invalid code, record/account already linked, wrong hospital | IMPLEMENTED |

Linking changes eligibility for record-backed tasks; it does not expose every clinical record to the app. Unlinking is a staff operation and ends the account's sessions. Evidence: `backend/src/modules/patients/controllers/patient-self-link.controller.ts:23-38`; `patient-account-link.controller.ts:16-46`; `patient-account-link.service.ts:131-172,176-254,281-328`; `PatientLinkProbe` in `patient-app/`.

## 7. Stage 4 — Discovery and appointment booking

```mermaid
flowchart TD
  Start[Open Discover] --> Search[Browse hospitals or doctors]
  Search --> Profile[Open hospital, department, or Doctor]
  Profile --> Slots[Request published slots]
  Slots --> Available{Slot still bookable?}
  Available -->|No| Retry[Refresh or choose another slot]
  Available -->|Yes| Link{Patient record linked?}
  Link -->|No| LinkPrompt[Link record before booking]
  Link -->|Yes| Submit[Submit booking with idempotency key]
  Submit --> Rules{Hospital and booking rules pass?}
  Rules -->|No| Error[Show validation/conflict]
  Rules -->|Yes| Pending[Persist pending appointment and outbox event]
  Pending --> End[Show appointment detail]
  Retry --> End
  LinkPrompt --> End
  Error --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Patient | Authenticated Patient | Browse hospitals, Doctors, departments and profiles | Returns published discovery data and relevant Doctor/clinic details | No booking | Discovery results | Authenticated patient discovery | Discover, Hospitals, Doctor Profile, Department | `GET /patient/hospitals`, `/patient/doctors`, `/patient/discovery/search` | Empty results, unavailable/network error | IMPLEMENTED; client adapter may vary |
| 2 | Patient | Doctor profile has offered slots | Choose a slot and visit type | Returns current published slots and visit types | No appointment | Booking selection | Authenticated patient; no staff permission | Booking flow | `GET /patient/doctors/:doctorId/slots`, `/patient/visit-types` | Slot withdrawn, stale, started or unavailable | IMPLEMENTED |
| 3 | Patient | Linked Patient record; valid slot/visit type | Confirm booking with `Idempotency-Key` | Resolves patient from session, checks slot, hospital coverage, future appointment cap and conflicts; creates `pending` appointment and outbox event | No appointment | `pending` appointment | Authenticated Patient self scope; record link required | Booking modal/appointment flow | `POST /me/appointments`; `PatientBookingService`; transactional repository; `Appointment` and `AppointmentEvent` | Not linked, invalid visit type, insurance not covered, max 5 open future, race/slot conflict; returns validation/409 | IMPLEMENTED |

Patient booking is not automatic confirmation. See the [Doctor journey](02-doctor-journey.md) for the next appointment stage and [shared appointment workflow](../04-shared-workflows.md#wf-04-appointment-lifecycle).

## 8. Stage 5 — Appointment details, cancellation, and rescheduling

```mermaid
flowchart TD
  Start[Open appointment list or detail] --> Action{Choose available action}
  Action -->|Cancel| CancelCheck{Cancellable and before start?}
  CancelCheck -->|No| Refuse[Return conflict]
  CancelCheck -->|Yes| Cancel[Cancel and record event]
  Action -->|Request reschedule| MoveCheck{Eligible status, open hospital book, no pending request?}
  MoveCheck -->|No| Refuse
  MoveCheck -->|Yes| Request[Create pending request]
  Request --> Decision{Doctor or permitted staff decides within 48h?}
  Decision -->|Approve| Move[Update appointment to agreed time]
  Decision -->|Reject| Keep[Keep original appointment]
  Decision -->|Withdraw/expire| Keep
  Cancel --> End[Refresh appointment view]
  Move --> End
  Keep --> End
  Refuse --> End
```

| Step | Actor | Preconditions | User Action | System Response | State Before | State After | Permission | UI Screen | API/Backend | Failure Case | Implementation Status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Patient | Own appointment is visible | Open list/detail | Returns only own appointment data and server-computed available actions | Existing appointment status | Detail loaded | Authenticated patient ownership | Appointments / Appointment Detail | `GET /me/appointments`, `GET /me/appointments/:appointmentId`; `PatientAppointmentController` | Not found/ownership concealment, expired session | IMPLEMENTED |
| 2 | Patient | Status is pending/scheduled/confirmed/rescheduled/awaiting-patient and start time is future | Cancel with an allowed reason | Changes status to cancelled, writes action event, publishes patient-cancellation outbox event | Cancellable status | `cancelled` | Own appointment self scope | Appointment Detail | `POST /me/appointments/:appointmentId/cancel`; policy/service/repository | Terminal or started appointment, invalid reason, concurrent transition | IMPLEMENTED |
| 3 | Patient | Status is scheduled/confirmed/rescheduled, future start, active same-hospital/Doctor book, no pending request | Submit a reschedule request | Creates separate pending request with 48-hour lifecycle; appointment time remains unchanged until approval | Appointment unchanged; no pending request | Request `pending`; appointment unchanged | Own appointment; requested move stays with same Doctor and hospital/employment | Reschedule Request | `POST /me/appointments/:appointmentId/reschedule-requests`; request list/withdraw endpoints | Wrong state, started visit, ended employment/book, duplicate request, stale slot | IMPLEMENTED |
| 4 | Patient / Doctor / Reception | Request pending | Patient withdraws or authorized staff approves/rejects | Withdrawal/rejection leaves original booking; approval applies the accepted move; after 48 hours request becomes `superseded` | Request `pending` | `withdrawn`, `approved`, `rejected`, or `superseded` | Patient owns request; staff endpoint requires `appointments.manageOwn` and hospital scope | Patient detail or staff reschedule queue | `POST /me/reschedule-requests/:id/withdraw`; `/appointments/reschedule-requests/:id/{approve,reject}` | Expired request, invalid state, wrong hospital, slot conflict | IMPLEMENTED backend; staff screen integration varies |

Rules: patient cancellation is only before `startsAt`; reschedule requests do not move the appointment immediately. No additional cancellation window is implemented. Evidence: `backend/src/modules/appointments/services/patient-appointment.policy.ts:16-28,32-81,100-157`; `patient-booking.service.ts:269-342,353-460`; `reschedule-request.service.ts`; `appointment-status.machine.ts`.

## 9. Stage 6 — Records, tests, insurance, profile, and account settings

```mermaid
flowchart TD
  Start[Open Profile or health surface] --> Section{Select section}
  Section -->|Profile/security| Self[Read or update own account preferences]
  Section -->|Link/insurance| Linked{Patient record linked?}
  Linked -->|No| Limited[Show link-required or empty state]
  Linked -->|Yes| Coverage[Read own permitted coverage details]
  Section -->|Records/tests| Limited
  Self --> Persist{Supported API available?}
  Coverage --> End[Render permitted information]
  Limited --> End
  Persist -->|Yes| End
  Persist -->|No or fixture| End
```

| Surface | Verified Patient behavior | Data / boundary | Status and failure |
|---|---|---|---|
| Profile and account | Patient profile and account settings routes are present; self-profile/account endpoints exist. Security screens include sessions/devices/password/2FA features where enabled. | Own account only (`/me/profile`, `/me/account`, auth security routes). | **PARTIALLY_IMPLEMENTED** across adapters. Invalid session, unsupported field, or backend unavailable returns an error/limited state. |
| Link record | Patient sees own link state and may request a code. | `PatientAccountLink` association; code issuance is audited and time-limited. | **IMPLEMENTED** backend and app path; the link requires a staff-mediated same-hospital step. |
| Insurance | Patient self-service can retrieve own insurance summary when linked; sensitive policy digits are masked. | `PatientInsurance` / patient ownership. | **IMPLEMENTED** backend; no unrelated patient record can be selected. |
| Health Records | App route exists, but broad clinical record, visit summary, prescription and document visibility is not established. | Backend clinical `MedicalRecord` is not automatically patient-visible. | **PARTIALLY_IMPLEMENTED / NEEDS_DECISION**; do not promise full chart access. |
| Tests | Patient endpoint returns lab order status, not result content. | Patient-owned linked record; `LabOrder` status. | **PARTIALLY_IMPLEMENTED** status-only. Patient disclosure of result content awaits product decision. |
| Data export/account closure | UI and backend routes have not been verified as a complete user-facing lifecycle. | Retention and deletion consequences unresolved. | **NEEDS_VERIFICATION**; see DEC-014. |

Evidence: `patient-app/src/navigation/AppTabs.tsx`; `backend/src/modules/users/controllers/self-profile.controller.ts`; `backend/src/modules/auth/controllers/account-security.controller.ts`; `backend/src/modules/patients/controllers/patient-self-link.controller.ts:23-44`; `backend/src/modules/labs/controllers/patient-lab-status.controller.ts:23-28`; `backend/prisma/schema/05-patients.prisma:49,242`; [DEC-003](../09-product-owner-decisions.md#dec-003-patient-clinical-record-visibility), [DEC-008](../09-product-owner-decisions.md#dec-008-lab-result-patient-disclosure), [DEC-014](../09-product-owner-decisions.md#dec-014-patient-account-data-exportdeletion).

## 10. Stage 7 — AI, emergency, messaging, and notifications

### AI assistant

```mermaid
flowchart TD
  Start[Patient sends AI message] --> Own{Conversation belongs to Patient?}
  Own -->|No| Denied[Return not found or forbidden]
  Own -->|Yes| RedFlag{Local red-flag match?}
  RedFlag -->|Yes| Fixed[Persist deterministic guidance]
  RedFlag -->|No| Provider{AI provider configured?}
  Provider -->|No| Unavailable[Return 503 without normal turn]
  Provider -->|Yes| Personal{Personal context requested?}
  Personal -->|Yes| Link{Patient record linked?}
  Link -->|No| Denied
  Link -->|Yes| Stream[Generate and stream response]
  Personal -->|No| Stream
  Fixed --> End[Display response; no human alert]
  Unavailable --> End
  Stream --> End
  Denied --> End
```

Patient app AI screens and conversation APIs exist. Red-flag messages receive persisted local text without a model call; normal generation currently fails with 503 because `UnconfiguredAiGateway` is bound. Personal context requires a linked record. This is not a diagnosis or verified human escalation.

Evidence: `patient-app/src/features/ai/**`; `backend/src/modules/ai/controllers/patient-ai.controller.ts:47-100`; `backend/src/modules/ai/services/patient-ai.service.ts:166-222,428-437`; `backend/src/modules/ai/services/patient-ai-red-flags.ts`; `backend/src/shared/ai/ai.module.ts`.

### Emergency access

Emergency can be opened from signed-out, session-unconfirmed, AccessDenied, and authenticated stacks. It displays bundled guidance and can open a configured phone call action. The service has no HTTP emergency-contact backend; no Medora dispatch, triage, responder alert, or confirmation is implemented. **Status: PARTIALLY_IMPLEMENTED UI; dispatch NOT_FOUND.**

Evidence: `patient-app/src/navigation/RootNavigator.tsx:48-62,78-120`; `patient-app/src/features/emergency/service.ts:14-38`; `patient-app/src/features/emergency/content/guidance.ts`.

### Messaging and notifications

| Feature | Patient-facing state | Backend/API boundary | Status / failure |
|---|---|---|---|
| Messages | Messages and thread screens exist. | Shared `ConversationController` is guarded by `messages.send`; Patient has no staff capability grants. No distinct patient-owned messaging controller was found. | **FRONTEND_ONLY for the Patient role / PARTIALLY_IMPLEMENTED overall**: the shared live API denies a Patient principal at the capability guard. Membership checks do not grant the missing capability. |
| Notifications | Notification list/preferences and profile badge surfaces exist. | Authenticated notification feed/read APIs and preference API. | **PARTIALLY_IMPLEMENTED**; push/SMS provider delivery is absent; in-app/email behavior depends on service/config. |

Evidence: `patient-app/src/navigation/AppTabs.tsx:287-340`; `backend/src/modules/messaging/controllers/conversation.controller.ts:58-143`; `backend/src/shared/authz/authz-policy.ts:131`; `backend/src/modules/notifications/controllers/notification.controller.ts:62-147`; `backend/src/modules/notifications/controllers/notification-preference.controller.ts`.

## 11. Stage 8 — Logout, expiry, and changed access

```mermaid
flowchart TD
  Start[Patient uses authenticated app] --> EndAction{End or continue session?}
  EndAction -->|Logout| Revoke[Revoke current session]
  EndAction -->|Request fails| Refresh{Refresh/session valid?}
  Refresh -->|Yes| Continue[Retry or continue]
  Refresh -->|No| Auth[Return to AuthStack]
  Revoke --> Clear[Clear local credentials and private state]
  Clear --> End[Unauthenticated]
  Continue --> End
  Auth --> End
```

**Status: IMPLEMENTED shared session behavior.** Logout/session revocation and refresh are backend-supported. A network failure can leave the app in unconfirmed state rather than treating a stored token as verified. A changed role, link, or account state may invalidate the next session/request; the Patient app still admits only `patient`.

Evidence: `backend/src/modules/auth/controllers/auth.controller.ts:231-334`; `backend/src/modules/auth/services/session.service.ts`; `patient-app/src/navigation/SessionProvider.tsx`; `patient-app/src/navigation/SessionCheckStack.tsx`.

## 12. Cross-role scenario and resulting states

**Patient books; Doctor responds:** Patient selects a currently published slot, then submits an idempotent self-scoped booking. Backend creates `Appointment.status = pending`, stores the event/outbox entry, and the Doctor's hospital/care-scoped workspace can view actionable appointments. The Doctor or permitted staff action may confirm, reject/cancel, or propose slots according to the state machine. If the Patient lacks a record link, the booking is rejected before appointment creation; if the slot races, is withdrawn, or policy fails, the transaction does not produce a successful booking. The staff web adapter is mixed live/mock, so the complete user-facing cross-role path is **PARTIALLY_IMPLEMENTED overall** even though the Patient booking API path is implemented.

Evidence: `backend/src/modules/appointments/controllers/patient-booking.controller.ts:47-69`; `patient-booking.service.ts:146-238`; `appointment-status.machine.ts`; `backend/prisma/schema/07-scheduling.prisma:67-130`; `patient-app/src/features/appointments/booking/BookingFlow.tsx`; [Doctor journey](02-doctor-journey.md).

## 13. Implementation status summary

| Workflow | Status | Where it stops |
|---|---|---|
| Registration, verification, login, refresh | IMPLEMENTED | Deployment adapter/config still matters. |
| Patient app initialization and eligibility | IMPLEMENTED | Non-Patient identities have no patient workspace; offline confirmation is separate. |
| Patient record linking | IMPLEMENTED | Staff-mediated hospital step required. |
| Hospital/Doctor discovery and booking | IMPLEMENTED for Patient HTTP/backend path | Must be linked; staff-side experience varies by adapter. |
| Appointment cancellation | IMPLEMENTED | Only allowed status and before start. |
| Reschedule request | IMPLEMENTED backend and Patient path | Request is separate from appointment; staff approval UI may vary. |
| Patient clinical record visibility | PARTIALLY_IMPLEMENTED / NEEDS_DECISION | Not a full chart, prescription or document surface. |
| Lab/test information | PARTIALLY_IMPLEMENTED | Status-only, result release unresolved. |
| AI | PARTIALLY_IMPLEMENTED / provider-dependent | No configured provider; deterministic red-flag response is local. |
| Emergency | PARTIALLY_IMPLEMENTED | No dispatch, monitoring, or confirmed escalation. |
| Messaging | FRONTEND_ONLY for Patient role; PARTIALLY_IMPLEMENTED overall | Patient UI exists, but shared `ConversationController` requires `messages.send`, which is not granted to Patient; no patient-specific live messaging API was found. |
| Notifications | PARTIALLY_IMPLEMENTED | External push/SMS delivery unavailable. |
| Data export/account deletion | NEEDS_VERIFICATION | Full lifecycle and retention policy not verified. |

## 14. Source evidence and related documentation

- Mobile navigation and eligibility: `patient-app/src/navigation/RootNavigator.tsx:48-120`, `AppTabs.tsx`, `SessionProvider.tsx`, `features/auth/eligibility.ts:61-67`
- Patient-account link: `backend/src/modules/patients/controllers/patient-self-link.controller.ts:23-44`, `patient-account-link.controller.ts:16-46`, `services/patient-account-link.service.ts:131-172,176-254`
- Booking and patient actions: `backend/src/modules/appointments/controllers/patient-booking.controller.ts:47-145`, `services/patient-booking.service.ts:146-460`, `services/patient-appointment.policy.ts:16-157`, `services/appointment-status.machine.ts`
- Persistence: `backend/prisma/schema/05-patients.prisma:49` (`Patient`); `07-scheduling.prisma:67` (`Appointment`); `07-scheduling.prisma:263` (reschedule request); `09-labs-pharmacy.prisma:21` (`LabOrder`)
- AI/emergency/messaging: sources cited in Stage 7
- See also [shared workflows](../04-shared-workflows.md), [business rules](../02-business-rules-and-state-machines.md), [API traceability](../06-api-and-database-traceability.md), [gaps](../08-implementation-gaps.md), [product-owner decisions](../09-product-owner-decisions.md)
