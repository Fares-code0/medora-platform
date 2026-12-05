# Shared Business Workflows

## WF-01 Authentication and Authorization

```mermaid
flowchart TD
  Guest --> RegisterOrLogin
  RegisterOrLogin --> Credentials
  Credentials --> Verify{valid/status/MFA}
  Verify -->|no| Error
  Verify -->|MFA| OTP
  OTP --> Session
  Verify -->|yes| Session
  Session --> Resolve[Role + permissions + hospital scope]
  Resolve --> AppDestination
```

Evidence: `backend/src/modules/auth/controllers/auth.controller.ts`, `login.service.ts`, `backend/src/shared/authz/**`, `frontend/src/app/router/guards.tsx`.

Status: **IMPLEMENTED** for core auth, role and capability resolution.

## WF-02 Patient Registration and Onboarding

1. Public registration creates account.
2. Email verification is required.
3. Login creates patient session.
4. Patient is eligible only if role is patient.
5. Link to hospital patient record through code or staff claim.

Status: **IMPLEMENTED for account; record link PARTIALLY_IMPLEMENTED depending workflow configuration**.

Evidence: `registration.service.ts`, `patient-account-link.service.ts`, `patient-link` app feature.

## WF-03 Doctor Account Lifecycle

Status: **PARTIALLY_IMPLEMENTED**. Backend supports verification, documents, employment, suspend/reactivate and transfer; exact frontend/live coverage varies.

```mermaid
stateDiagram-v2
  [*] --> pending: register/provision
  pending --> active: verification/employment
  pending --> rejected: verification denied
  active --> suspended
  suspended --> active: reactivate
  active --> inactive: end role/employment
```

The state names are distributed and should be confirmed against the enum/service rather than treated as one global state machine.

## WF-04 Appointment Lifecycle

```mermaid
flowchart TD
  Discover --> Slot
  Slot --> Available{Available and unexpired?}
  Available -->|No| AnotherSlot
  Available -->|Yes| Linked{Patient linked and insured?}
  Linked -->|No| BookingError
  Linked -->|Yes| Limit{Open future < 5?}
  Limit -->|No| LimitError
  Limit -->|Yes| Create[Create pending with idempotency]
  Create --> Doctor
  Doctor -->|Approve| Confirmed
  Doctor -->|Reject| Cancelled
  Doctor -->|Propose slots| Awaiting
  Awaiting --> Resolved
  Confirmed --> CompleteOrNoShow
  Confirmed --> CancelOrReschedule
```

Status: **IMPLEMENTED backend**. Patient cancellation/reschedule policies are explicit. Frontend live integration varies.

## WF-05 AI Assistant Lifecycle

```mermaid
flowchart TD
  Input --> Validate
  Validate --> RedFlag{Known emergency phrase?}
  RedFlag -->|Yes| Escalate[Persist local escalation answer]
  RedFlag -->|No| Provider{Provider configured?}
  Provider -->|No| 503
  Provider -->|Yes| Context{Personal mode?}
  Context -->|Yes| Linked{Patient linked?}
  Linked -->|No| Refuse
  Linked -->|Yes| Generate
  Context -->|No| Generate
  Generate --> SSE
```

Status: **PARTIALLY_IMPLEMENTED / provider-dependent**.

Evidence: `patient-ai.service.ts`, `ai-prompt.builder.ts`, `resilient-ai-gateway.ts`.

AI-generated text is not a diagnosis and does not trigger a verified human escalation action.

## WF-06 Emergency Workflow

Status: **PARTIALLY_IMPLEMENTED**.

The patient app provides emergency screen/guidance and call affordances. The backend patient AI red-flags can generate a fixed escalation answer. No verified emergency monitoring, dispatch, operator, ambulance or clinical escalation service was found.

```mermaid
flowchart TD
  PatientInput --> EmergencyUI
  EmergencyUI --> Guidance
  EmergencyUI -->|Local call action| Dial
  PatientInput --> AI
  AI --> RedFlag{match}
  RedFlag -->|Yes| FixedText
  RedFlag -->|No| NormalAssistant
```

## WF-07 Medical Records Lifecycle

Status: **PARTIALLY_IMPLEMENTED**.

```mermaid
flowchart TD
  Draft --> Active
  Active --> Completed
  Completed --> Archived
  Active --> Amendment
  Amendment --> Version
```

Roles and scope are capability/server controlled. Finalised records cannot be directly edited.

## WF-08 Prescription Lifecycle

Status: **PARTIALLY_IMPLEMENTED**.

```mermaid
flowchart TD
  CreateDraft --> Safety
  Safety -->|Conflict/fail closed| Draft
  Safety -->|Clear| Sign
  Sign -->|Controlled| PendingApproval
  Sign -->|Other| Active
  PendingApproval --> Active
  Active --> Dispensed
  Active --> Discontinued
  Dispensed --> Completed
```

Draft cancellation is currently refused due to a database/ADR contradiction.

## WF-09 Notifications

Status: **IMPLEMENTED domain delivery; channel completion varies**.

```mermaid
flowchart TD
  DomainEvent --> Rule{notification rule?}
  Rule -->|No| Drop[Mark delivered/drop]
  Rule -->|Yes| Audience
  Audience --> Persist
  Persist --> Channel
  Channel -->|Email| SMTP
  Channel -->|In-app| NotificationFeed
  Channel -->|SMS| Stub/NEEDS_PROVIDER
  Channel -->|Push| Incomplete
```

Evidence: `notification-rules.ts`, `notification-dispatch.service.ts`, `notification-delivery.service.ts`.

## WF-10 Messaging

Status: **PARTIALLY_IMPLEMENTED**.

Thread membership and message storage are implemented. Cross-hospital and patient-tagged thread restrictions are enforced. Patient app unread/push and all staff role UX remain incomplete in places.

## WF-11 Laboratory

Status: **PARTIALLY_IMPLEMENTED**.

Ordered → collected → processing → completed/cancelled. Results can enter processing only, and completed orders require addenda.

## WF-12 Pharmacy

Status: **PARTIALLY_IMPLEMENTED / NEEDS_VERIFICATION**.

Prescription/dispensing states exist, but a complete pharmacy-owned workflow from prescription reception through dispensing and patient update was not found.
