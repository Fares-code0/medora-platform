# BR-000: Business Rules and State Machines

## Appointments

Valid states: `pending`, `scheduled`, `confirmed`, `rescheduled`, `cancelled`, `completed`, `no-show`, `awaiting-patient`.

```mermaid
stateDiagram-v2
  [*] --> pending: patient self-books
  [*] --> scheduled: staff/doctor creates
  pending --> confirmed: approve
  pending --> cancelled: reject/cancel
  pending --> awaiting_patient: propose slots
  awaiting_patient --> confirmed: patient/doctor resolves
  awaiting_patient --> rescheduled: reschedule
  awaiting_patient --> cancelled: cancel
  scheduled --> rescheduled: reschedule
  scheduled --> cancelled: cancel
  scheduled --> completed: complete after date
  scheduled --> no_show: no-show after date
  confirmed --> rescheduled
  confirmed --> cancelled
  confirmed --> completed
  confirmed --> no_show
  rescheduled --> rescheduled
  rescheduled --> cancelled
  rescheduled --> completed
  rescheduled --> no_show
  completed --> [*]
  cancelled --> [*]
  no_show --> [*]
```

Key rules:
- `completed` and `no-show` require the civil slot date to have arrived in the hospital timezone.
- Patient cancellation is allowed before `startsAt` for pending/scheduled/confirmed/rescheduled/awaiting-patient.
- Patient reschedule requests are limited to scheduled/confirmed/rescheduled, before start, at an open hospital employment, and with no pending request.
- The open-future appointment limit is 5 across patient and doctor booking flows.
- No overlapping appointments is enforced with slot/trigger/database checks.
- Reschedule requests last 48 hours and are superseded as expired.

Evidence: `backend/src/modules/appointments/services/appointment-status.machine.ts`, `patient-appointment.policy.ts`, `patient-booking.service.ts`, migration `20261113100000_appointment_no_overlap/migration.sql`, migration `20261204150000_appointment_events_one_patient_cancel/migration.sql`.

## User accounts

States: `active`, `inactive`, `locked`, `suspended`.

Allowed transitions are not centralized in one public state-machine file. Authentication and account-security services apply status checks during login and session operations. Lockout can be automatic by failed password attempts; suspension/deactivation is administrative.

Evidence: `backend/prisma/schema/01-enums.prisma`, `backend/src/modules/auth/services/login.service.ts`, `account-security.service.ts`, `backend/src/modules/users/services/platform-user.service.ts`.

Product-owner decisions are needed for exact role-specific suspension and reactivation behavior.

## Doctor accounts

Doctor verification states found in the enum: inspect `DoctorVerificationStatus` in `backend/prisma/schema/01-enums.prisma`. The admin doctor service contains verify/reject/request documents/suspend/reactivate paths.

Evidence: `backend/src/modules/doctors/controllers/admin-doctor.controller.ts`, `backend/src/modules/doctors/controllers/doctor-verification.controller.ts`, `backend/src/modules/doctors/services/admin-doctor.service.ts`, `doctor-verification.service.ts`.

This workflow is distributed across account status, verification status, employment status and hospital affiliation. One centralized state diagram cannot be safely inferred.

## Medical records

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> active
  active --> completed
  completed --> archived
  archived --> [*]
```

Only draft/active records may be edited directly. Completed/archived records require amendment/versioning instead of rewinding. Version records capture amendments.

Evidence: `backend/src/modules/medical-records/services/record-status.machine.ts`, `record.service.ts`, migration `20260913140000_m12_record_versions/migration.sql`.

## Prescriptions

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> active: sign, not controlled
  draft --> pending_approval: sign, controlled
  draft --> discontinued: implementation refuses draft cancellation
  pending_approval --> active
  pending_approval --> expired
  pending_approval --> discontinued
  active --> dispensed
  active --> completed
  active --> expired
  active --> discontinued
  dispensed --> completed
  dispensed --> expired
  dispensed --> discontinued
  completed --> [*]
  expired --> [*]
  discontinued --> [*]
```

Conflict found: ADR-002 and the transition trigger permit draft → discontinued, but the database CHECK and machine explicitly prevent it because cancelled drafts have no signature. The implementation leaves abandoned drafts unchanged.

Evidence: `prescription-status.machine.ts`, `safety-screen.ts`, migration `20260826123104_m5_8_labs_pharmacy/migration.sql` and prescription machine test.

## Laboratory orders

```mermaid
stateDiagram-v2
  [*] --> ordered
  ordered --> collected
  ordered --> cancelled
  collected --> processing
  collected --> cancelled
  processing --> completed
  processing --> cancelled
  completed --> [*]
  cancelled --> [*]
```

Results may only be entered while processing. Completed results require addendum/attachment, not status rewind.

Evidence: `backend/src/modules/labs/services/lab-status.machine.ts`, `lab-result.service.ts`, `lab-review.ts`, `lab-status.machine.spec.ts`.

## Reschedule requests

States: `pending`, `approved`, `rejected`, `withdrawn`, `superseded`.

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> approved
  pending --> rejected
  pending --> withdrawn
  pending --> superseded: 48-hour expiry
  approved --> [*]
  rejected --> [*]
  withdrawn --> [*]
  superseded --> [*]
```

Evidence: `backend/src/modules/appointments/services/reschedule-request.service.ts`, `patient-appointment.policy.ts`.

## Notifications

Notification records and delivery states are separate. Domain event rules determine audience and category/priority/kind. Delivery can be queued; unsourced topics are dropped rather than generating invented notifications.

Evidence: `backend/src/modules/notifications/services/notification-rules.ts`, `notification-dispatch.service.ts`, `notification-delivery.service.ts`.

## Messages

Conversation state is distributed in membership, message state and flags rather than a centralized `ConversationStatus` machine. Message models/statuses exist, but lifecycle enforcement is service/repository logic.
