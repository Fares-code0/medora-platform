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
| `/admin` | Overview | Not connected (API exists) | `GET /administration/overview`. The demo dashboard aggregates other demo stores, so it should be wired after the sections it summarises. |
| `/admin/clinic` | Clinic | Not connected (API exists) | Built over the overview, queue and announcements stores; follows them. |
| `/admin/doctors`, `/admin/doctors/:doctorId` | Doctors | Live | Connects through its own adapter. |
| `/admin/patients`, `/admin/patients/:patientId` | Patients | Blocked | No platform-tier patient roster contract. `GET /patients` is `@HospitalScope`, and a Platform Admin holds no patient reach (OD-07). Account linking is hospital-tier and lives at `/hospital-admin/patients` (#125). |
| `/admin/appointments` | Appointment Oversight | Live | `liveSection`. |
| `/admin/jobs` | Jobs | Live | `liveSection`. |
| `/admin/queue` | Queue | Not connected (API exists) | `GET /administration/queue` is hospital-scoped and shared with reception. It needs an HTTP adapter for the shared clinic-operations store. |
| `/admin/waiting-room` | Waiting room | Not connected (API exists) | `GET /administration/waiting-room` and `POST …/call`/`…/seat`; same shared store as the queue. |
| `/admin/staff` | Staff | Not connected (API exists) | `GET /administration/staff` (paged) and its writes. Hospital staffing lists are #200. |
| `/admin/departments` | Departments | Not connected (API exists) | `/administration/departments`. Depends on staff and department ids; do it after Staff. |
| `/admin/shifts` | Shifts | Not connected (API exists) | `/administration/shifts` (no PATCH). Depends on Staff. |
| `/admin/schedule` | Schedule | Not connected (API exists) | `GET`/`PUT /administration/working-days`. The PUT replaces all seven days, so the screen needs a read-modify-write. |
| `/admin/holidays` | Holidays | Not connected (API exists). Live once the Holidays and Policies PR (branch `claude/issue-129-holidays-policies`) merges. | `GET`/`POST`/`DELETE /administration/holidays` (no PATCH, so there is no Edit live). |
| `/admin/rooms` | Rooms | Not connected (API exists) | `/administration/rooms`. Depends on departments. |
| `/admin/resources` | Resources | Not connected (API exists) | `/administration/resources`. Depends on rooms. |
| `/admin/announcements` | Announcements | Live | `/administration/announcements`. |
| `/admin/policies` | Policies | Not connected (API exists). Live once the Holidays and Policies PR (branch `claude/issue-129-holidays-policies`) merges. | `/administration/policies`; the server owns `version`. |
| `/admin/templates` | Templates | Live | `/administration/document-templates`. The API has no template body or updated-at, so neither is shown. |
| `/admin/communications`, `/admin/communications/:conversationId` | Communication Monitoring | Live | API §9.11 oversight (`/admin/conversations`, flags). |
| `/admin/logs` | System Logs | Live | `GET /audit-events` (API §14). |
| `/admin/reports` | Reports | Blocked | Every `/reports` route needs `appointments.manageOwn` and is scoped to the caller's own doctor row, so no administrator-level report exists. Needs a backend issue. |
| `/admin/profile` | Profile | Not connected (API exists) | `/me/profile` (`self-profile.controller.ts`) is the candidate; the screen's fields have not yet been checked against it. |
| `/admin/settings`, `/admin/settings/:panel` | Platform Settings | Live | Connects through its own panels (users, roles, permission matrix and others). |
