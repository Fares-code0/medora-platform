# Medora Workflow Documentation

This directory is the repository-wide, implementation-based description of Medora's applications and end-to-end workflows.

**Source of truth:** actual code, Prisma schemas and migrations, tests, route configuration, and API contracts. Existing plans and audit reports are evidence, not proof that a feature is operational.

## Status vocabulary

| Status | Meaning |
|---|---|
| IMPLEMENTED | Complete implementation has been found across the relevant application and backend layers |
| PARTIALLY_IMPLEMENTED | Some workflow components exist but a complete end-to-end path is missing |
| FRONTEND_ONLY | A usable UI exists, but live backend integration is absent or insufficient |
| BACKEND_ONLY | Backend capability exists without the corresponding user-facing workflow |
| MOCK_ONLY | Uses fixtures or localStorage rather than a production API |
| PLANNED | Requirements or roadmap text exist, but implementation was not found |
| NOT_FOUND | No implementation or reliable requirement was found |
| NEEDS_VERIFICATION | Repository evidence is insufficient for a confident status |

## Repository structure

| Area | Responsibility |
|---|---|
| `frontend/` | React 18/Vite web SPA for doctor, administrator, reception, laboratory and pharmacy workspaces |
| `patient-app/` | React Native 0.88/Expo 58 patient app using React Navigation |
| `backend/` | NestJS 10 API, PostgreSQL/Prisma, Redis/BullMQ, S3-compatible file storage and shared AI gateway |
| `backend/prisma/` | Source of database truth: split Prisma schemas, migrations, seeds and database operations |
| `docs/` | Architecture decisions, implementation plans, audits and handoffs |

Key versions from manifests: Node 20+ for frontend/backend, Node 22.13+ for the patient app, React 18 web, React 19.3 mobile, Prisma 7.10.1, PostgreSQL 16+ runtime, Nest 10.4.15 and Expo 58.

## Applications

- **Web SPA:** staff and administrator application. It contains live API seams for some features and mock seams for many other features. Authentication and route guards are implemented, but the SPA's mock adapter may be used instead of the backend.
- **Patient app:** patient-only navigation, with HTTP API seams for authentication, appointment discovery/booking, AI, profile and health-related features. It also contains fixtures and explicit unavailable states.
- **Backend:** 304 OpenAPI paths, 304 API path entries in `backend/docs/openapi.json`, and 100 migration directories. It includes authentication, authorization, hospital scoping, patient, doctor, appointment, records, lab, pharmacy, communication, notification, AI and administration modules.
- **Database:** PostgreSQL schema in `backend/prisma/schema/*.prisma`, not a standalone `database/` source tree.

## Documents

1. [System overview](00-system-overview.md)
2. [Roles and permissions](01-roles-and-permissions.md)
3. [Administrative hierarchy and authority](01-administrative-hierarchy.md)
4. [Business rules and state machines](02-business-rules-and-state-machines.md)
5. [Guest journey](03-user-journeys/00-guest-journey.md)
6. [Patient journey](03-user-journeys/01-patient-journey.md)
7. [Doctor journey](03-user-journeys/02-doctor-journey.md)
8. [Administrator journey](03-user-journeys/03-admin-journey.md)
9. [Reception journey](03-user-journeys/04-reception-journey.md)
10. [Laboratory journey](03-user-journeys/05-laboratory-journey.md)
11. [Pharmacy journey](03-user-journeys/06-pharmacy-journey.md)
12. [Nurse role: no dedicated user workflow](03-user-journeys/07-nurse-journey.md)
13. [Shared workflows](04-shared-workflows.md)
14. [Screen inventory](05-screen-inventory.md)
15. [API and database traceability](06-api-and-database-traceability.md)
16. [Error handling and edge cases](07-error-handling-and-edge-cases.md)
17. [Implementation gaps](08-implementation-gaps.md)
18. [Product-owner decisions](09-product-owner-decisions.md)

## User journey index and authentication roles

The repository seeds seven authentication role codes. Guest/visitor is unauthenticated, not an eighth role. Nurse has no distinct application journey: the linked document records why no existing staff journey is an accurate substitute and describes the limited backend-only path.

| Category / authentication role | Journey documentation | Web application | Patient app | Permission/workflow status |
|---|---|---|---|---|
| Guest/visitor (not an auth role) | [Guest journey](03-user-journeys/00-guest-journey.md) | Public auth/pages and emergency route | Onboarding, welcome, auth and emergency | Public/unauthenticated routes |
| `patient` | [Patient journey](03-user-journeys/01-patient-journey.md) | No staff shell | Sole intended mobile role | Zero staff capabilities; self/ownership-scoped |
| `doctor` | [Doctor journey](03-user-journeys/02-doctor-journey.md) | `/doctor` | Not eligible | Seeded clinical grants; hospital and patient-care scope |
| `admin` — Platform Admin | [Administrator journey](03-user-journeys/03-admin-journey.md), [authority matrix](01-administrative-hierarchy.md) | Shared `/admin` shell | Not eligible | Platform scope; cross-hospital organizational administration; no standing PHI |
| `admin` — Hospital Admin | [Administrator journey](03-user-journeys/03-admin-journey.md), [authority matrix](01-administrative-hierarchy.md) | Same `/admin` shell; backend route access differs | Not eligible | One-hospital scope; no standing PHI; platform-tier routes denied |
| `reception` | [Reception journey](03-user-journeys/04-reception-journey.md) | `/reception` | Not eligible | Seeded operational grants; hospital affiliation |
| `laboratory` | [Laboratory journey](03-user-journeys/05-laboratory-journey.md) | `/laboratory` | Not eligible | Seeded lab grants; hospital affiliation; UI workflow partial |
| `pharmacy` | [Pharmacy journey](03-user-journeys/06-pharmacy-journey.md) | `/pharmacy` | Not eligible | Seeded limited grants; no dedicated prescription/dispensing workflow |
| `nurse` | [Nurse role: no dedicated user workflow](03-user-journeys/07-nurse-journey.md) | No supported workspace; login refused as unsupported role | Not eligible | Empty default bundle; eligible per-user grants limited by nurse ceiling and hospital standing |
| Custom hospital role (not one of seven seeded roles) | [Roles and permissions](01-roles-and-permissions.md#custom-roles) | No supported workspace | Not eligible | Backend role/grants may resolve; invitation and role-wide permission editor absent |

The coarse role union and five-role matrix are declared in `frontend/src/types/auth/index.ts`, `frontend/src/features/admin/permissions.ts`, and `backend/src/shared/authz/permission-catalogue.ts`.

There are seven seeded authentication role codes (including nurse and patient), five permission-matrix columns, and two positive admin scopes (`platform`, `hospital`). `none` is a denied/unmapped admin context, not another scope. Department is a data association, not a general authorization boundary. See [Administrative hierarchy and authority](01-administrative-hierarchy.md) for evidence and the action-by-action matrix.

## Major workflow status

| Workflow | Status | Primary evidence |
|---|---|---|
| Staff authentication, MFA, refresh and recovery | IMPLEMENTED | `backend/src/modules/auth/**`, `frontend/src/features/auth/**` |
| Patient registration/mobile authentication | IMPLEMENTED | `POST /auth/register`, patient app auth services and navigation |
| Patient-to-doctor discovery and booking | IMPLEMENTED | `patient-booking.service.ts`, patient discovery endpoints and patient app booking flow |
| Reschedule request lifecycle | IMPLEMENTED | `reschedule-request.service.ts`, 48-hour expiry policy, patient/staff routes |
| Staff appointment lifecycle | PARTIALLY_IMPLEMENTED | Backend state machine and frontend pages exist; end-to-end clinical actions vary by API integration |
| Medical records | PARTIALLY_IMPLEMENTED | Versioned/backend lifecycle exists; frontend record authoring is incomplete in places |
| Prescriptions | PARTIALLY_IMPLEMENTED | Backend machine and safety checks exist; app/UI integration and draft cancellation contradiction remain |
| Laboratory | PARTIALLY_IMPLEMENTED | Backend lab machine/results exist; doctor ordering and critical review gaps reported in repository |
| Messaging | IMPLEMENTED with integration gaps | Backend membership-scoped threads exist; some mobile/patient paths are not complete |
| Notifications | IMPLEMENTED in backend; delivery channels PARTIALLY_IMPLEMENTED | Domain-event rules/outbox exist; SMS provider is not selected |
| Patient AI | PARTIALLY_IMPLEMENTED / provider-dependent | Deterministic red flags and personal/general contexts exist; no provider adapter is configured |
| Emergency UI | IMPLEMENTED for guidance and calls; BACKEND_ONLY/NOT_FOUND for dispatch | Patient app emergency screen is local/guidance-oriented; no verified alert/dispatch backend |
| Files/object storage | IMPLEMENTED in backend; frontend integration varies | S3 service and file APIs exist |

