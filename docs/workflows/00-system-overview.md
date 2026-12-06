# System Overview

**Status:** IMPLEMENTED at the architecture level; several features are mock-only or provider-dependent.

## High-level architecture

```mermaid
flowchart TD
  Guest[Guest or patient] --> Mobile[React Native patient app]
  Staff[Doctor, admin or operational staff] --> Web[React web SPA]
  Mobile --> API[NestJS API / api/v1]
  Web --> API
  API --> PG[(PostgreSQL + Prisma)]
  API --> Redis[(Redis)]
  Redis --> Queue[BullMQ workers]
  API --> S3[S3-compatible object storage]
  API --> Mail[Email provider/SMTP]
  API --> AI[AI gateway]
  AI --> Provider[Provider adapter / unconfigured]
  Queue --> Notify[Notification delivery]
  Queue --> Audit[Audit/jobs/retention]
```

## Component ownership

### Web frontend
- Entry: `frontend/src/main.tsx`, router: `frontend/src/app/router/index.tsx`.
- React Router v6 route trees are guarded by authentication, coarse role and fine-grained capability.
- TanStack Query, React Hook Form and Zod are used.
- `frontend/src/features/auth/service.ts` chooses live or mock auth based on environment/build configuration.
- Mock data and `localStorage` remain present in many screens. The README and comments warn that mock API adapters grant access to fixtures, not backend resources.

### Patient app
- Entry and navigation: `patient-app/App.tsx`, `patient-app/src/navigation/`.
- React Navigation native stacks and bottom tabs.
- Zustand is not present; TanStack Query and AsyncStorage/SecureStore/NetInfo support state and storage.
- HTTP services exist beside fixture services. The app has explicit offline, unavailable and unconfigured states.
- The app is restricted to the `patient` role. Staff users that authenticate receive an ineligible/access-denied state.

### Backend
- Entry: `backend/src/main.ts`.
- API prefix is `/api/v1` with envelope, CORS, Helmet, compression and logging middleware.
- Domain modules are registered through `backend/src/modules/index.ts`.
- Authentication uses access tokens and refresh cookies/tokens; mobile receives a mobile response shape.
- Fine-grained authorization is enforced by guards and database/RLS-oriented tenancy.
- 304 OpenAPI path entries are generated in `backend/docs/openapi.json`.

### Database and storage
- Prisma schema is split across `backend/prisma/schema/00-conventions.prisma` through `16-*.prisma`.
- PostgreSQL native enums, CHECK constraints, triggers and RLS-related migrations enforce several workflows.
- File APIs use an S3-compatible adapter in `backend/src/modules/files/` and a malware-scanning seam.
- Database migrations are historical and additive; no standalone database source tree exists.

### Redis, jobs and notifications
- BullMQ is configured for domain jobs.
- Notification delivery, report/scheduled work, file jobs, doctor and patient jobs, audit and platform jobs have job modules.
- Notification rules resolve audience roles; unsourced events are not invented as notifications.
- SMS remains a stub/provider decision in `backend/.env.example`; email is implemented through the mail seam.

### AI
- A provider-independent AI gateway wraps an inner adapter.
- `UNCONFIGURED` is the actual inner state unless a provider/adapter is supplied.
- Deterministic patient red flags can produce local escalation text even with no provider.
- Provider, retries and circuit state are real infrastructure code; an approved external model/provider adapter is not confirmed.

## Authentication sequence

```mermaid
sequenceDiagram
  actor User
  participant Client as Web or mobile app
  participant Auth as POST /auth
  participant Guard as Access-token guard
  participant DB as PostgreSQL
  User->>Client: Enter credentials
  Client->>Auth: POST /auth/login
  Auth->>DB: Read account, Argon2 verification, status
  alt Valid password, MFA disabled
    Auth-->>Client: access token + refresh credential
  else MFA enabled
    Auth-->>Client: otpToken, no refresh session
    Client->>Auth: POST /auth/otp/verify
    Auth->>DB: Validate OTP/challenge
    Auth-->>Client: access token + refresh credential
  end
  Client->>Guard: Authorized API request
  Guard->>DB: Resolve session user and effective permissions
  Guard-->>Client: Resource or 403
```

Evidence: `backend/src/modules/auth/controllers/auth.controller.ts`, `backend/src/modules/auth/services/login.service.ts`, `backend/src/modules/auth/services/refresh.service.ts`, `backend/src/modules/auth/services/two-factor.service.ts`.

## Patient-to-doctor appointment sequence

```mermaid
sequenceDiagram
  actor Patient
  participant App as Patient app
  participant API as Appointment API
  participant DB as PostgreSQL
  participant Jobs as BullMQ/outbox
  actor Doctor
  Patient->>App: Discover doctor and slot
  App->>API: GET /patient/doctors/:id/slots
  API->>DB: Read published, available matching slots
  API-->>App: Published slots
  Patient->>App: Confirm booking
  App->>API: POST /me/appointments + Idempotency-Key
  API->>DB: Resolve linked patient and slot, enforce limits/conflicts
  DB-->>API: Create pending appointment
  API->>Jobs: Publish appointment.created
  API-->>App: Appointment detail
  Jobs-->>Doctor: Notification or action queue
  Doctor->>API: Approve/reject/reschedule
  API->>DB: Enforce appointment transition
  API-->>Doctor: Updated appointment
```

Evidence: `backend/src/modules/appointments/controllers/patient-booking.controller.ts`, `patient-booking.service.ts`, `patient-appointment.policy.ts`, `appointment-status.machine.ts`.

## AI assistant sequence

```mermaid
sequenceDiagram
  actor Patient
  participant App as Patient app
  participant API as Patient AI API
  participant Policy as Red flag/context
  participant Gateway as AI gateway
  participant DB as PostgreSQL
  Patient->>App: Send message
  App->>API: POST /me/ai/conversations/:id/messages
  API->>DB: Confirm owned conversation
  API->>Policy: Deterministic red flag check
  alt Red flag matched
    Policy-->>API: Fixed local escalation response
    API->>DB: Persist question and escalation response
  else No red flag
    API->>Gateway: Check provider/configuration
    alt Unconfigured
      Gateway-->>API: 503 service_unavailable
    else Configured
      API->>Policy: Read personal context if personal mode
      Gateway-->>API: SSE delta/done events
      API->>DB: Persist turn and answer
    end
  end
  API-->>App: SSE delta and done
```

Evidence: `backend/src/modules/ai/services/patient-ai.service.ts`, `patient-ai-red-flags.ts`, `patient-ai-prompt.builder.ts`, `backend/src/shared/ai/resilient-ai-gateway.ts`.

## Medical record data flow

```mermaid
flowchart LR
  Author[Doctor / authorized clinician] --> UI[Medical Records screen]
  UI --> API[Records API]
  API --> Scope[Hospital/patient/permission guard]
  Scope --> DB[(MedicalRecord + versions/attachments)]
  DB --> Audit[Audit ledger]
  DB --> Patient[Patient information surface]
```

Patient access to prescriptions/test status is decided per route and owner ADRs. The repository does not make every clinical record visible to the patient app.
