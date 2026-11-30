# Clinical exposure matrix — owner review

Branch `claude/db-security-perf-completion` (working tree, uncommitted), read on 2026-11-30.
Companion to `REPORT.md` in this folder.

**No rule was changed to produce this document.** It is a read-only analysis: no source file, migration,
policy, permission, seed or client was edited, no test was run against a database, and nothing was committed.
Every statement is from reading code and migration text. Where something could not be confirmed by reading,
it says **unverified**.

---

## 0. How to read this

Every cell carries three layers of enforcement:

| Tag | Layer | Where it lives |
|---|---|---|
| **API** | HTTP guard (`@Can` / `@Roles` / `@HospitalScope` / `@Authenticated`) + service-level scope check | `backend/src/shared/authz/**`, `backend/src/modules/**` |
| **DB** | PostgreSQL Row-Level Security policies, as finally in force after all migrations | `backend/prisma/migrations/*` |
| **Client** | What the doctor/admin/staff web SPA (`frontend/`) or the Patient App (`patient-app/`) actually requests and renders | screens / HTTP services |

Values: **ALLOW**, **DENY**, **ALLOW (scoped: …)**, **NOT EXPOSED** (no endpoint serves it to that role),
**DB-ONLY** (the database would allow it but no API path does it), **API≠DB** (the layers disagree — called out in §5).

### Caveat that applies to every DB cell

RLS only binds when the application runs as the restricted runtime role **and** `DATABASE_TENANT_CONTEXT`
is on. It defaults to `false` (`backend/src/config/env.schema.ts:420`) and is required only in production
(`env.schema.ts:516-523`). In development/demo, if the app connects as the table owner, the DB column below
does not apply at all and the API layer is the only control.

---

## 1. Which roles actually exist

| Owner's term | Code in the repository | Evidence |
|---|---|---|
| Patient | role `patient` (no matrix column, zero capabilities) | `backend/prisma/seed/permissions.ts:219`; tenant scope `patient` in `backend/src/shared/authz/tenant-context.resolver.ts:52-55` |
| Doctor | role `doctor` | `backend/src/shared/authz/permission-catalogue.ts:31`, bundle `:254` |
| Reception staff | role **`reception`** (there is no `receptionist`/`staff` *role code*; `RECEPTIONIST` exists only as the `staff_role` enum value in `backend/prisma/schema/01-enums.prisma:665-672`) | `permission-catalogue.ts:31`, bundle `:266`; staff tenant scope `tenant-context.resolver.ts:25,62-72` |
| Hospital administrator | role `admin` **with exactly one active hospital `admin` assignment** (scope kind `hospital`) | `backend/src/shared/authz/admin-scope.service.ts:6-8,34-36` |
| Platform administrator | role `admin` **with an active `platform_admin_grants` row** (scope kind `platform`) | `admin-scope.service.ts:6,34` |

Other roles that exist but are outside this matrix: `laboratory`, `pharmacy` (matrix columns), `nurse`
(seeded, no matrix column, `seed/permissions.ts:217`). An `admin` with no resolvable scope is refused every
administrative route (`authorization.guard.ts:157-158`).

Seeded capability bundles (`permission-catalogue.ts:235-275`) relevant to clinical data:

| Capability | admin | doctor | reception | Lock |
|---|---|---|---|---|
| `patients.view` | yes | yes | yes | — |
| `patients.revealIdentity` | yes | yes | — | — |
| `records.view` | — | yes | — | none (an administrator *could* grant it to admin/reception in the matrix editor) |
| `records.edit` | — | yes | — | locked OFF for reception/laboratory/pharmacy (`:132-136`); **not** locked for admin |
| `prescriptions.create` | — | yes | — | locked OFF for reception/laboratory/pharmacy (`:138-142`); **not** locked for admin |
| `labs.review` | — | yes | — | none |
| `appointments.manageOwn` | — | yes | yes | — |
| `appointments.reassign` | yes | — | yes | — |

**The capability is not the decisive control for clinical data.** Every clinical read/write resolves
the patient through `PatientScopeService.canReach/reachAt`, which answers *no* for every role except
`doctor` (`backend/src/shared/authz/patient-scope.service.ts:79-90,164-172`). So even if the matrix
editor granted `records.view` to `admin` or `reception`, the service would still answer 404.

### What "a doctor's reach" means today

`reachAt` (`backend/src/shared/authz/prisma-patient-assignment.repository.ts:83-96`): the doctor's single
clinical hospital (active employment at an ACTIVE hospital, verified, ACTIVE/VACATION practice; two such
employments = ambiguous = no reach, `:49-80`) **and** the patient has a `hospital_medical_records` row at that
hospital. It is **hospital-wide, not assignment-based** — any qualifying doctor at hospital A reaches any
patient registered at hospital A, despite the file header still describing `patient_doctor_assignments`.

---

## 2. How the database layer treats roles (read this before the matrix)

The RLS policies know **scopes**, not roles (`20261124130000_rls_enforcement/migration.sql:18-35`):

| Role | Tenant scope sent to the DB | Source |
|---|---|---|
| Patient (linked) | `patient` (+ `patient_id`) | `tenant-context.resolver.ts:52-55` |
| Patient (not yet linked) | `self` (no tenant; every tenant policy fails closed) | `:39-41` |
| Doctor in clinical standing | `hospital` (+ `hospital_id`) | `:56-61` |
| Reception (active affiliation) | `hospital` (+ `hospital_id`) | `:62-72` |
| Hospital admin | `hospital` (+ `hospital_id`) | `:46-50` |
| Platform admin | `platform` | `:46-49` |

Consequence: **at the DB layer a doctor, a receptionist and a hospital admin of the same hospital are
indistinguishable.** All three get the same `clinical_visible` / `clinical_writable` answer for every
clinical table. The separation between them is enforced only by the API layer.

Policies in force on the clinical tables (after every later migration):

1. **Permissive, per root clinical table** (`appointments, lab_orders, medical_records, prescriptions,
   patient_allergies, patient_medications, patient_notes, patient_clinical_alerts, patient_documents,
   patient_medical_history, patient_studies, patient_vital_signs, hospital_medical_records, …`)
   — `rls_enforcement:143-161`:
   - SELECT: `clinical_visible(hospital_id, patient_id)` = system → all; `hospital` → own hospital **or**
     `has_controlled_access(patient, hospital)`; `patient` → own `patient_id`; `platform`/other → none
     (`:105-114`).
   - INSERT/UPDATE/DELETE: `clinical_writable` = system; `hospital` → own hospital only (controlled access
     is read-only); `patient` → own rows (`:118-126`).
   - `has_controlled_access` (`:82-102`): an ACTIVE, in-window, unrevoked `exceptional_access_grants` row
     **or** an APPROVED, unexpired, unrevoked `information_requests` row, *held by `app.user_id`*, for that
     patient at that hospital. It does **not** check role and does **not** check data category.
2. **Permissive, children** (`record_notes, record_allergies, record_medications, lab_results,
   prescription_notes, appointment_events, …`) — visible/writable exactly when the parent row is visible
   (`rls_enforcement:184-208`).
3. **RESTRICTIVE child write guards** — a child write also requires the parent to be *writable*, so
   controlled (cross-hospital) access is read-only on children too
   (`20261128100000_rls_write_guards/migration.sql:25-52`).
4. **RESTRICTIVE patient deny** — `scope <> 'patient'` for ALL commands on `medical_records`, every `record_*`
   child, `lab_results`, `lab_specimens`, `lab_attachments`, `lab_timeline_events`, `prescriptions` and every
   `prescription_*` child, `patient_notes`, `patient_allergies`, `patient_medications`,
   `patient_clinical_alerts`, `patient_documents`, `patient_studies`, `patient_vital_signs`,
   `patient_medical_history`, `hospital_medical_record_conditions`, `patient_doctor_assignments`,
   `queue_entries`, `waiting_room_entries` (`rls_write_guards:116-134`).
5. **RESTRICTIVE patient read-only** — patient may still SELECT its own `lab_orders`,
   `hospital_medical_records`, `patients`, `patient_insurance`, `patient_chronic_conditions`, but never
   INSERT/UPDATE/DELETE them (`rls_write_guards:139-154`); patient may UPDATE but not DELETE `appointments`
   (`:157-158`).
6. **RESTRICTIVE no hard delete** — `DELETE USING (false)` for every non-owner scope on `medical_records,
   lab_orders, lab_results, prescriptions, appointments, hospital_medical_records, patients, record_versions,
   appointment_events, lab_timeline_events, prescription_history_entries, prescription_timeline_events,
   record_timeline_events` (`20261128110100_clinical_hard_delete_guard/migration.sql:37-51`).
   **Not** covered: `patient_notes, patient_allergies, patient_medications, record_notes, record_allergies,
   record_medications, prescription_notes` — those remain hard-deletable at the DB by the own-hospital scope
   (DB-ONLY; the API never hard-deletes them — allergies are soft-removed, `patient.controller.ts:225-226`).
7. **RESTRICTIVE signed context** — every RLS table additionally requires a verified HMAC-signed context
   (`20261128190000_signed_tenant_context/migration.sql:185-187`); `20261128191000` and `20261128192000`
   rewrote the policies for per-statement evaluation and per-read verification **without changing their
   branches** (`20261128191000_rls_policies_initplan/migration.sql:13-30` states and hash-guards this).
8. **Files** — a patient never reads a clinical file (`patient_document`, `record_attachment`,
   `lab_attachment`, or any file linked from those tables) whatever other term would admit it
   (`20261127120000_r02_patient_clinical_files_deny/migration.sql:36-49,83-94`).

---

## 3. The matrix

Abbreviations: **HA** = hospital admin, **PA** = platform admin, **own hosp.** = the caller's hospital.
"Published / unpublished" — the platform has **no patient-release concept** (ADR-031, §6). For clinicians
"unpublished" here means draft records, unsigned notes, and lab results not yet reviewed.

### 3.1 Patient

| Data class | READ | WRITE | Cross-hospital |
|---|---|---|---|
| Published clinical data (final records, visit summaries) | **NOT EXPOSED.** API: no patient route to `/medical-records`; the doctor routes need `records.view` (`record.controller.ts:77`), which a patient lacks. DB: DENY (`rls_write_guards:116-134`). Client: Patient App has no record screen (`patient-app/src/features/health/model/types.ts:1-23`). | **DENY** (API: no route; DB: deny policy) | n/a |
| Unpublished clinical data | **NOT EXPOSED** / DB DENY, as above | **DENY** | n/a |
| Internal doctor notes — `patient_notes`, `record_notes`, `prescription_notes` | **NOT EXPOSED** / DB DENY (`rls_write_guards:116-134`) | **DENY** | n/a |
| Appointment `notes` (one column, `appointments.notes`) | **ALLOW (API, DB, Client).** API: `GET /me/appointments/:id` returns `notes: row.notes` (`backend/src/modules/appointments/services/patient-appointment.service.ts:196-205`, selected at `repositories/patient-appointment.repository.ts:115`). DB: `appointments` is readable by the patient for own rows (`rls_enforcement:105-114`; not in the deny list). Client: rendered under "Notes" (`patient-app/src/features/appointments/screens/AppointmentDetailScreen.tsx:152-158`). **The same column is written by the doctor when booking (`appointment.service.ts:216`, ≤2000 chars, `dto/appointment.schema.ts:98`) and by the patient when self-booking (`patient-booking.service.ts:191`). See open question Q1.** | Patient-authored text at booking only (`patient-appointment.schema.ts:81`); DB permits UPDATE of own appointment row (`rls_write_guards:157-158` forbids only DELETE) — no API route edits `notes` after booking (unverified beyond reading the patient controllers). | Own appointments at every hospital (API lists by patient, not hospital) |
| Allergies / medications — `patient_allergies`, `patient_medications`, `record_allergies`, `record_medications` | **NOT EXPOSED** / DB DENY | **DENY** | n/a |
| Laboratory — `lab_orders` | **ALLOW (status only).** API: `GET /me/lab-orders` (`patient-lab-status.controller.ts:22-28`), patient-only (`patient-lab-status.service.ts:46`), projects `testName`, category, specimen type, 4-value status, dates, hospital name, and a fixed `results: { available: false, reason: 'release_policy_pending' }` (`:76-89`). DB: **ALLOW whole row** (own `lab_orders` incl. `clinical_indication`, `has_critical_result`, reviewer) — read-only (`rls_write_guards:139-154`). **API≠DB** (API projects; DB would return the full row). Client: `GET /me/lab-orders` with a `.strict()` schema that rejects any result field (`patient-app/src/api/endpoints/patient-info.ts:1-56`). Patient AI context also receives the status-only projection (`backend/src/modules/ai/services/patient-ai-context.service.ts:137-146`). | **DENY** (API none; DB read-only) | All own orders across hospitals |
| Laboratory — `lab_results` | **NOT EXPOSED.** DB DENY. Depends on **ADR-031 (PROPOSED)**. | **DENY** | n/a |
| Prescriptions | **NOT EXPOSED** / DB DENY. Depends on ADR-031. | **DENY** | n/a |
| Clinical files (documents, record/lab attachments) | **DENY** at DB (R-02, `20261127120000…:36-94`); no API route | **DENY** | n/a |
| `bloodType` (on `patients`) | **ALLOW.** API: `/me/profile` returns `bloodType` (`backend/src/modules/users/services/self-profile.service.ts:369`); DB: `patients` own row readable. Client: profile edit screen labels it (`patient-app/src/features/profile/screens/EditProfileScreen.tsx:39`). See Q2. | Whether the patient may change it via `/me/profile` — **unverified** (DB forbids patient UPDATE of `patients`, `rls_write_guards:139-154`, so a patient-scope write would be refused at DB if attempted). | n/a |

### 3.2 Doctor (in clinical standing, one clinical hospital)

| Data class | READ | WRITE | Cross-hospital |
|---|---|---|---|
| Published clinical data (medical records) | **ALLOW (own hosp., hospital-wide).** API: `@Can('records.view')` (`record.controller.ts:77`); detail by `careScope(hospitalId)` = record's hospital = doctor's hospital and patient has an HMR there (`record.repository.ts:348-353,990-992`). The *list* is narrower — the doctor's own worklist (`record.repository.ts:1000-1002`, `record.service.ts:123-129`). DB: ALLOW own hospital. Client: doctor web `features/doctor/medical-records/http/http-record-service.ts:314,327`. | **ALLOW (own hosp.).** `records.edit` (`record.controller.ts:145-208`) + reach (`record.service.ts:235`); optimistic concurrency (D-04). DB: `clinical_writable` own hospital. No hard delete (DB guard). | Normal routes: **DENY** — reach is own hospital only. Exceptional/info-request: see §4. |
| Unpublished clinical data (draft records; unreviewed lab results) | **ALLOW.** `careScope` has no status or author clause (`record.repository.ts:990-992`), so a draft by another doctor at the same hospital is readable by detail id (by reading; **unverified** by test). Lab order detail is hospital-wide (`lab-order.repository.ts:211-215`) and includes results before review. | ALLOW (own hosp.) — record status machine (`POST …/status`) and lab result entry `POST /lab-orders/:id/results` (`lab-order.controller.ts:171`) | as above |
| Internal notes — `patient_notes` | **ALLOW (own hosp.).** `GET /patients/:id/notes` (`patient-tabs.controller.ts:164-165`), filtered `{patientId, hospitalId}` with **no signed/author filter** (`patient-tabs.repository.ts:155,340-351`) — unsigned notes of colleagues visible. DB ALLOW. Client: doctor web `patients/http/http-profile-service.ts:291`. | ALLOW (own hosp.): create/edit/sign (`patient-tabs.controller.ts:174-196`). DB: own hospital; **hard DELETE not guarded** (DB-ONLY, no API delete). | Normal routes DENY. Under a grant: DB ALLOW (not category-limited), API NOT EXPOSED (no `notes` category). **API≠DB.** |
| Internal notes — `record_notes` | **ALLOW (own hosp.)** inside record detail (`record.repository.ts:129-141`, signed and unsigned) | ALLOW (`record.controller.ts:179-196`) | as `patient_notes` |
| Internal notes — `prescription_notes` | **ALLOW, own prescriptions only.** Prescription reads are scoped to `prescribingDoctorId = caller` at the practising hospital (`prescription.repository.ts:433-437,441-445`; `prescription.service.ts:434-443,722-729`). | ALLOW (`prescription.controller.ts:212`), own prescriptions | as `patient_notes` |
| Appointment staff `notes` | **ALLOW, own appointments.** Doctor book is scoped by `doctorId` (`appointment.service.ts:1-11,724-729`). | Set at booking (`appointment.service.ts:216`) | n/a |
| Allergies — `patient_allergies` | **ALLOW (own hosp. rows only).** `GET /patients/:id/allergies` (`patient.controller.ts:196-203`) → `requireReachable` → `atHospital()` filters allergies to the doctor's hospital (`patient.service.ts:511-517,717-734,991-997`). An allergy recorded at another hospital is **not** shown on the chart. DB ALLOW own hosp. | ALLOW: add/update/soft-remove (`patient.controller.ts:205-230`), stamped with the doctor's hospital. | Normal routes DENY. Under an EXCEPTIONAL/EMERGENCY grant or approved information request with category `allergies`: ALLOW read via `GET /exceptional-access/:id/data` / `/information-requests/:id/shared` (`controlled-access.repository.ts:290-294`: allergen, reaction, recordedAt — no severity). See Q3. |
| Medications — `patient_medications` | **ALLOW (own hosp.).** `GET /patients/:id/medications` (`patient-tabs.controller.ts:228-229`; `patient-tabs.service.ts:386-394`) | Indirect only — created by prescribing (`prescription.repository.ts:321`); no direct write route | Normal DENY. **No `medications` category exists** in controlled access (`dto/controlled-access.schema.ts:4`); the `prescriptions` category is the nearest. DB would allow under a grant (**API≠DB**). |
| `record_allergies`, `record_medications` | ALLOW inside record detail (`record.repository.ts:109-127`) | ALLOW via record edit (`record.repository.ts:1118-1147`) and prescribing (`prescription.repository.ts:350`) | as records |
| Laboratory — `lab_orders`, `lab_results` | **ALLOW.** `@Can('labs.review')` (`lab-order.controller.ts:86`). List = the ordering doctor's own worklist (`lab-order.service.ts:139-147,166`); detail = any order at own hospital (`lab-order.service.ts:424`, `lab-order.repository.ts:211-215`). Patient lab tab and trends via reach (`patient-lab.service.ts:72`, `lab-trend.service.ts:60`). Client: `features/doctor/labs/http/http-lab-service.ts:353-437`. | ALLOW: order, transition, enter results, review, attach (`lab-order.controller.ts:130-204`); DB status-machine triggers (`20261128143000_lab_record_transition_triggers`). No hard delete. | Normal DENY. Category `labs` under a grant returns order status/dates/`hasCriticalResult` only — **no result values** (`controlled-access.repository.ts:276-282`). DB under a grant would allow `lab_results` (**API≠DB**). |
| Prescriptions | **ALLOW, own prescriptions** (as above) | ALLOW: create/sign/renew/discontinue/cancel/delete(soft) (`prescription.controller.ts:82-212`); idempotent (D-06) | Normal DENY. Category `prescriptions` under a grant: status, strength, dosage, frequency, dates (`controlled-access.repository.ts:283-289`). |

### 3.3 Reception (`reception`, hospital scope via active staff affiliation)

| Data class | READ | WRITE | Cross-hospital |
|---|---|---|---|
| Published / unpublished clinical data | **API: DENY** — no `records.view`/`labs.review` and `PatientScopeService` refuses non-doctors (`patient-scope.service.ts:79-90`). **DB: ALLOW (own hosp.)** — hospital scope = `clinical_visible` true for every own-hospital row. **API≠DB.** Client: reception web has no clinical screen (`frontend/src/app/router/index.tsx:262-311`). | API: DENY (`records.edit` locked off, `permission-catalogue.ts:132-136`). DB: ALLOW own hosp. (`clinical_writable`). **API≠DB.** | API: not eligible for exceptional access or information requests (`controlled-access.service.ts:433-445,470-487`). DB: `has_controlled_access` keys on `app.user_id`; reception cannot obtain a grant through the API, so moot. |
| Internal notes (`patient_notes`, `record_notes`, `prescription_notes`) | **API: DENY** (`/patients/:id/notes` → `requireReachable` → 404, `patient-tabs.service.ts:576-595`). **DB: ALLOW own hosp. (API≠DB).** | API DENY / DB ALLOW (**API≠DB**) | — |
| Appointment staff `notes` | **API: NOT EXPOSED.** Reception reaches `/admin/appointments` (holds `appointments.reassign`, `admin-appointment.controller.ts:70-71`) whose row has no `notes`/`reason` (`appointment-projection.ts:128-160`). The doctor book (`/appointments`, `appointments.manageOwn`) requires a doctor row (`appointment.service.ts:724-729`) — **unverified** whether reception receives 4xx or an empty list. DB: ALLOW own hosp. | API: reassign / (no administrative cancel — reception lacks `appointments.cancelAdministratively`) | — |
| Allergies / medications | **API DENY** / **DB ALLOW own hosp. (API≠DB)** | API DENY / DB ALLOW (**API≠DB**) | — |
| Laboratory | **API DENY** (`labs.review` absent; non-doctor has no worklist, `lab-order.service.ts:436-444`). DB ALLOW own hosp. (**API≠DB**). | same | — |
| Prescriptions | **API DENY** (`prescriptions.create` locked off). DB ALLOW (**API≠DB**). | same | — |
| What reception *does* see | Masked patient directory (`GET /patients`, `patient.service.ts:229-247,676-689`; client `frontend/src/features/staff/directory/masked-directory.ts:73`); queue (`patientName`, visit **`reason`**, priority — `administration/repositories/operations.repository.ts:22-34`) and waiting room (`administration.controller.ts:286-330`). | Queue/waiting-room actions | — |

### 3.4 Hospital administrator (`admin`, scope `hospital`)

| Data class | READ | WRITE | Cross-hospital |
|---|---|---|---|
| Published / unpublished clinical data | **API: DENY on all chart routes.** Routes without `@HospitalScope()` (allergies, notes, medications, records, labs, prescriptions) are refused to a Hospital Admin by the guard (`authorization.guard.ts:150-159`); routes with it (`/patients`, `/patients/:id`) return the **masked** projection (`patient.service.ts:240-247`); `/patients/:id/profile` is `@HospitalScope()` but goes through `requireReachable` → 404 (`patient.service.ts:324-325,717-726`). **DB: ALLOW own hosp. (API≠DB).** Client: the admin "Patients" section is a **mock** of account data only (`frontend/src/features/admin/patients/api/patients.api.ts:1-19`, `PatientTabs.tsx` header). | **API DENY**; **DB ALLOW own hosp. (API≠DB)** | **Exceptional access (own hospital only):** an HA may *request* an EXCEPTIONAL grant for a patient of its **own** hospital (`controlled-access.service.ts:433-445`); EMERGENCY is forbidden to admins (`:140-142`). Once approved by a **different** HA of the same hospital (`:408-426,452-456`), `readUnderGrant` does **not** check role (`:248-277`), so the HA reads the granted categories (identity incl. `bloodType`, records summary incl. `chiefComplaint`, lab status + `hasCriticalResult`, prescriptions, allergies — `controlled-access.repository.ts:261-296`). DB agrees (own hospital is visible anyway). See Q5. **Information requests:** an HA may *request* (`:470-487`) but **cannot read** — reader must be a doctor (`:390-392`); DB `has_controlled_access` would admit the requester (**API≠DB**, API stricter). |
| Internal notes | API DENY / DB ALLOW own hosp. (**API≠DB**) | API DENY / DB ALLOW (**API≠DB**) | no notes category |
| Appointment staff `notes` | **NOT EXPOSED** — oversight row has no notes/reason (`appointment-projection.ts:128-160`) | reassign, administrative cancel, nudge (`admin-appointment.controller.ts:95-118`) | own hospital (`appointment-oversight.service.ts:105-108`) |
| Allergies / medications, labs, prescriptions | API DENY / DB ALLOW own hosp. (**API≠DB**); reachable only through an approved exceptional grant as above | API DENY / DB ALLOW (**API≠DB**) | as above |
| Record issue reports (free-text descriptions about records) | `GET /admin/record-issues` is `@Roles('admin')` **without** `@HospitalScope()` (`admin-record-issue.controller.ts:27-28`) → the guard refuses a Hospital Admin, while the service refuses anyone *without* hospital scope (`record-issue.service.ts:111-115`). By reading, **no caller can reach it** (unverified by test; reported, not fixed). | same | — |
| Approver role | Approves/rejects/revokes exceptional grants and information requests **for its own hospital**; reviews emergency overrides (`controlled-access.service.ts:211-246,408-426`). Grant and request rows visible to its hospital at DB (`rls_enforcement:270-288`). | — | — |

### 3.5 Platform administrator (`admin`, scope `platform`)

| Data class | READ | WRITE | Cross-hospital |
|---|---|---|---|
| All clinical data classes | **API: DENY.** Chart routes: guard admits (no `@HospitalScope` needed for platform), but `PatientScopeService` answers 404 for non-doctors. `/patients` directory returns nothing — `directoryOf` is `null` for a Platform Admin (`patient.service.ts:676-689`). **DB: DENY** — `clinical_visible` has no `platform` branch (`rls_enforcement:105-114`) and `patients_read` excludes platform (`:228-232`, as amended by `20261124140000`). API and DB agree. Client: no clinical screen in the admin area. | **API DENY / DB DENY** | **Exceptional access:** a PA *is eligible to request* an EXCEPTIONAL grant for **any** hospital (`controlled-access.service.ts:438-440`); approval must come from that hospital's HA (`:452-456`). After approval `readUnderGrant` does not block the PA, **but the read runs under `platform` scope, where `clinical_visible` and `patients_read` match nothing** — so by reading the policies it returns empty lists / `null` identity. **API allows, DB denies (API≠DB)** — unverified by test. Information requests: PA may request (`:470-487`), cannot read (doctor-only, `:390-392`). |
| Identity reveal | `POST /patients/:id/reveal` (`patients.revealIdentity`, not `@HospitalScope`) is reachable by a PA at the guard; the service only scope-checks doctors (`patient.service.ts:291-294`). Whether the DB returns the row under `platform` scope — **unverified** (identity, not clinical; noted for completeness). | — | — |

---

## 4. Cross-hospital access in one place

| Path | Who may request | Approver | Active | What is readable (API) | What the DB would allow | Write |
|---|---|---|---|---|---|---|
| **EMERGENCY** (break-glass) | Doctor in clinical standing only (`controlled-access.service.ts:140-142,433-437`); re-auth with password; ≤24 h | none up front; HA of target hospital notified and reviews afterwards (`:188-197,228-246`) | immediately | Requested categories only, from `identity, records, labs, prescriptions, allergies`, rows stamped with that hospital, ≤100 rows, fixed projections (`controlled-access.repository.ts:261-296`). **No notes, no medications, no lab values, no record body.** Audited per read (`:268-275`). | Every clinical table and child of that patient **at that hospital** (`has_controlled_access`, not category-limited, not role-limited) | **DENY** at API (no write path) and DB (`clinical_writable` + child guards, `rls_write_guards:25-52`) |
| **EXCEPTIONAL** | Doctor in standing; HA (own hospital only); PA (any hospital) (`:433-445`) | target hospital's HA, never the requester, never a PA (`:408-426,452-456`); DB check (`20261128142000_validate_exceptional_access_approver`) | after approval | as above; reader must be the requester (`:251`) | as above, **only if the reader is in `hospital` scope** (a PA reads nothing) | DENY |
| **Information request** | Doctor in standing; HA; PA (`:470-487`) | owning hospital's HA (`:458-468`) | until `share_expires_at` (≤30 days) | approved items only; **reader must be a doctor in standing** (`:390-392`) | requester in `hospital` scope, all clinical rows of the patient at that hospital | DENY |
| Normal chart routes | — | — | — | **Own hospital only** (`reachAt`) | own hospital | own hospital |

Client visibility: **no web or Patient App screen calls `/exceptional-access` or `/information-requests`**
(searched `frontend/src` and `patient-app/src`). Cross-hospital access is API-only today.

---

## 5. Where the API and DB layers differ

| # | Difference | Direction | Risk note |
|---|---|---|---|
| D1 | Reception and Hospital Admin: DB allows read **and write** of every own-hospital clinical row (notes, allergies, medications, labs, prescriptions, records); API denies | DB looser | The DB cannot tell doctor, receptionist and HA apart (§2). A bug in a non-clinical service running under hospital scope would not be stopped by RLS. |
| D2 | Under any live grant/information request the DB exposes **all** clinical tables of that patient at that hospital (incl. `patient_notes`, `record_notes`, `lab_results`, `patient_medications`); the API exposes only the named categories through fixed projections | DB looser | Category limitation is API-only. |
| D3 | Information request read by an HA requester: DB would allow; API requires a doctor | DB looser | — |
| D4 | Platform Admin with an approved EXCEPTIONAL grant: API allows the read; DB returns nothing under `platform` scope | API looser, DB stops it | Behaviour is "succeeds with empty data" — confusing rather than unsafe. Unverified by test. |
| D5 | Patient `lab_orders`: DB returns the whole own row (incl. `clinical_indication`, `has_critical_result`); API projects status only | DB looser | Mitigated by the Patient App's `.strict()` schema; still DB-level exposure if a patient-scope route ever selected more. |
| D6 | Patient may UPDATE its own `appointments` row at DB (needed for cancel); API exposes only cancel/reschedule-request actions | DB looser | Column-level limits are API-only. |
| D7 | Hard DELETE of `patient_notes`, `patient_allergies`, `patient_medications`, `record_notes`, `record_allergies`, `record_medications`, `prescription_notes` is allowed by DB for the own-hospital scope; API never hard-deletes | DB looser | Outside the H2 guard list (`clinical_hard_delete_guard:37-51`). |
| D8 | Matrix editor can grant `records.view`/`labs.review` (and for admin also `records.edit`/`prescriptions.create`) to non-doctors; `PatientScopeService` would still deny | API layers disagree internally, safe direction | A permission editor would show a capability that has no effect. |

---

## 6. Behaviour that depends on a still-PROPOSED decision

| Decision | Status | What it currently holds back |
|---|---|---|
| **ADR-031 — Results release policy** (`docs/DECISIONS.md:2616-2620`) | **PROPOSED** | Every patient-readable clinical route: records, visit summaries, lab results, prescriptions. Today: patient sees lab *status* only (`results: { available: false, reason: 'release_policy_pending' }`), and the DB denies all clinical tables to patient scope (`rls_write_guards:106-115` cites ADR-031). There is no "released" column anywhere; `lab_orders.reviewed_at` is a clinician read-receipt, not a release gate (`DECISIONS.md:2631-2633`). ADR-050 (accepted) defines the status-only layer. |
| **ADR-033 — Patient appointment actions** (`docs/DECISIONS.md:2769-2775`) | **PROPOSED; Q1/Q2 answered by ADR-049 (accepted); Q3/Q4 open** (`DECISIONS.md:59,5063-5064`) | No patient response to a clinic proposal (Q3); no cut-off window beyond "before start" (Q4). Read of `GET /me/appointments/:id` (incl. `notes`) is explicitly *not* blocked by ADR-033. |
| D-08 patient access grants | DB layer only; **no backend code uses `patient_access_grants`** (`REPORT.md` §2) | Any patient-granted sharing. |

---

## 7. Open questions for the owner (not decided here)

- **Q1 — Staff `notes` in the patient's appointment detail.** `appointments.notes` is one column written by
  the doctor at booking (≤2000 chars) and by the patient at self-booking (≤1000), and returned verbatim to the
  patient app. Should a staff-written appointment note be visible to the patient, be split into a patient note
  and an internal note, or be hidden?
- **Q2 — `bloodType`.** Returned to the patient on `/me/profile` and to Exceptional-access readers under the
  `identity` category. Is blood type "identity/demographic" or "clinical data" for release purposes (ADR-031)?
  May the patient edit it?
- **Q3 — `testName` in the patient lab-status list.** The test name alone can be sensitive (e.g. a specific
  infection or genetic test). Is showing the name before results are released acceptable?
- **Q4 — Allergies across hospitals.** A doctor at hospital B sees only hospital B's allergies on the chart;
  hospital A's allergies reach them only through an `allergies`-category break-glass/exceptional grant or an
  approved information request, and that projection omits **severity**. Should allergies (a safety strip) be
  shared across hospitals by default, and should the grant projection include severity?
- **Q5 — Hospital Admin reading clinical summaries via EXCEPTIONAL access to its own hospital.** The service
  allows it after a second HA approves. Is an administrator ever meant to read records/labs/prescriptions/
  allergies, even under dual control? And should a Platform Admin be eligible to request at all, given the DB
  will return nothing?
- **Q6 — Reception and clinical notes.** API forbids; DB permits own-hospital read/write for every hospital-
  scope caller. Should the database distinguish clinical from non-clinical staff (e.g. a role/clinical flag in
  the signed context), or is API-only separation accepted?
- **Q7 — Unsigned notes and draft records of colleagues.** Any doctor at the hospital can read another
  doctor's unsigned `patient_notes` / `record_notes` and draft records. Intended?
- **Q8 — Reach is hospital-wide, not care-relationship-based.** Every doctor at hospital A reaches every
  patient with an HMR at A. Is that the accepted v1 rule (ADR-022 described an assignment-based control)?
- **Q9 — Visit `reason` in the reception queue.** Reception sees `patientName` + `reason`. Is the visit reason
  acceptable for front-desk staff?
- **Q10 — Hard deletes outside the H2 list** (D7). Extend the `_no_hard_delete` guard to notes/allergies/
  medications children?
- **Q11 — `/admin/record-issues` is unreachable** for both admin tiers by reading the guard and service
  together. Which tier should own it?

---

## 8. Method and limits

- Read: `backend/src/shared/authz/**`, the controllers and services of `patients`, `medical-records`, `labs`,
  `pharmacy`, `appointments`, `controlled-access`, `administration`, `ai` (patient context), `users`
  (self profile); migrations listed in §2; `frontend/src/app/router/index.tsx`, `features/admin/patients`,
  `features/staff/directory`, `features/doctor/*/http`; `patient-app/src/api/endpoints`, `features/health`,
  `features/appointments`, `features/profile`; `docs/DECISIONS.md` (ADR-031, -033, -049, -050).
- Not done: no query was executed, no test run, no database touched. Statements marked "by reading" or
  "unverified" have not been confirmed by execution.
- Not covered in depth: `laboratory`, `pharmacy`, `nurse` roles (note: `laboratory` holds `records.view` and
  `labs.review`, but `PatientScopeService` and the doctor-only worklists refuse non-doctors, so by reading the
  laboratory role cannot reach orders or enter results through the API — unverified, and outside this matrix).
- **No rule, policy, permission, migration, seed or client code was changed.**
