# ADR-054 — Clinical exposure boundaries: the patient-visible projection contract

**Status:** Accepted in principle (owner decision 2, Clinical Exposure Matrix: *approved in principle; field-level details require validation*). Everything this ADR adds is a **guard**: no field is newly exposed to any role. Two **restrictions** were added in the second iteration (§8): the queue visit reason and the blood-type fallback. Every field whose visibility no accepted decision establishes is listed in §3 as `NEEDS OWNER CONFIRMATION` and keeps today's behaviour.
**Date:** 2026-12-05 · **Branch:** `claude/clinical-exposure-boundaries` · **Migration:** none (see §5).
**Reads:** ADR-031 (proposed), ADR-033 (proposed; Q1/Q2 answered by ADR-049), ADR-049, ADR-050, `backend/docs/PATIENT_MOBILE_API_CONTRACT.md` (§2 P2.1, §4 P4.1/P4.2), `audit-reports/2026-11-29-database-completion/CLINICAL_EXPOSURE_MATRIX.md`.
**Scope split:** database-level role gating (reception/admin versus clinical tables) belongs to ADR-053 (workstream `ghp`). This ADR owns the **API/projection layer** and the field-level publication boundary only.

## 1. Decision

1. **A patient response is an allowlist, not a view of a row.** Each patient-facing endpoint is built field by field from an explicit `select`; nothing is spread from a row. Adding a column to a table, a field to a DTO, or a column to a `select` without classifying it in `backend/test/support/patient-exposure.contract.ts` fails the build (§4).
2. **Nothing becomes patient-visible because an API happens to return it.** Visibility is established by an accepted ADR or by the patient API contract, or it is not established.
3. **Internal clinician notes never become patient-visible by default.** `patient_notes`, `record_notes`, `prescription_notes`, `patients.medical_notes`, lab `clinical_indication` / `interpretation`, and every `record_*` child have **no** patient route and are denied to the patient scope by RLS (`20261205100000_rls_write_guards`). Nothing in this ADR changes that.
4. **Patient-facing instructions require explicit publication.** No patient-instruction data exists today (ADR-050 §"Not decided here" says so). When one is introduced it must be a **new, separate** field with `published_at` / `published_by`, readable by the patient only when published. §5 records the design; it is not built.
5. **Existing data is not reinterpreted.** `appointments.notes` stays exactly where it is and keeps its current behaviour until the owner answers Q1 (§3, §6).
6. **Reception, Hospital Admin and Platform Admin responses carry no clinical fields** on any non-clinical route, enforced by test (§4.4). This is already true in code; the ADR pins it.

## 2. What exists today (verified against the code at `834a28a6`)

Role columns: **Pt** patient · **Dr** doctor · **Rc** reception · **HA** hospital admin · **PA** platform admin. "Web" = `frontend/`, "App" = `patient-app/`. API enforcement is described in the matrix `§3`; only items re-verified or added by this workstream carry fresh line references.

| Data | Pt (App) | Dr (Web) | Rc | HA | PA |
|---|---|---|---|---|---|
| **`appointments.notes`** — one column; staff write at booking (`appointment.service.ts:258`, ≤2000, `dto/appointment.schema.ts:98`), patient writes at self-booking (`patient-booking.service.ts:204`, ≤1000, `dto/patient-appointment.schema.ts:81`; stored `patient-booking.repository.ts:579`) | **Returned** on `GET /me/appointments/:id` only (`patient-appointment.service.ts:218`, selected in `DETAIL_SELECT`); never on the list. Rendered under "Notes" by the App. Not editable after booking by any API route | Own appointments (doctor book) | Not exposed (`appointment-projection.ts` oversight row has no `notes`) | Not exposed (same projection) | Not exposed |
| **Patient instructions** | **None exist as data.** Nearest fields: `record_medications.instructions` (`08-records.prisma:153`), `prescriptions.instructions` (`09-labs-pharmacy.prisma:234`), `record_treatment_plan_items` (`08-records.prisma:129`). All live in tables the patient scope cannot read (RLS patient deny) and have no `/me/*` route. No "discharge instructions" field exists | Reads them in record / prescription detail (`record-projection.ts:74`, `prescription-projection.ts:101`) | Denied | Denied | Denied |
| **Blood type** (`patients.blood_type`) | **Returned** on `GET /me/profile` (`self-profile.service.ts:366`; contract P2.1 lists it). Not patient-editable: `PATCH /me/profile` has no patient fields (contract P2.2 still blocked) | Patient chart | Masked directory has no blood type | No | Under an approved EXCEPTIONAL grant only, `identity` category (matrix §3.4) |
| **Lab test names** | **Returned** by `GET /me/lab-orders` as `testName` (ADR-050 lists it; `patient-lab-status.service.ts:78`) | Yes | Denied | Denied | Denied |
| **Lab results** | **Not exposed**; `results: { available: false, reason: 'release_policy_pending' }` (`patient-lab-status.service.ts:88`). RLS denies `lab_results` to patient scope. ADR-031 still PROPOSED | Yes (own hospital) | Denied | Denied | Denied |
| **Diagnoses / medical records** | Not exposed (no route; RLS deny; App has no record screen) | Yes | Denied | Denied | Denied |
| **Prescriptions** | Not exposed (no route; RLS deny) | Own prescriptions | Denied | Denied | Denied |
| **Clinical history** (`patient_medical_history`, allergies, medications, notes) | Not exposed | Own hospital | Denied | Denied | Denied |

Client reach: the doctor web SPA calls the clinical routes; reception/admin web screens have no clinical screen (matrix §3.3–3.5). The Patient App consumes exactly the `/me/*` responses listed in §3 and validates the lab list with a `.strict()` schema.

## 3. Field-by-field status

`ESTABLISHED` — an accepted ADR or the patient API contract names the field as patient-visible (or as never visible).
`RESTRICTIVE-PRESERVED` — no decision establishes it; the **more restrictive** present behaviour is kept and is pinned by the contract test.
`NEEDS OWNER CONFIRMATION` — currently returned to a patient (or to front-desk staff) with no accepted decision that establishes it. **Kept as-is**, not widened, not removed; the owner decides.

| # | Field / data | Audience | Current behaviour | Status | Basis |
|---|---|---|---|---|---|
| 1 | `appointments.notes` (staff **and** patient authored) on `GET /me/appointments/:id` | Patient | Returned verbatim | **NEEDS OWNER CONFIRMATION** (matrix Q1) | Contract P4.2 says the detail carries `notes`, but it describes the column, not an owner decision about *staff-authored* text. ADR-033 "does not block" the read. Not removed, because the contract ships it |
| 2 | `appointments.notes` | Reception / HA / PA | Not in any projection | **RESTRICTIVE-PRESERVED** | `appointment-projection.ts` oversight row |
| 3 | `appointments.reason` (visit reason) | Patient | Returned on list + detail | **ESTABLISHED** | Contract P4.1/P4.2; required column; patient-typed at self-booking (ADR-049) |
| 4 | `appointments.cancelled_reason` | Patient | Returned on detail | **ESTABLISHED** | ADR-049 (closed reason list stored as `patient:<code>`) and contract P4.2 |
| 5 | `appointment_events.reason` (staff-typed text on approve / reject / reschedule) | Patient | Returned in `events[]` | **NEEDS OWNER CONFIRMATION** | Contract P4.2 shows a `reason` field (example "Approved"); free text by staff is not ruled on |
| 6 | `appointment_events.actor_name`, `.detail` | Patient | Never selected; `actor` is `patient\|clinic\|system` | **ESTABLISHED** | Contract P4.2 |
| 7 | `reschedule request` `note`, `decisionReason` | Patient | Returned | **ESTABLISHED** | ADR-049 (rejection reason required, 3–300) |
| 8 | `patients.blood_type` on `/me/profile` | Patient | Returned (wire `O+`) | **NEEDS OWNER CONFIRMATION** (matrix Q2) | Contract P2.1 returns it; contract P2.2 calls it "clinical-record identity". Patient cannot edit it |
| 9 | `patients.medical_notes`, `risk_level`, `status`, `mrn`, `assigned_doctor_id` | Patient | Never selected | **ESTABLISHED** | Contract P2.1 "deliberately absent… will not be added" |
| 10 | Lab `testName`, `category`, `specimenType`, 4-value `status`, dates | Patient | Returned | **ESTABLISHED** for the fields; **`testName` sensitivity: NEEDS OWNER CONFIRMATION** (matrix Q3) | ADR-050 §Decision |
| 11 | Lab `clinical_indication`, `interpretation`, flags, `has_critical_result`, reviewer, any result value | Patient | Never selected | **ESTABLISHED** | ADR-050 |
| 12 | Lab results (values, units, ranges) | Patient | `available:false` marker only | **ESTABLISHED** (hidden) | ADR-050; ADR-031 proposed — no release rule exists, so hidden is the only safe state |
| 13 | Internal notes (`patient_notes`, `record_notes`, `prescription_notes`) | Patient | No route; RLS deny | **ESTABLISHED** | ADR-050 "never sees the medical record, physician notes, internal documentation" |
| 14 | Medical records / diagnoses / chief complaint | Patient | No route; RLS deny | **ESTABLISHED** | ADR-050; ADR-031 |
| 15 | Prescriptions and `instructions` text | Patient | No route; RLS deny | **RESTRICTIVE-PRESERVED** | ADR-031 holds every patient-readable clinical route; no decision publishes any prescription text |
| 16 | Allergies, medications, clinical history, vitals | Patient | No route; RLS deny | **RESTRICTIVE-PRESERVED** | Same |
| 17 | Treatment plan, discharge instructions, any "patient instructions" | Patient | **No such data** | **RESTRICTIVE-PRESERVED** (nothing to expose) | ADR-050 "no patient-instruction field exists… so none is exposed". §5 designs the publication gate |
| 18 | Insurance (`providerName`, `plan`, last 4, `validUntil`, `isActive`) | Patient | Returned | **ESTABLISHED** | ADR-050 |
| 19 | Visit `reason` in the reception queue | Reception / HA | **Withheld** (no longer selected; response key `reason` is `''`) — owner-approved rule "visit reasons hidden by default" (§8) | **RESTRICTED** (was NEEDS OWNER CONFIRMATION, matrix Q9) | `operations.repository.ts` `QUEUE_SELECT`; pinned by test |
| 20 | Masked identity (name, MRN, email, phone, DOB) | Rc / HA | Masked until audited reveal | **ESTABLISHED** (API §0.4, ADR-016 masking) | `shared/phi/masked-identity.ts` |
| 21 | Any clinical field (notes, diagnoses, lab details, prescriptions) | Rc / HA / PA | Not returned by any non-clinical route; chart routes answer 404/403 | **RESTRICTIVE-PRESERVED** | Matrix §3.3–3.5; `PatientScopeService` answers *no* to every non-doctor |
| 22 | Hospital/Platform Admin reading clinical summaries under an approved EXCEPTIONAL grant | HA / PA | API allows after a second HA approves | **NEEDS OWNER CONFIRMATION** (matrix Q5) | Existing behaviour of `controlled-access.service.ts`; unchanged |
| 23 | Doctor reach is hospital-wide, not care-relationship-based | Dr | A doctor employed at hospital H reaches any patient holding a record at H (`hospital_medical_records`); another hospital's doctor gets 404 | **NEEDS OWNER CONFIRMATION** (matrix Q7/Q8) | Owner principle requires "a valid care relationship"; the shipped rule is hospital-wide. **Not changed here** (it would remove shipped doctor access). See §10 and `docs/multi-hospital/CLINICAL_EXPOSURE_MATRIX.md` §2 |

## 4. What this ADR implements

### 4.1 The contract (`backend/test/support/patient-exposure.contract.ts`)
- **Response allowlists** per patient endpoint — appointment list item, detail, event, doctor, hospital, reschedule request; lab status; profile patient + account; insurance — each typed against its DTO with an `Exhaustive<DTO, Keys>` assertion, so a new DTO field is a **compile error** until it is listed.
- **Column rules** for `Appointment`, `AppointmentEvent`, `LabOrder` and `Patient`: every scalar is `projected`, `join` (server-side only) or `withheld`, with the §3 status on projected columns.
- **`STAFF_FORBIDDEN_CLINICAL_KEYS`** for reception / admin responses.

### 4.2 Small exports (no behaviour change)
`SUMMARY_SELECT`, a new `DETAIL_SELECT` (the same object `findOwn` already used inline), `STATUS_SELECT`, `PROFILE_SELECT`, `QUEUE_SELECT`, `WAITING_SELECT`, `toSummary`, `toDetail`, `Enrichment` were exported so the contract can read them.

### 4.3 The test (`backend/test/patient-exposure-contract.e2e-spec.ts`, pure — no database)
1. Every column of the four tables is classified, none stale (schema scan of `prisma/schema/*.prisma`).
2. Every patient-facing `select`, and the lab view `patient_lab_order_status` (#236, it replaced `STATUS_SELECT`), reads only `projected`/`join` columns; actor name and event `detail` are never selected; doctor select equals the allowlist.
3. The mappers, fed rows carrying sentinel internal columns, emit exactly the allowlist and none of the sentinel values.
4. The oversight row, masked directory row and reception queue / waiting-room selects carry no clinical key; queue `reason` is pinned (row 19).

Negative controls run (restored afterwards): a new `appointments` column fails (1); selecting `created_by` in the patient summary fails (2); dropping a field from an allowlist fails `tsc`.

### 4.4 Live HTTP checks (`backend/test/clinical-exposure-boundaries.e2e-spec.ts`)
Patient A reads only own appointments (another patient's id answers the same 404 as an unknown id); list and detail bodies carry exactly the allowlisted keys (the list never carries `notes`); `/me/profile` carries exactly the allowlisted fields and no `medicalNotes`/`riskLevel`/`status`/`mrn`/`assignedDoctorId` even when `medical_notes` is populated; a patient is refused every clinical route; and the current `appointments.notes` behaviour is pinned (row 1). Reception/admin non-clinical responses are covered by the pure test (4.3 item 4) and by the existing masking assertions in `appointments-oversight.e2e-spec.ts`; a live reception/admin check was not added.

## 5. Design only: separating internal and patient-facing text (not built)

No migration ships with this ADR (slot `2026120611xxxx` is unused). Reason: the owner approved the *principle*; the table, who may author and publish, whether a patient may see a published instruction before the visit ends, and amendment/retraction rules are clinical policy and are not specified. When approved, the shape is:

```text
patient_instructions            -- NEW; starts EMPTY; never backfilled from appointments.notes or prescriptions.instructions
  id, public_id, hospital_id, patient_id, appointment_id NULL, record_id NULL
  body text NOT NULL            -- authored for the patient
  authored_by NOT NULL, authored_at
  published_at NULL, published_by NULL   -- NULL = draft, invisible to the patient
  withdrawn_at NULL, withdrawn_by NULL
  CHECK ((published_at IS NULL) = (published_by IS NULL))
RLS: patient scope SELECT only where published_at IS NOT NULL AND withdrawn_at IS NULL AND patient_id = own;
     staff hospital scope per ADR-053; signed-context policy via ensure_signed_context_policies().
API: GET /me/instructions -> allowlist [id, appointmentId, body, publishedAt, hospital]; add to the contract first.
```
- `appointments.notes` is **not** migrated, split or reinterpreted. If the owner chooses to split it (Q1), that is a separate, reviewed data migration with its own ADR.
- A publish action needs a capability and a care-relationship check; neither exists, so no route is added.

## 6. Blocked — owner input needed
1. **Q1 `appointments.notes`**: show staff-written notes to the patient / split into patient note vs internal note / hide? (Rows 1, 5.) Until answered the column is returned as today.
2. **Q2 blood type**: demographic or clinical for release purposes; may the patient edit it? (Row 8.)
3. **Q3 `testName`** before results are released? (Row 10.)
4. **Q9 queue `reason`** visible to front desk? (Row 19.)
5. **Q5** may Hospital/Platform Admin ever read clinical summaries, even under dual control? (Row 22.)
6. **Care relationship** (rows 23): replace hospital-wide doctor reach with an assignment/relationship rule? Needs the definition of a valid relationship; changing it removes access some doctors have today.
7. **Patient instructions**: who authors, who publishes, what a patient sees and when, retraction rules (§5), and whether ADR-031 is accepted, since prescription text and lab results depend on it.

## 7. Consequences
- Adding any patient-visible field is a visible, reviewed change to the contract file, and requires a §3 status.
- The contract documents **shipped** behaviour; it does not authorise it. `NEEDS OWNER CONFIRMATION` rows are the owner's queue.
- Database-level gating remains ADR-053's; until it lands, reception and admin separation from clinical tables is API-only (matrix D1).

## 8. Decision addendum — the governing rule and the restrictions it required (2026-12-06)

**Rule (owner-approved):** working for a hospital never by itself grants clinical access. Access requires an authorised role, the correct hospital context, a valid resource/care relationship, and the minimum necessary data. Per-role detail, evidence and status: `docs/multi-hospital/CLINICAL_EXPOSURE_MATRIX.md` (role × data class). Summary:

- **Patient** — own, allowlisted data only; no internal notes; no other patient (tested).
- **Doctor** — hospital-scoped; another hospital's doctor is refused (tested). Same-hospital reach is not yet relationship-based (OPEN O5).
- **Nurse, Laboratory, Pharmacy, Reception, Hospital Admin, Platform Admin** — refused every chart, record, lab-order and prescription route (403/404) and receive only the masked directory row (tested per role). Laboratory and pharmacy therefore see no orders/prescriptions at all today (restrictive; OPEN O7/O8).
- **Reception** — queue visit reason withheld; no appointment-book route, so no appointment event reasons or `appointments.notes`.
- **Blood type** — never assumed: no schema default (asserted), the one backend fallback to `O+` removed.

## 9. Implementation status (this iteration)

| Item | State |
|---|---|
| Matrix document, role × data class | Done (`CLINICAL_EXPOSURE_MATRIX.md`) |
| Queue visit reason withheld from reception / hospital admin | Done — `QUEUE_SELECT` no longer selects `reason`; `toQueueView` returns `reason: ''` |
| Blood-type fallback `?? 'O_POSITIVE'` removed | Done — `documentedBloodType` throws a 422; request schema unchanged |
| Migration | **None.** `patients.blood_type` is `NOT NULL` with no default; nothing to remove at the database |
| Tests | `test/clinical-role-boundaries.e2e-spec.ts` (new, 13 tests, restricted runtime role); `patient-exposure-contract.e2e-spec.ts` queue assertion tightened (`reason` must not be selected) |
| Publication workflow for instructions / blood type / lab results | **Not built.** No flag exists; everything stays hidden or as shipped (§5) |
| Doctor care-relationship enforcement | **Not changed** (OPEN O5); existing relationships documented in matrix §2 |

## 10. Care relationship — what exists

Reuse only, no new model: `doctor_employments` (hospital context), `hospital_medical_records` (the current reach rule), `patient_doctor_assignments` with `revoked_at` (list scopes; history is retained, access ends from lists on revocation), `appointments.doctor_id` (own book), order authorship. Approved referrals, nurse tasks and a care-team table **do not exist**. Historical access after a relationship ends exists only as the dual-control EXCEPTIONAL grant (`controlled-access`).

## 11. Security implications

- Restrictions only; no response gained a field, no route was opened, no guard was weakened.
- `GET /patients/:id` for a non-doctor remains a 200 masked directory row for a patient with a record at the caller's hospital (F-08, OD-07). The new test asserts the body carries no clinical key and no blood type for each staff role.
- Residual exposure (OPEN O5): any doctor employed at the patient's hospital can open any registered patient's chart, whether or not a relationship exists. This is the largest gap against the governing rule.
- The queue visit reason column itself remains stored in `queue_entries`; only the API stops returning it. DB-level gating is ADR-053's.

## 12. Resolved policy directions and pending implementation contracts

The owner decisions recorded on 2026-12-09 resolve the policy direction for O1, O2 and O5–O10. They do **not** authorize implementation or relax any existing access control. O3 and O4 remain open owner decisions.

| ID | Policy direction / remaining work | Status |
|---|---|---|
| O1 — Patient instructions | A separate section published by a doctor; publication provenance and withdrawal semantics remain to be specified. | Policy resolved; implementation contract pending |
| O2 — Lab-result release | Governed by ADR-031's 2026-12-09 owner decisions; ADR-031 remains PROPOSED pending clinical/product approval. | Policy direction recorded; clinical approval pending |
| O3 — Blood type | Whether unknown/null is supported, whether patient publication is permitted, and whether patients may edit it. | Owner decision still open |
| O4 — Appointment notes/reasons | Whether `appointments.notes` and staff-entered `appointment_events.reason` may be patient-visible. | Owner decision still open |
| O5 — Doctor care relationship | Only patients with a valid therapeutic relationship; qualifying relationship sources, termination/revocation and historical access remain to be specified. | Policy resolved; implementation contract pending |
| O6 — Nurse | Assigned patients and assigned tasks only; assignment source of truth, lifecycle and minimum field set remain to be specified. | Policy resolved; implementation contract pending |
| O7 — Laboratory | Assigned lab orders only, with the minimum patient/order fields needed for lab processing; exact allowlist, assignment source and permitted write transitions remain to be specified. | Policy resolved (A+C); implementation contract pending |
| O8 — Pharmacy | Assigned prescriptions only, with the minimum prescription fields needed for dispensing and dispensing-status handling; exact allowlist, assignment source and state transitions remain to be specified. | Policy resolved (A+C); implementation contract pending |
| O9 — Exceptional clinical summaries | Two distinct admin approvals with audit are the required future policy direction; current single-admin behavior remains unchanged pending a reviewed replacement design. | Policy resolved; implementation contract pending |
| O10 — Reception queue reason | General front-desk-safe category only; vocabulary and safe mapping remain to be designed. | Policy resolved; implementation contract pending |

The 2026-12-09 owner record also keeps allergies and medications denied to patient scope pending separate decisions by data type. No patient route, RLS allowance, backfill, or UI exposure is authorized. See the owner-decision register below and ADR-054 §14.

## 13. Implementation and rollout status

Owner policy directions are recorded, but implementation is not thereby approved. Track each item in one of three states:

- **Policy Resolved:** the owner has selected the policy direction.
- **Implementation Pending:** the technical/clinical contract, field allowlist, assignment model, lifecycle, API/database enforcement, and tests still require design and review.
- **Not Yet Decided:** the owner has not selected a policy direction (currently O3 and O4 in this section).

No new patient/staff route, field exposure, RLS allowance, migration, backfill, API behavior change, UI exposure, or deployment is authorized by this decision record. Existing restrictive behavior remains in force. Deployment and restricted-runtime verification are separate gates; no deployment is implied here.


## 14. Owner decision addendum — remaining exposure questions (2026-12-09)

The owner has now selected the following policy directions. They supersede the corresponding OPEN question as a product direction, but do not by themselves authorize new routes, broader database policies, migrations, or deployment.

| Item | Owner decision | Implementation boundary / unresolved detail |
|---|---|---|
| O5 — Doctor care relationship | **A: only patients with a valid therapeutic relationship** | Hospital employment alone is insufficient. The authoritative qualifying relationships (e.g. active assignment, current appointment, active order/referral), termination/revocation semantics, and historical access rule must be specified and tested before replacing current reach. Do not invent a relationship from mere hospital membership. |
| O6 — Nurse | **A: assigned patients and assigned tasks only** | No department-wide or hospital-wide chart access. The task/assignment source of truth, assignment lifecycle, and minimum field set must be defined; no nurse access is widened until then. |
| O7 — Laboratory | **A + C: assigned lab orders only, with the minimum data needed for lab processing** | No general patient-chart access. The exact patient/order field allowlist, assignment source of truth and lifecycle, and permitted write transitions remain implementation requirements; no broader access is implied. |
| O8 — Pharmacy | **A + C: assigned prescriptions only, with the minimum data needed for dispensing and dispensing-status handling** | No general patient-chart access. The exact prescription field allowlist, assignment source of truth and lifecycle, and dispensing-state transitions remain implementation requirements; no broader access is implied. |
| O9 — Hospital/Platform Admin exceptional clinical access | **B: two-admin approval with audit** | This conflicts with the current ADR-047/ADR-053/ADR-059 Exceptional Access path, which uses an independent approval by the target hospital's admin. Treat the owner's two-admin direction as the intended future rule, but keep the current restrictive implementation unchanged until a separate reviewed design defines two distinct eligible approvers, requester/approver separation, platform-admin participation, failure/timeout behavior, audit events, and the database/API enforcement. Emergency Override (EMERGENCY) is a separate mechanism and is not changed by this decision. |
| O10 — Reception queue reason | **B: general category only** | Do not expose free-text visit reasons. A controlled, front-desk-safe category vocabulary and mapping must be designed; do not infer categories from existing free text. |
| Patient instructions | **A: separate section published by a doctor** | Use a new patient-instruction resource, not appointments.notes or prescriptions.instructions. Patient visibility requires explicit publication metadata (published_at, published_by) and withdrawal support as already sketched in §5. A doctor publication action and care-relationship check must be specified; nothing is built or exposed by this decision. |
| Allergies and medications | **D: decide separately by data type; keep both denied for now** | No patient route, RLS allowance, backfill, or UI exposure is authorized. Each category needs its own owner/clinical decision and field-level contract. |

**Status:** policy directions recorded. O5–O8 and O10 require detailed relationship/assignment/category contracts before implementation. O9's two-admin requirement is a future implementation requirement; it conflicts with the current single-admin Exceptional Access path, which remains unchanged until a separately reviewed design is approved. Patient instructions remain a future separate publication workflow. Allergies and medications remain denied to patient scope. No implementation, route, field exposure, RLS change, migration, backfill, or deployment is authorized by this addendum.

## 15. Owner decision addendum — queue, waiting room and directory search (2026-12-28)

**Queue and waiting-room lists** (`GET /administration/queue`, `GET /administration/waiting-room`, and the rows the call, seat and assign-room actions return). No role receives a phone number, an MRN, a date of birth, a visit reason or any clinical field.

| Role | Patient name | Operational justification |
|---|---|---|
| Reception | Clear, own hospital | Checks people in at the desk and calls them by name |
| Hospital Admin | Masked, own hospital | Oversees load and waiting times and moves rows; identifies a row by ticket, masked Patient ID and masked name |
| Platform Admin | Refused (403) | No hospital of their own and no patient access (OD-07) |
| Doctor, nurse, laboratory, pharmacy | Refused (403) | No task on these lists today; a doctor works from their own appointments |

A role added later gets the masked name unless a decision here says otherwise. `priority` stays on the queue row: it sets the calling order. It is the one field that hints at urgency.

**Patient directory search** (`GET /patients` and its export, every role but a treating doctor). By Patient ID, or by a whole name. A phone number and an MRN are not search terms. Reaching a patient by phone number needs a workflow authorized for it, not the directory. The per-account search allowance is an additional protection, not the boundary.

**Patient's note on a reschedule request** (`appointment_reschedule_requests.note`, free text; extends O10).

| Role | Reads | On |
|---|---|---|
| Doctor of the appointment | The full note | Queue, approve and reject responses, appointment detail |
| Reception | `note: null` and `hasNote`; the screen says "The patient left a note for the doctor." | Queue, approve and reject responses |
| Hospital Admin, Platform Admin, every other staff role | Refused (403) | — |
| The patient | Their own note | `/me/*` |

The stored note is unchanged. It is not copied into notifications, events, audit records or logs.
