# Doctor access based on a treatment relationship

> **Proposed, not accepted.** This document authorizes no code, schema, migration, policy or route.
> It is the design contract that [ADR-047](../DECISIONS.md) rule 4 and [ADR-054](../adr/ADR-054-clinical-exposure-boundaries.md) O5 are waiting for.

| | |
|---|---|
| Date | 2026-12-23 |
| Evidence | `main` `2d33aef`. Code paths are under `backend/` |
| Approvers | Security Lead, Clinical Lead, Database Lead (section 11) |
| Related | [ADR-063](../adr/ADR-063-staff-assignment-and-access-control.md) covers staff who are not doctors |

## 1. What the owner decided

| Decision | Date |
|---|---|
| A doctor reaches only patients with whom they have a valid therapeutic relationship. Hospital employment alone is not enough (O5) | 2026-12-09 |
| Treatment-relationship access is the preferred default. Hospital membership alone must not give hospital-wide patient access | 2026-12-23 |
| Any interim broad-access exception needs explicit approval from **both** the Security Lead and the Clinical Lead, with a justification, audit and a review period | 2026-12-23 |
| Walk-in: the physician becomes responsible when the patient is assigned to and seen by them. In-app booking: when they accept it. An unaccepted booking creates no relationship (ADR-061 item 25; clinical approval still needed) | 2026-12-10 |

These replace the access rule in [DR-05](OWNER_DECISIONS.md) (2026-10-07), which says that hospital,
role and permissions are enough. The code still follows DR-05.

## 2. Where access is hospital-wide today

One rule decides it. A doctor in standing reaches a patient who has a hospital medical record at the
doctor's hospital: `clinicalReach`, `src/shared/authz/prisma-patient-assignment.repository.ts:83-96`.
It does not look at `patient_doctor_assignments`. Every row below depends on that rule or repeats it.

| Area | What it opens | Where |
|---|---|---|
| Shared check | `canReach`, `assertCanReach`, `reachAt` | `src/shared/authz/patient-scope.service.ts:87-101`, `:156-167`, `:174-184` |
| Patient detail, identity reveal | `GET /patients/:id` and the reveal action | `src/modules/patients/services/patient.service.ts:256`, `:309` |
| Profile, update, deactivate, allergies, alerts | All go through `requireReachable` | `src/modules/patients/services/patient.service.ts:771-788` |
| Chart tabs | History, contacts, notes, vitals, medications, documents, studies, appointments | `src/modules/patients/services/patient-tabs.service.ts:576-595` |
| Medical records by id | Detail, versions, export, edit, status, notes, sign, attachments | `src/modules/medical-records/repositories/record.repository.ts:1016-1018` |
| New medical record | Any reachable patient | `src/modules/medical-records/services/record.service.ts:241` |
| Lab orders by id | Detail, transitions, results, review, attachments | `src/modules/labs/repositories/lab-order.repository.ts:633-635` |
| New lab order; patient labs; trends | Any reachable patient | `src/modules/labs/services/lab-order.service.ts:237`; `src/modules/labs/services/patient-lab.service.ts:72`; `src/modules/labs/services/lab-trend.service.ts:60` |
| New prescription, safety check | Any reachable patient | `src/modules/pharmacy/services/prescription.service.ts:169`; `src/modules/pharmacy/services/safety.service.ts:96` |
| Clinical files | Files of a reachable patient | `src/modules/files/services/file-access.service.ts:179-194` |
| Assistant context | Patient context for a reachable patient | `src/modules/ai/services/ai-context.service.ts:100` |
| Patient tag on a conversation | Any reachable patient | `src/modules/messaging/services/conversation.service.ts:113` |
| New appointment by a doctor | Any reachable patient | `src/modules/appointments/services/appointment.service.ts:224` |
| Database, clinical tables | Each table's `<table>_read` policy: hospital match, or a controlled-access grant on five of them. No relationship test | Created in `prisma/migrations/20261124130000_rls_enforcement/migration.sql:140-161`; current text set by `prisma/migrations/20261206161000_controlled_access_category_rls/migration.sql:108-146` |
| Database, patients | A patient with a medical record visible to the hospital | `patients_read`, `prisma/migrations/20261124141000_rls_patient_registration_marker/migration.sql:12-18` |

Already narrower: the patient list and export, record lists, lab worklist, search, appointments,
prescriptions, dashboards and analytics return the doctor's own or assigned rows
(`src/modules/patients/repositories/patient.repository.ts:871-890`,
`src/modules/medical-records/repositories/record.repository.ts:1033-1046`,
`src/modules/labs/repositories/lab-order.repository.ts:650-668`,
`src/modules/search/repositories/search.repository.ts:92-97`).

Access between hospitals is refused today, in the API and in the database. This proposal keeps that.

## 3. Why "assignment only" would remove needed access

`patient_doctor_assignments` is not complete enough to be the only source.

| Situation | Assignment today |
|---|---|
| A doctor registers a patient | Created, as primary (`src/modules/patients/repositories/patient.repository.ts:406-419`) |
| A patient books in the app | **None.** A medical record and a pending appointment are created (`src/modules/appointments/repositories/patient-booking.repository.ts:616-645`) |
| An appointment is reassigned to another doctor | **None.** Only the appointment moves (`src/modules/appointments/repositories/appointment.repository.ts:1242-1310`) |
| A colleague is asked for an opinion | **None.** The role `consulting` exists, but no route creates it |
| Employment ends or the doctor transfers | Ended (`src/modules/hospitals/repositories/hospital-staffing.repository.ts:621-634`) |

## 4. Proposed definition

A doctor has a treatment relationship with a patient when the doctor is in standing at the hospital and
**at least one** source below is live **at that same hospital**.

| Source | Starts | Ends | Storage |
|---|---|---|---|
| **R1** Primary doctor | Registration, or assignment by an authorized person | Revoked, transferred, or employment ends | Exists |
| **R2** Accepted appointment | The appointment is accepted, or is created by staff for that doctor | Cancelled, no-show, reassigned, or a follow-up period after the visit (T2) | Derived from `appointments` |
| **R3** Open clinical work | The doctor authored a draft record, an unreviewed lab order or an active prescription for the patient | The work is signed, reviewed, finished or handed over | Derived |
| **R4** Consultation | The requesting doctor asks and the consultant accepts | The consultant finishes, the requester withdraws, or it expires | New fields |
| **R5** Cover or on-call | A named hand-over with a start and an end | The end time, or revoked | New fields. Rules are open (T4) |

These never create a relationship: employment, a medical record at the hospital, the same department, a
pending booking, a conversation, a search result, or a past relationship.

**Pending bookings.** The doctor sees only the fields needed to accept or decline. The chart opens after
acceptance.

**No self-made access.** Today a doctor may create an appointment, record or order for any reachable
patient. Under this design, creating work would need a relationship first. Otherwise R2 and R3 would let
a doctor create their own. A walk-in is assigned by reception or by another authorized person. If the
Clinical Lead finds that a doctor must be able to start care alone, that is a separate decision (T5).

**Emergencies.** This proposal adds no emergency route. The approved Emergency Override (ADR-059) is
unchanged. The Clinical Lead must confirm before release that urgent care inside one hospital still works
under R1 to R5 (T6).

## 5. Lifecycle rules

| Topic | Proposal |
|---|---|
| Create | On the server, with hospital, medical record and employment taken from stored rows. Never from the request |
| Reassign an appointment | The new doctor gains R2 and the previous doctor loses R2, in the same transaction. The primary doctor does not change |
| Change the primary doctor | End the old row and create the new one in one transaction. One live primary per hospital stays enforced (D-11) |
| Consultation | Requester, consultant, reason code and expiry are stored. The consultant's access ends with it. The requester keeps theirs |
| Historical records | While the relationship is live: the patient's full record **at that hospital**, because older entries are needed for safe care. Nothing from other hospitals |
| After it ends | The chart closes. Whether an author may still read what they wrote, and for how long, is T3 |
| Revoke | Applies on the next request. The relationship is read each time and never cached, so no sign-out is needed. Open file links last up to 60 s |
| Employment ends | All relationships at that hospital end in the same transaction, as today, and sessions end |
| Cross-hospital | Refused with 404 for reads and 422 `cross_hospital_reassignment` for reassignment (`src/modules/appointments/services/appointment-oversight.service.ts:376-382`). Exceptional Access and Emergency Override stay the only two paths |

## 6. Enforcement

| Layer | Proposal |
|---|---|
| API | Change `clinicalReach` once, so every service in section 2 follows. Replace the repeated hospital-only filters for records and lab orders with the same rule. A refusal stays 404 and writes `patient_scope.denied` |
| Database | A new migration adds a **restrictive** policy to each clinical table: a doctor's read also needs a live relationship, or the controlled-access grant that applies today. This is how reception and administrators are already limited (`<table>_clinical_actor_read`, migration `20261206100000`). One `app_rls` helper returns the caller's related medical records, reads only the signed context and pins `search_path`. Applied migrations are not edited |
| Patients table, clinical files | The same helper limits doctors on `patients` and on clinical kinds in `files`. Reception and Hospital Admin directory access does not change |
| Writes | The same rule for insert and update. `patient_doctor_assignments` would become an access source, so its writes need their own rule before that |
| One definition | The API and the database must answer the same for the same case. A parity test compares them for every source and end state |
| Performance | The helper is evaluated once per statement, not once per row. Query plans are measured before release |
| System scope | New `runAsSystem` reads of clinical rows need review (`src/shared/database/tenant-scope-callsites.spec.ts`) |

## 7. Audit

| Event | When |
|---|---|
| `care_relationship.start`, `.end`, `.transfer` | Every stored change, in the same transaction, with source and reason code |
| `consultation.request`, `.accept`, `.finish`, `.expire` | R4 |
| `patient_scope.denied` | Exists |
| `phi.read` | Exists. Add the relationship source that allowed the read |

Events hold ids and codes only, never names or clinical text.

## 8. Interim exception

Today's hospital-wide rule stays active until the new rule is ready. Removing it now would also remove
access that booked and reassigned doctors need (section 3). Keeping it is a broad-access exception, so it
needs the approval below. **No such approval is recorded yet.**

| Field | Value |
|---|---|
| Scope | Doctors in standing, at their own hospital only. No other role |
| Justification | To be written by the approvers |
| Audit in force | `phi.read` on every successful patient read; `patient_scope.denied` on refusals |
| Review of the audit: who and how often | |
| Approved until (proposed: at most 90 days, renewed only by both leads) | |
| Security Lead: name, date | |
| Clinical Lead: name, date | |

If either lead refuses, the owner decides what is restricted first. No new route may rely on the
hospital-wide rule while the exception is open.

## 9. Rollout and compatibility

| Step | Change | Needs |
|---|---|---|
| 1 | Approve sections 4, 5 and 8 | All three leads |
| 2 | Measure. Extend the existing comparison mode (`src/shared/authz/hospital-patient-scope.shadow.ts`, off by default) to R1 to R3. It records role, result and reason, with no patient identifier | Security Lead |
| 3 | Add the assignment, reassignment and consultation actions, with their schema fields | Database Lead |
| 4 | Turn on the API rule behind a server setting, on staging, then per release | Clinical Lead sign-off on the measurement |
| 5 | Turn on the database rule in its own migration, with a rollback file | Database Lead |
| 6 | Remove the setting and the old rule, and close the exception | Security Lead |

| Risk | Handling |
|---|---|
| A doctor loses a patient they are treating | Steps 2 and 4: no switch while an unexplained difference remains |
| Existing patients have no assignment | R2 and R3 are derived from existing rows, so they need no backfill. Any assignment backfill needs evidence and owner approval |
| Tests describe the old rule | `test/dr05-resource-scope.e2e-spec.ts:169`, `test/hospital-patient-scope.e2e-spec.ts:676` and `test/lab-order-scope.e2e-spec.ts:319` must change with the rule |
| Clients meet more 404s on old links | The web app already handles 404. Lists do not change, because they are already narrower |
| A helper that looks right but is unused | No policy calls `app_rls.clinical_visible` any more. Changing it would have no effect, so the new rule must be in the policies |
| Text that contradicts the code | The header of `patient-scope.service.ts:12-23` still describes an assignment rule. Correct it with step 4 |

## 10. Acceptance criteria

1. A doctor with no live source gets 404 for every route in section 2. The answer is identical to an unknown id.
2. Each source R1 to R5 opens the chart when it starts and closes it on the next request after it ends, with the same token.
3. A pending booking opens only the approved booking fields.
4. Reassignment moves access in one transaction. A parallel request sees either the old state or the new one.
5. With a relationship at hospital A, nothing from hospital B is visible.
6. The same refusals hold by direct SQL as the **restricted runtime role** (`npm run test:e2e:runtime-role`), with the API not involved.
7. API and database agree for every source and end state.
8. Every start, end and transfer has one audit event. The change rolls back if the event cannot be written.
9. No role other than doctor gains access. Hospital Admin and Platform Admin still see no clinical content.
10. Query plans for the chart, records and lab routes are recorded and accepted.

## 11. Decisions for the leads

Approve or reject each row. Recommendations are engineering input.

| # | Item | Recommendation | Decides | Approve / Reject |
|---|---|---|---|---|
| T1 | The sources R1 to R5 and the "never" list | Approve | Clinical Lead, Security Lead | |
| T2 | Follow-up period after a completed visit (R2) | No number proposed. It is a clinical choice | Clinical Lead | |
| T3 | An author's access to their own entries after the relationship ends | Read-only, for a period the leads set | Clinical Lead, Security Lead | |
| T4 | Cover and on-call: who names the doctor, and for how long | Named person, fixed end, no department-wide cover | Clinical Lead | |
| T5 | May a doctor start care alone for a walk-in? | No. Reception or another authorized person assigns | Clinical Lead, Security Lead | |
| T6 | Urgent care inside one hospital works without a new route | Confirm before step 4 | Clinical Lead | |
| T7 | Who may assign or change the primary doctor | The current primary doctor hands over. A second route for absence needs a named role | Clinical Lead | |
| T8 | Interim exception, section 8 | Approve with an end date, or restrict now | Security Lead **and** Clinical Lead | |
| T9 | Doctors keep `patient_doctor_assignments`, with the ADR-063 lifecycle and audit rules. Staff use `staff_assignments` | Approve | Database Lead | |
| T10 | Database helper, policy change and rollback plan (section 6) | Approve the approach. Review the SQL separately | Database Lead, Security Lead | |
| T11 | Measurement before enforcement (step 2) | Approve | Security Lead | |
