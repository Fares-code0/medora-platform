# JRN-102: Doctor Journey

## A. Role overview
- **Purpose:** Clinical and operational care for assigned patients.
- **Responsibilities:** Patient care, appointments, records, prescriptions, labs, AI assistance and communication.
- **Application:** Web SPA `/doctor`.
- **Access:** `doctor` role plus relevant capability and hospital/patient care scope.

## B. Account lifecycle
- Public doctor registration may exist, plus admin provisioning/verification.
- Verification, employment, transfer, suspension and reactivation are backend capabilities.
- MFA, password recovery, sessions, devices and account settings are shared auth features.

Evidence: `backend/src/modules/doctors/**`, `backend/src/modules/auth/**`.

## C. Initial entry
Login creates a session; `/auth/session` resolves role, permissions and active hospital context. Root redirect sends doctor to `/doctor/overview`. The server and database enforce the account's clinical standing; frontend role/capability guards only draw or hide UI.

Evidence: `frontend/src/app/router/RootRedirect.tsx`, `backend/src/modules/auth/services/session-user.service.ts`.

## D. Dashboard
Overview aggregates KPIs, schedule, trends, satisfaction, critical alerts and action queue. Backend endpoints live under `/dashboard/doctor/*`.

## E. Feature journeys

### Patient directory/profile
- `/doctor/patients`.
- Read endpoints require `patients.view` and care/hospital scope.
- Identity reveal requires elevation/audit.
- Creating a patient is an available backend/frontend capability but must remain in scope.

Status: **PARTIALLY_IMPLEMENTED** due to live/mock seam variation.

### Appointments
- List, detail, create, approve, reject, reschedule, complete, no-show, cancel and published slots.
- Pending appointment approval publishes confirmation.
- Completed/no-show require civil date arrival.
- Reschedule request queue and proposed slots exist.

Status: **PARTIALLY_IMPLEMENTED** (backend strong; page seams vary).

### Records
- Record list/detail/create/edit/status/attachments/versions/issue-report routes exist.
- Direct edit is limited to draft/active.
- Completion and archiving are state transitions.
- Creating or amending a record is capability/data-scope constrained.

Status: **PARTIALLY_IMPLEMENTED**.

The README notes a doctor cannot yet author a record in some earlier frontend work; the route/API still exists and must be classified per live adapter rather than assumed complete.

### Lab
- Lab catalogue/detail/list/order/routes exist.
- Backend order lifecycle exists.
- Repository explicitly reports missing frontend/backend ordering and critical review in some audit context.

Status: **PARTIALLY_IMPLEMENTED**.

### Pharmacy
- Prescription list/detail/create/safety/sign/cancel/renew/discontinue/export.
- Safety screen can block unsafe prescriptions.
- Controlled medications route to pending approval.
- Draft cancellation contradiction prevents discontinuing a draft.

Status: **PARTIALLY_IMPLEMENTED**.

### AI
- Clinician AI conversations/messages/feedback/prompts/model routes exist.
- Provider-dependent; UI has unavailable state.

Status: **PARTIALLY_IMPLEMENTED**.

### Messaging and notifications
- Conversations and notification API integration are present.
- Content access and oversight have elevated audit/grant rules.

Status: **PARTIALLY_IMPLEMENTED**.

## F. Decision points
- Verification/employment active vs pending/suspended.
- Patient in care scope vs denied.
- Identity reveal permitted vs elevation required.
- Appointment state/action/date valid vs 409.
- Record draft/active vs final/archived.
- Lab result processing vs completed/cancelled.
- Prescription safety conflicts vs allowed.

## G. Error handling
Backend returns validation, 401, 403, 404 and 409 codes. Frontend detail errors and loading states vary. Missing live integration commonly falls back to fixture or unavailable UI.

## H. End-to-end flowchart

```mermaid
flowchart TD
  Login --> Session
  Session --> Overview
  Overview --> Task{Choose workflow}
  Task -->|Patients| PatientList
  PatientList --> PatientProfile
  PatientProfile --> Scope{Care scope and permission?}
  Scope -->|Denied| Forbidden
  Scope -->|Allowed| ClinicalAction
  Task -->|Appointments| AppointmentList
  AppointmentList --> AppointmentAction
  AppointmentAction --> ValidTransition{Valid status/date?}
  ValidTransition -->|No| Conflict
  ValidTransition -->|Yes| Updated
  Task -->|Records| RecordFlow
  Task -->|Labs| LabFlow
  Task -->|Pharmacy| PrescriptionFlow
  Task -->|AI| AiFlow
```

## I. Workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Doctor | Login | Login | POST auth | Session | Redirect overview | Invalid/2FA | IMPLEMENTED | auth controllers |
| 2 | Doctor | Open dashboard | Overview | `/dashboard/doctor/*` | Reads | KPIs/queue | No hospital scope | IMPLEMENTED/BACKEND_ONLY | dashboard module |
| 3 | Doctor | Open patient | Patient profile | `/patients/:id/*` | Read | Profile | 403/404 | PARTIALLY_IMPLEMENTED | patient controller |
| 4 | Doctor | Action appointment | Appointment detail | `/appointments/:id/*` | Transition row/event | Updated | Invalid transition/date | IMPLEMENTED | appointment service |
| 5 | Doctor | Create record | New record | POST `/medical-records` | Record/version | Draft/active | Missing write integration | PARTIALLY_IMPLEMENTED | record controller |
| 6 | Doctor | Order lab | New lab order | POST `/lab-orders` | Lab order | Ordered | UI/backend gap | PARTIALLY_IMPLEMENTED | lab-order controller |
| 7 | Doctor | Sign prescription | Pharmacy detail | POST sign/safety | Prescription status | Active/approval | Safety conflict | PARTIALLY_IMPLEMENTED | pharmacy service |
| 8 | Doctor | Ask AI | AI assistant | `/ai/conversations/*` | AI thread | SSE | 503/timeout | PARTIALLY_IMPLEMENTED | AI module |

## J. Screens
Overview, Patients, Patient Profile, New Patient, Appointments, New/Detail appointment, published slots/time off/reschedule requests, medical records/detail/new/edit, labs/detail/new, pharmacy/detail/new, AI, clinic, messages, notifications, reports and settings.

## K. Unimplemented steps
Complete live integration, record authoring/lab critical review, reliable prescription/drafting UX and provider-backed AI.
