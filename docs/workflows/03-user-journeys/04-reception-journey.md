# JRN-104: Reception Journey

## A. Role overview
- **Purpose:** Hospital front-desk appointment and queue operations.
- **Application:** Web `/reception`.
- **Access:** `reception` role, active hospital affiliation and required capabilities.

## B. Account lifecycle
Reception accounts are staff-affiliation accounts. Public registration is not a reception enrollment path. Employment/affiliation is managed through hospital staffing or administration endpoints.

## C. Entry
Session resolves `reception`; route tree redirects to `/reception`. Frontend route guards check capabilities and backend routes enforce affiliation/hospital context.

## D. Dashboard
Reception home plus patients, appointments, queue, waiting room, reschedule requests and settings.

## E. Features
- **Patient directory:** `/reception/patients`, gated by `patients.view`; identities remain masked for roles without reveal.
- **Appointment oversight:** `/reception/appointments`, gated by `appointments.reassign`; cancel capability is separately checked.
- **Queue/waiting room:** local/administration API-backed screens.
- **Reschedule requests:** queue is scoped to the receptionist's hospital and requires `appointments.manageOwn`.

Status: **PARTIALLY_IMPLEMENTED**: backend/admin module and routes exist; live fixture status varies by feature.

## F. Flowchart

```mermaid
flowchart TD
  Login --> ReceptionHome
  ReceptionHome --> Task
  Task -->|Appointment| Oversight
  Task -->|Queue| Queue
  Task -->|Waiting room| Waiting
  Task -->|Reschedule| RescheduleQueue
  Oversight --> Capability{Reassign/cancel granted?}
  Capability -->|Yes| Act
  Capability -->|No| ReadOnly
  RescheduleQueue --> HospitalScope{Affiliation/hospital resolves?}
  HospitalScope -->|No| Forbidden403[403: hospital scope denied]
  HospitalScope -->|Yes| ApproveReject
  ReadOnly --> End
  Act --> End
  Queue --> End
  Waiting --> End
  Forbidden403 --> End
  ApproveReject --> End
```

## G. Workflow table

| Step | User Role | User Action | Screen | API / Backend | Database Effect | Result | Failure Scenario | Status | Evidence |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Reception | Login | Login | auth/session | Session/affiliation | Reception home | no affiliation | IMPLEMENTED | receptionist routes |
| 2 | Reception | Open patients | Patient directory | `/patients` or admin directory | Read | Masked list | patients.view absent | PARTIALLY_IMPLEMENTED | staff router |
| 3 | Reception | Manage queue | Queue/waiting room | `/administration/queue/*` | Queue state | Updated | Hospital context missing | PARTIALLY_IMPLEMENTED | administration controller |
| 4 | Reception | Resolve reschedule | Reschedule queue | `/appointments/reschedule-requests/*` | Request/appointment | Approved/rejected | 403 hospital scope | IMPLEMENTED | reschedule controllers |

## H. Screen and gap inventory
Masked directory, appointments, queue, waiting room, reschedule requests and staff settings.

Unverified: reception patient creation/write actions, final queue permissions and live adapter coverage.
