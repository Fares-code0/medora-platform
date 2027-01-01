# Clinical exposure matrix — role × data class (ADR-054)

Linked from `docs/adr/ADR-054-clinical-exposure-boundaries.md`. Verified against the code of branch `claude/clinical-exposure-boundaries` (2026-12-06). API/application layer only; database-level role gating belongs to ADR-053.

**Governing rule (owner-approved):** working for a hospital never by itself grants clinical access. Access needs an authorised role, the correct hospital context, a valid resource/care relationship, and minimum necessary data.

Legend — **C** compliant today · **C\*** compliant, pinned by a new test · **FIXED** non-compliant, restricted by this change · **OPEN** needs an owner decision (restrictive behaviour kept) · **n/a** no such data or route exists.

## 1. Roles that exist

`roles.code` / platform roles: `admin` (split by scope into **Hospital Admin** = a `hospital_role_assignments` row, and **Platform Admin** = an explicit `platform_admin_grants` row), `doctor`, `reception`, `laboratory`, `pharmacy`; `nurse` exists as a role row and a `StaffRole` but has **no permission column and no capability** (`permission-matrix.ts`: "the correct behaviour for `nurse`"). `patient` is an account type reached through `/me/*`. No new role is introduced.

## 2. Care relationships that exist

| Relationship | Where | What it gates today |
|---|---|---|
| Doctor's clinical standing at a hospital | `doctor_employments` (active, verified, ACTIVE/VACATION practice, exactly one) | The hospital context for every doctor clinical read/write (`PrismaPatientAssignmentRepository.clinicalHospital`) |
| Hospital medical record | `hospital_medical_records` (patient × hospital) | **The actual reach rule**: `reachesPatient` / `reachAt` answer yes when the doctor's one clinical hospital holds a record for the patient. Not the assignment |
| Care assignment | `patient_doctor_assignments` (`primary`/`consulting`, `revoked_at`, per-hospital unique live primary, D-11) | Doctor-visible **lists** (e.g. lab worklist = own orders or live assignment). It does **not** gate opening a chart by id |
| Appointment assigned to a clinician | `appointments.doctor_id` | The doctor's own book (`GET /appointments*` requires a `doctors` row and filters by it) |
| Order placed by a clinician | `lab_orders.ordered_by`, `prescriptions.doctor_id` | Own-order list scope |
| Approved referral, nurse/clinical task assignment, care-team table | **do not exist** | Nothing (cannot be used; not invented here) |

Ending a relationship: a revoked assignment (`revoked_at`) leaves list scopes at once; it does **not** remove chart reach while the doctor is employed at the patient's hospital and the hospital record exists (§3 row D1). Explicit historical access is the dual-control EXCEPTIONAL grant (`controlled-access`), nothing else.

## 3. The matrix

| # | Role | Data class | Current behaviour (evidence) | Status | Change / decision |
|---|---|---|---|---|---|
| P1 | Patient | Own appointments, profile, insurance, lab status | `/me/*` allowlists, ADR-054 contract; another patient's id answers 404 | C\* | Pinned by `clinical-exposure-boundaries` |
| P2 | Patient | Internal doctor notes (`patient_notes`, `record_notes`, `prescription_notes`, `medical_notes`) | No `/me` route; never selected; patient-scope RLS deny | C\* | — |
| P3 | Patient | Patient-published instructions | No data and no publication flag exist | C (nothing exposed) | Not built. OPEN O1 |
| P4 | Patient | Lab results | `available:false / release_policy_pending`; no release flag exists | C | OPEN O2 (ADR-031 proposed) |
| P5 | Patient | Blood type (`/me/profile`) | `null`, and the column is not read: only a verified value may be shown, and no verification is recorded (#79, owner decision 2026-12-09) | **RESTRICTED** | Showing a verified value needs a recorded verification first |
| P6 | Patient | `appointments.reason` / `notes` / `cancelled_reason`, `appointment_events.reason` | Staff-typed text is never returned. `reason` and `notes` only when the patient wrote them; the cancellation and event reasons as the closed code, without the note | C\* | #79, ADR-061 decisions 33–35 |
| D1 | Doctor | Chart of a patient | Reach = employed at a hospital holding the patient's record; **not** limited to assigned patients. Other-hospital doctor and non-employed doctor: 404 | OPEN (partly compliant) | Not restricted: it would remove shipped access and requires the owner to define "valid relationship" among assignment / appointment / order. Cross-hospital denial pinned. OPEN O5 |
| D2 | Doctor | Appointment book | Own appointments only (`doctor_id`) | C | — |
| D3 | Doctor | Blood type default on registration | Registration requires an explicit `bloodType`; the service fell back to `O_POSITIVE` for an unrecognised value | **FIXED** | Fallback removed; unrecognised/missing value is a 422 (`documentedBloodType`). Column unchanged. OPEN O3 |
| N1 | Nurse | Any clinical route | No capability; every chart/record/lab/prescription route 403/404 | C\* | "Assigned patients/tasks only" cannot be implemented: no nurse task or care-team model exists. OPEN O6 |
| L1 | Laboratory | Lab orders | `labs.review` opens `/lab-orders`, but every order read goes through `PatientScopeService`, which answers **no** to every non-doctor, so the role sees **no** order | C (over-restrictive) | Kept. A laboratory worklist needs an owner-defined "authorised order" rule. OPEN O7 |
| L2 | Laboratory | Chart, records, prescriptions | 403/404; `GET /patients/:id` = masked directory row only | C\* | — |
| Ph1 | Pharmacy | Prescriptions | No `prescriptions.*` capability (locked off); `/prescriptions` 403 | C\* | Dispensing data model does not exist. OPEN O8 |
| R1 | Reception | Chart, records, labs, prescriptions, notes | 403/404; `GET /patients/:id` = masked directory | C\* | — |
| R2 | Reception | Visit reason in the queue (`queue_entries.reason`) | Returned verbatim by `GET /administration/queue` | **FIXED** | Column no longer selected; response key kept as `''` |
| R3 | Reception | Appointment event reasons, `appointments.notes`, visit reason | No appointment-book route for a non-doctor (404); oversight rows carry none of them | C\* | — |
| R4 | Reception | Waiting room, masked directory | No reason; MRN masked | C | — |
| HA1 | Hospital Admin | Clinical summaries, charts, records | No chart route (403/404); masked directory for own hospital only | C\* | Controlled-access EXCEPTIONAL grant needs a second approver. OPEN O9 |
| HA2 | Hospital Admin | Queue visit reason | Same as R2 | **FIXED** | — |
| PA1 | Platform Admin | Clinical summaries | No chart route; queue/waiting room refused (403); no automatic access | C\* | Same EXCEPTIONAL grant path. OPEN O9 |
| X1 | Any staff | Blood type shown unless documented | `patients.blood_type` has no column default (asserted) | C\* | — |

## 4. Blood type inventory (backend; frontend/patient-app reported, not edited)

- Schema: `patients.blood_type blood_type NOT NULL`, no default (test asserts `column_default IS NULL`). An "unknown" state is therefore **not representable**; a doctor must pick a group at registration. Making the column nullable (and every projection/DTO/client tolerant) is a migration plus client change and is OPEN O3.
- Backend assumed value removed: `patient.service.ts` `?? 'O_POSITIVE'` (unreachable behind the request schema, now an explicit 422).
- Other backend occurrences are demo/perf data only: `prisma/seed/demo.ts` (five named demo patients with explicit values), `perf/dataset/generate.ts` (random), `test/support/patient-fixture.ts` (fixture).
- Frontend (reported): `frontend/src/features/doctor/**` reads `patient.bloodType` as a required enum (patients list/profile, labs, medical-records). Doctor-facing; unaffected.
- Patient app (reported): `patient-app/src/features/profile/service.ts:50` is a **mock** service that hard-codes `value: 'O+'`; the HTTP service (`http-profile-service.ts:109`) uses the API value or `null`; `api/endpoints/profile.ts:74` accepts `null` since #79. A build from before that change refuses a profile with `null`, so it must be updated.

## 5. Client compatibility of what was removed

| Change | Clients that read it | Effect |
|---|---|---|
| Queue `reason` now `''` | `frontend/src/features/admin/sections/QueueSection.tsx:94,161,273` renders `next.reason` / `entry.reason`; `shared-domain/clinic-operations/types.ts:116,233` declare `reason: string` | Type-compatible (string kept). Renders blank; the ticket label becomes `"T — "`. Cosmetic; a client edit is optional and was not made |
| `bloodType` unrecognised value now 422 | none send an unlisted value (request schema is unchanged) | None |
