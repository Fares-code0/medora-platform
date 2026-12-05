# JRN-101: Patient Journey

## A. Role overview
- **Purpose:** Onboard, discover care, book appointments, view permitted account/test status and communicate.
- **Application:** `patient-app/` React Native/Expo application.
- **Access:** Public auth plus patient-only authenticated routes. Staff roles are rejected as ineligible.

## B. Account lifecycle
- Public registration creates a `patient` account; no patient record is created automatically.
- Email verification, login, MFA OTP/recovery, password reset and account security are available.
- Session restore uses refresh tokens; boot may become unconfirmed when backend confirmation fails.
- The app supports account linking with an in-person code and hospital staff claim path.
- Account closure/data export UI exists; production behavior depends on backend endpoints and owner decisions.

Evidence: `patient-app/src/features/auth/**`, `backend/src/modules/auth/**`, `backend/src/modules/patients/services/patient-account-link.service.ts`.

## C. Initial entry

The root navigator selects:
1. Booting — refresh/restore in progress.
2. Auth stack — onboarding/welcome/login.
3. Unconfirmed — network could not confirm stored sign-in.
4. Access denied — non-patient account.
5. Authenticated tabs — five-tab patient shell.

Evidence: `patient-app/src/navigation/RootNavigator.tsx`, `SessionProvider.tsx`.

## D. Dashboard
Home contains Medora assistant entry, emergency entry and recent/activity surfaces. Discover provides hospital/doctor/department discovery. Appointments, Messages and Profile are persistent tabs.

Some home/health messages use fixtures or live services depending on adapter selection.

## E. Complete feature journeys

### Booking
1. Open Discover or a hospital/doctor profile.
2. Read published slots from `GET /patient/doctors/:doctorId/slots`.
3. Select visit type and complete the five-step booking flow.
4. Send `POST /me/appointments` with `Idempotency-Key`.
5. Backend resolves the linked patient, enforces slot, hospital insurance, open-appointment limit and overlap rules.
6. A pending appointment is committed and `appointment.created` is published.
7. Return to appointment detail/list.

Status: **IMPLEMENTED** for backend and patient app HTTP/fixtures seams. Live behavior requires a linked patient record.

Evidence: `patient-app/src/features/appointments/booking/BookingFlow.tsx`, `http-appointment-service.ts`, `backend/src/modules/appointments/controllers/patient-booking.controller.ts`, `patient-booking.service.ts`.

### Appointment cancellation
- Appointment detail exposes cancel only when server/owner policy permits it.
- `POST /me/appointments/:id/cancel` carries a closed reason code.
- Backend refuses terminal/start-past appointments.
- It enforces one cancellation event and creates `appointment.cancelled_by_patient` for the doctor.

Status: **IMPLEMENTED**.

### Reschedule
- Patient requests the same-hospital reschedule through `POST /me/appointments/:id/reschedule-requests`.
- It returns a pending request and 48-hour expiration/supersession policy.
- Staff approve/reject or the patient withdraws.

Status: **IMPLEMENTED**.

### AI assistant
- General mode and personal mode are separate.
- Personal mode requires a linked patient record.
- Red-flag input gets deterministic local escalation text and no model call.
- Normal input returns 503 if no AI provider is configured.
- If configured, SSE streams `delta` and `done`.

Status: **PARTIALLY_IMPLEMENTED / provider-dependent**.

Evidence: `patient-app/src/features/ai/**`, `backend/src/modules/ai/services/patient-ai.service.ts`.

### Health records, tests and insurance
- Health Records, Tests and Insurance are patient profile routes.
- The app has no route for prescriptions, visit summaries, documents, allergies, conditions or history; owner decisions explicitly withheld those from the app.
- Test status is implemented as status-only, not result disclosure.
- Insurance reads account/coverage.

Status: **PARTIALLY_IMPLEMENTED**.

### Messages
- Thread UI and backend conversation/message endpoints exist.
- Patient participation in staff conversations is subject to messaging scope and may differ from backend staff conversation creation rules.
- Push/unread status is incomplete.

Status: **PARTIALLY_IMPLEMENTED**.

### Profile and security
- Profile, editing, notification preferences, preferences, security, consent, privacy, support and linked-record screens exist.
- Some account actions are UI-only or depend on backend support.

## F. Decision points
- Linked patient record exists vs not linked.
- Slot offered vs taken/expired.
- Insurance accepted vs not accepted.
- Open appointment limit reached vs under limit.
- Cancellation/reschedule allowed vs refused.
- AI provider configured vs 503.
- Red flag matched vs normal provider request.
- Session confirmed vs unconfirmed/ineligible.

## H. End-to-end flowchart

```mermaid
flowchart TD
  Launch --> Boot{Session confirmed?}
  Boot -->|No account| Auth
  Boot -->|Non-patient| Denied
  Boot -->|Unconfirmed| Retry
  Boot -->|Patient| Tabs
  Auth --> RegisterOrLogin
  RegisterOrLogin --> Verify
  Verify --> LinkCheck
  Tabs --> Features
  Features --> Discover
  Discover --> Slots
  Slots -->|Available| Booking
  Slots -->|Unavailable| RetrySlots
  Booking --> Save{Backend accepts?}
  Save -->|Conflict/limit/link/insurance| Error
  Save -->|Success| Pending
  Pending --> DoctorDecision{Doctor/staff decision}
  DoctorDecision -->|Confirm| Confirmed
  DoctorDecision -->|Reject| Rejected
  Confirmed --> CancelOrReschedule
  CancelOrReschedule --> Final
```

## I. Workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Patient | Restore/sign in | Boot/Login | `/auth/refresh`, `/auth/session` | Session/device | Patient tabs or denied | Offline/unconfirmed | IMPLEMENTED | `SessionProvider.tsx` |
| 2 | Patient | Search hospital/doctor | Discover | `/patient/hospitals`, `/patient/doctors` | Read | Results | Empty/network | IMPLEMENTED | patient app HTTP services |
| 3 | Patient | Choose slot | Booking | `/patient/doctors/:id/slots` | Read slots | Available times | Taken/expired | IMPLEMENTED | `published-slot.service.ts` |
| 4 | Patient | Confirm | Booking | POST `/me/appointments` | Create pending appointment | Confirmation | No link, insurance, limit, conflict | IMPLEMENTED | `patient-booking.service.ts` |
| 5 | Patient | Cancel | Appointment detail | POST cancel | Status cancelled/event | Cancelled | Past/terminal | IMPLEMENTED | `patient-appointment.policy.ts` |
| 6 | Patient | Ask assistant | AI chat | POST patient AI messages | Red-flag or provider turn | SSE answer/escalation | 503/timeout | PARTIALLY_IMPLEMENTED | `patient-ai.service.ts` |
| 7 | Patient | View tests | Tests | `/me/lab-orders` | Read status | Status-only | Not linked/no result | PARTIALLY_IMPLEMENTED | `patient-lab-status.controller.ts` |
| 8 | Patient | Send message | Thread | `/conversations/:id/messages` | Message/read state | Stored message | Not member | PARTIALLY_IMPLEMENTED | messaging services |

## J. Screens
Home, Discover, Hospitals, Hospital, Doctor Profile, Department, Appointments, Appointment Detail, Reschedule Request, Messages, Thread, Profile, Edit Profile, Health Records, Tests, Insurance, Notifications, preferences/security/privacy/consent/support/link-record, AI Home/conversations/chat and Emergency.

## K. Unimplemented or blocked steps
- AI provider adapter.
- Complete prescription/medical record visibility decisions.
- Push notification/complete unread messaging integration.
- Emergency dispatch and clinical escalation.
