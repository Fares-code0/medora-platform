# Platform Admin routes: live status (#129)

This file records the status of each route under `/admin` (`routes.tsx`).
Keep it in step with that file: a route changes status in the same pull
request that changes its wiring.

There are three statuses:

- **Live**: a production build serves the screen from the Medora API. The
  demo build may keep a seeded screen for the same route through the literal
  `selectService({ mock, http })` seam, and `scripts/mock-boundary.ts` removes
  that seeded screen from production.
- **Not connected (API exists)**: production shows "Not connected yet"
  (`demoOnly`). A backend contract exists, but this screen has not been
  wired to it yet. No fabricated data ships.
- **Blocked**: production shows "Not connected yet", and the backend has no
  contract this screen could use. The blocker is named.

The whole `/admin` tree is mounted under `RequireAdminScope tier="platform"`.
`administration.controller.ts` is `@Roles('admin')`. The server remains the
authorization boundary; the route guard only shapes the screen.

| Route | Section | Status | API / blocker |
| --- | --- | --- | --- |
| `/admin` | Overview | Live (partial) | The work waiting on the administrator, counted from the live doctors, appointment-oversight and communications documents (`deriveActionQueue`). Not shown, and said so on screen: hospital figures (`GET /administration/overview` counts `appointments`, `queue_entries`, `waiting_room_entries`, which RLS hides from `platform` scope, so it would answer zeros), the patient-flags row (no patient roster) and the generated telemetry/health/active-user widgets (no API). Dependency: platform aggregates, **#289**. |
| `/admin/clinic` | Clinic (Hospital Overview) | Unavailable at platform level | Explicit state, not "Not connected". Needs a hospital-scoped session, or a platform-wide aggregate endpoint: `GET /administration/overview` is not `@HospitalScope` but returns all-zero figures to a Platform Admin (clinical rows are invisible to `platform` scope; `app_rls.clinical_visible`). No hospital-admin screen consumes it yet. Dependency: platform-wide aggregates, **#289**. |
| `/admin/doctors`, `/admin/doctors/:doctorId` | Doctors | Live | Connects through its own adapter. |
| `/admin/patients`, `/admin/patients/:patientId` | Patients | Blocked | Re-verified 2026-12-07: still no platform-tier patient roster contract. Every `/patients` read is `@HospitalScope`, and a Platform Admin holds no patient reach (OD-07). Needs a platform-scope, masked patient directory endpoint. Account linking is hospital-tier (`/hospital-admin/patients`, #125). Dependency: platform patient aggregates per ADR-061 D8, **#289**. |
| `/admin/appointments` | Appointment Oversight | Live | `liveSection`. The same screen is mounted for a Hospital Admin at `/hospital-admin/appointments` (2026-12-15); see "Hospital Admin counterparts" below. |
| `/admin/jobs` | Jobs | Live | `liveSection`. |
| `/admin/hospitals` | Hospitals | Live | 2026-12-10 (#121): `liveSection` over `GET /hospitals` (server `q`, `status`, `page`) and `GET /hospitals/:hospitalId` for the detail panel (`settings.manageSystem`, `@HospitalScope()`; a Platform Admin reads every hospital, `backend/test/hospital-admin.e2e-spec.ts`). Writes, offered only in the live build and only to the capability each route requires: add (`POST /hospitals`), edit changed fields only (`PATCH /hospitals/:id`), status change with a reason (`POST …/status`), all `settings.manageSystem` + `@PlatformScope()`; the hospital's administrator roster (`GET …/admins`), assign (`POST …/admins`, candidates from `GET /admin/users?role=admin&active=true`) and revoke with a reason (`POST …/admins/:userId/revoke`), all `roles.manage` + `@PlatformScope()`. Not built: Platform Admin grant/revoke (`POST /platform/admins`, `…/revoke`) — the API has no read of who holds Platform Admin scope, so the screen could not show the state it changes. The demo build says "Not connected yet" and offers no write. Dependency for grant/revoke: **#288**. |
| `/admin/queue` | Queue | Unavailable at platform level (live for reception) | `GET /administration/queue` is `@HospitalScope`; a Platform Admin gets 403 `hospital_scope_required`. Needs a hospital-scoped admin session. The live screen (`operations/LiveQueueSection`) is served read-only to reception through `clinicOperationsLoaders` (the writes are `@Roles('admin')`), and with its writes to a Hospital Admin at `/hospital-admin/queue` (2026-12-11): advance and remove behind a confirmation, and assign a room from the hospital's own rooms (`POST …/queue/:id/assign-room`, `{ roomId }`; the server answers 422 for another hospital's room). |
| `/admin/waiting-room` | Waiting room | Unavailable at platform level (live for reception) | `GET /administration/waiting-room`, `POST …/call`, `POST …/seat` are `@HospitalScope`; same dependency as the queue. Live screen `operations/LiveWaitingRoomSection` (call/seat with confirmation, 409 handled) is served read-only to reception, and with its writes to a Hospital Admin at `/hospital-admin/waiting-room` (2026-12-11). No check-in/check-out route exists in the API (#201). |
| `/admin/staff` | Staff | Live | `GET /administration/staff` (server-paged, 20 a page; no search or filter parameter, so the filters act on the page in view) and `POST`/`PATCH`/`DELETE`. Not `@HospitalScope`: one platform table with no `hospital_id`, so a Platform Admin works without a hospital context. No `GET …/:id`, so the detail panel reads the list row. Permissions are shown, never written. Hospital staffing lists are #200. |
| `/admin/departments` | Departments | Live | `/administration/departments` (list, create, patch, delete). `staffCount` is the server's; deleting a department that still has staff answers 409 and is reported in the server's words. |
| `/admin/shifts` | Shifts | Live | `GET`/`POST`/`DELETE /administration/shifts`. No PATCH, so the planner's day cells are read-only; to change one, remove and assign again. |
| `/admin/schedule` | Schedule | Live | `GET`/`PUT /administration/working-days`. The PUT replaces all seven days, so each save re-reads the week and changes one day. The table is global (no `hospital_id`); last write wins. |
| `/admin/holidays` | Holidays | Live | `GET`/`POST`/`DELETE /administration/holidays` (no PATCH, so there is no Edit live). |
| `/admin/rooms` | Rooms | Live (read-only) | `GET /administration/rooms`, every hospital's rooms (audited), filterable by `?hospitalId=` from `GET /hospitals`. Rooms belong to one hospital since backend #260 (D-02): a Platform Admin's create, patch and delete answer 403, so the platform tier offers none. They are managed at `/hospital-admin/rooms` (list, patch, delete). Adding a room there needs a department, and `GET /administration/departments` is platform-tier (a Hospital Admin gets 403), so the hospital tier offers no Add and says why until the backend opens that read or names the department on the room. Rows carry no `hospitalId`. Dependency for adding a room on the hospital tier: **#287**. |
| `/admin/resources` | Resources | Live (read-only) | `GET /administration/resources`, every hospital's stock (audited), filterable by `?hospitalId=`. Hospital-owned since backend #260 (D-02); managed at `/hospital-admin/resources` (list, create, patch, delete). Stock status is derived by the server and never sent. Rows carry no `hospitalId`. |
| `/admin/announcements` | Announcements | Live | `/administration/announcements`. |
| `/admin/policies` | Policies | Live | `/administration/policies`; the server owns `version`. |
| `/admin/templates` | Templates | Live | `/administration/document-templates`. The API has no template body or updated-at, so neither is shown. |
| `/admin/communications`, `/admin/communications/:conversationId` | Communication Monitoring | Live | API §9.11 oversight (`/admin/conversations`, flags). |
| `/admin/logs` | System Logs | Live | `GET /audit-events` (API §14). Also mounted for a Hospital Admin at `/hospital-admin/audit` (#120, 2026-12-12): the list and `/:eventId` are `can:logs.view` + `@HospitalScope()`, so the server returns only that hospital's events and answers another hospital's event 404; the export stays platform-tier and is not offered on either. |
| `/admin/reports` | Reports | Blocked | Re-verified 2026-12-07: `reports.controller.ts` and `analytics.controller.ts` are both `@Can('appointments.manageOwn')`, which is outside the admin ceiling (`authz-policy.ts`), and are scoped to the caller's own doctor row. Needs an administrator-level report endpoint (platform/hospital aggregates under an admin capability). Dependency: **#289** (scope decided in ADR-061 D9). The Hospital Admin workspace's `/hospital-admin/reports` is unavailable for the same reason (below). |
| `/admin/profile` | Profile | Live (read-only) | `GET /me/profile` (`account` half). `PATCH /me/profile` and photo are practitioner-only (404 for an admin), so there is no edit here; phone, password and two-factor are in My Preferences (`/admin/preferences/account`). Title, biography, sessions and devices have no API and are not shown. |
| `/admin/settings`, `/admin/settings/:panel` | Platform Settings | Live | Connects through its own panels (users, roles, permission matrix and others). |

## Hospital Admin counterparts (#120)

Recorded here because they reuse, or mirror, an `/admin` screen. The
`/hospital-admin` tree is mounted under `RequireRole role="admin"` and
`RequireAdminScope tier="hospital"`; the hospital comes from the session,
never the path. The server stays the boundary.

| Route | Section | Status | API / permissions / blocker |
| --- | --- | --- | --- |
| `/hospital-admin/appointments` | Appointments | Live (2026-12-15) | `AppointmentOversightSection`, unchanged, over `/admin/appointments` (`@HospitalScope()`: the server confines every row to the admin's hospital). The route and its sidebar entry require **`appointments.reassign`**, the class capability of `admin-appointment.controller.ts`; a direct visit without it renders 403. Operations, each gated on its own: **view, filter, summary** need `appointments.reassign` (the route guard); **nudge** a pending request: `appointments.reassign` (class `@Can`), shown only on rows a nudge applies to; **reassign**: `appointments.reassign` **and** the doctor roster (`GET /doctors`, `doctors.manage`, platform-tier). When the roster is refused (403) the book still loads, with no reassign action and no doctor filter, and a `?doctor=` link is ignored. **Cancel administratively**: `appointments.cancelAdministratively` on screen; the server requires it together with `appointments.reassign` (a method `@Can` narrows the class's). Closed appointments offer no intervention. Patient identifiers render through the ADM-10 gate (`AdminPhiAccessProvider`, as on reception's mount); the live adapter receives none today. Tests: `app/router/hospital-appointments-reports.routes.test.tsx`, `appointments/AppointmentOversightSection.test.tsx`, `appointments/live-oversight.test.tsx`. |
| `/hospital-admin/reports` | Reports | Blocked | Shows an explicit unavailable state, calls no API, and renders no figures. Every `/reports` route is `@Can('appointments.manageOwn')` and scoped to the caller's own doctor row; no hospital-scoped administrator report contract exists. No capability beyond the workspace's guards. Dependency: **#289** (ADR-061 §9 D9). |
| `/hospital-admin/rooms` (add a room) | Rooms | Blocked (add only) | List, edit, status and delete are live (see `/admin/rooms` above). Adding a room needs a department, and `GET /administration/departments` is platform-tier (a Hospital Admin gets 403); `createRoom` never sets `hospitalDepartmentId`. Dependency: **#287**. |
