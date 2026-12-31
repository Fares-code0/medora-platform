# ADR-063 — Staff assignment and access control

> **Proposed, not accepted. No implementation before the Clinical Lead, Pharmacy Lead and Database Lead have reviewed it.**
> This document authorizes no code, schema, migration, policy, permission, route or screen.

**Status:** Proposed (Backend, 2026-12-23) · owner decisions on enforcement and slot delegation added the same day (sections 2.1 and 14); still Proposed
**Note, 2026-12-30:** the owner's approval of that date does **not** accept this ADR ([record](../DECISIONS.md#owner-decision-record--approval-of-2026-12-30)). It allows the 90-day limit for the doctor's own slots (section 14.2), which needs nothing from this ADR
**Decision register:** [docs/DECISIONS.md](../DECISIONS.md)
**Builds on:** [ADR-046 and ADR-047](../DECISIONS.md) (both Proposed), [ADR-053](ADR-053-global-hospital-policy.md) ("Blocked" item 1), [ADR-054](ADR-054-clinical-exposure-boundaries.md) (O6 to O8), [ADR-061](ADR-061-owner-product-and-operational-decisions.md)
**Issues:** #72 (slots), #132 (pharmacy), #134 (nurse and custom roles), #201 and #272 (check-in and waiting room), #202 (laboratory)
**Evidence:** `main` `fce4e1f`. Code paths are under `backend/`

## 1. Problem

Five pieces of work need the same missing rule: which rows may a staff member who is not a doctor
reach, and who decided that? Without one model, each would invent its own.

| Fact on `main` | Where |
|---|---|
| Patient reach exists for doctors only; every other role is refused | `src/shared/authz/patient-scope.service.ts` `canReach`, `reachAt` |
| The laboratory role passes the lab route guard, but the services are doctor-only, so its worklist is empty | `src/modules/labs/services/lab-order.service.ts`; #202 |
| The database separates hospitals, not staff categories. It limits administrators and reception on clinical content, but not laboratory, pharmacy or nurse. Exception: lab orders admit doctor and laboratory accounts only | `app_rls.non_clinical_actor_ctx` (`20261206100000`); `app_rls.lab_actor_ctx` (`20261231090000`); ADR-053 "Blocked" item 1 |
| `lab_orders` has no assignee. Its `department_id` is the ordering department, not the laboratory | `prisma/schema`; `lab-order.repository.ts` `departmentIdForDoctor` |
| Pharmacy has no fulfilment table, route or permission. `DISPENSED` exists as a status but nothing sets it | `prescription-status.machine.ts`; #132 |
| Nurses hold no permission, and the matrix has no nurse column | `prisma/seed/permissions.ts`; RA-027.1 |
| Reception passes the slot-publishing route guard, but the service needs a doctor's employment and answers 404 | `src/modules/appointments/services/published-slot.service.ts` |
| `published_slots` does not record who published a slot, and the 90-day limit is not enforced (enforced since 2026-12-30, #72) | `published_slots`; `published-slot.schema.ts` |
| `queue_entries` has no appointment link and no status. `waiting_room_entries` has both. Nothing in `src` creates a row in either | `prisma/schema`; #272 |
| Waiting-room moves are compare-and-set. Queue `advance` checks, then acts, and ignores the row count. Neither writes an audit event | `src/modules/administration/services/operations.service.ts` |

## 2. Already decided by the owner

| Decision | Source |
|---|---|
| Laboratory, pharmacy and nurse staff see assigned work only, with the minimum fields, and no general chart | ADR-061 items 29 and 31 |
| Check-in creates a queue entry linked to the appointment. It does not change the appointment status | ADR-061 item 38 |
| The waiting room shows today's patients only, by the hospital's local day, in status Waiting or Called, for that hospital only | Owner decision, 2026-12-23 (#201, #272) |
| A doctor grants slot publishing to individually chosen receptionists and may revoke it at any time. The grant covers that doctor and that hospital, is audited, and is enforced on the server | Owner decision, 2026-12-23 (#72); ADR-061 item 3 |
| Reception may publish and withdraw slots for doctors it is authorized to manage | #72 |
| Slots may be published up to 90 days ahead | ADR-061 item 3 |

### 2.1 Added by the owner on 2026-12-23, after the first draft

| Decision | Effect here |
|---|---|
| Database-level enforcement is approved in principle. It is **mandatory before** any affected Reception, Laboratory or Pharmacy workflow is enabled. Checks in the application alone are not enough | Section 6 becomes a release gate (section 6.1). The SQL still needs the Database Lead |
| One shared assignment design. No separate structure per department | Confirms the direction of section 3.3. The table itself is still D5 |
| Publishing is granted to one receptionist at a time, for one doctor at one hospital | Section 14 |
| Revoking takes effect at once for new publishing and for unauthorized changes. Slots already published stay. The doctor and authorized administrators keep a controlled way to withdraw them. All of it is audited | Answers the first half of D9. Section 14 |

These do not accept this ADR. The Clinical, Pharmacy and Database Leads still review it.

Everything below is a proposal. Section 11 lists what is still open and who decides it.

## 3. Proposed model

Access needs all four of these, checked on the server for every request:

1. an **active affiliation** at an active hospital (exists today);
2. a **permission** for the kind of action (section 5);
3. a **live assignment** to the row, or a live delegation from the doctor;
4. a **field list** for the role (section 4).

A permission without an assignment shows nothing. An assignment without the permission does nothing.

### 3.1 Assignment kinds

| Kind | Who holds it | Points to | How it could start (open: D1 to D3) |
|---|---|---|---|
| Reception desk | Receptionist | The hospital, through the existing affiliation. No new row | Affiliation starts |
| `lab_order` | Laboratory staff | One lab order | Claimed from a pool, or assigned by a person |
| `prescription` | Pharmacy staff | One signed prescription | Claimed from a pool, or assigned by a person |
| `nurse_patient` | Nurse | One patient's hospital medical record | Assigned by a person |
| `slot_publishing` | Receptionist | One doctor's employment at that hospital | Granted by that doctor only (decided) |

Nurse *tasks* have no table today. This ADR covers nurse-to-patient assignment; tasks need their own
design after D3.

### 3.2 Lifecycle

| Step | Rule |
|---|---|
| Create | Hospital comes from the caller's context, never from the request. Holder, target and hospital must match. The holder's role must fit the kind |
| Transfer | End the old row and create the new one in one transaction, linked to each other |
| End | Set once, with who, when and why. A row is never edited afterwards and never deleted |
| Automatic end | Ending the affiliation ends every assignment and delegation the person holds. Ending the doctor's employment ends every delegation the doctor gave. Both happen in the same transaction |
| Work finished | A completed or cancelled target closes its assignment. How long the holder may still read it is open (D6) |

### 3.3 Storage (for the Database Lead, D5)

**Recommendation: one table, `staff_assignments`**, with a real foreign key per target type and a
check that exactly one is set and matches the kind.

| Field | Purpose |
|---|---|
| `id`, `kind`, `hospital_id` | Identity and tenant |
| `staff_affiliation_id` | Holder, with a composite key to the affiliation and its hospital |
| `lab_order_id`, `prescription_id`, `hospital_medical_record_id`, `doctor_employment_id` | Target, exactly one, each with a composite key that includes `hospital_id` |
| `source` | `claim`, `manual` or `doctor_grant` |
| `assigned_by`, `started_at` | Who and when |
| `ended_at`, `ended_by`, `end_reason` | End, set together; the reason is a closed list, not free text |
| `transferred_from_id` | Previous row, if any |

Composite keys need a new unique key on `(id, hospital_id)` for `lab_orders` and `prescriptions`.

## 4. Minimum fields per role

This is a starting point for the Clinical Lead and the Pharmacy Lead (D4), not a decision.

| Role | Proposed to show | Proposed to withhold |
|---|---|---|
| Reception | Display name, masked patient number, appointment time, doctor, room, queue status | Visit reason as free text, notes, any clinical content (ADR-054) |
| Laboratory, pool list | Order number, test, priority, requested time, status | Patient identity, clinical indication |
| Laboratory, assigned order | The above, plus the identifiers needed to match a specimen, sex and age if the test needs them, specimen data, results being entered | Diagnoses, notes, other orders, medicines |
| Pharmacy, pool list | Prescription number, medicine, status, signed time | Patient identity |
| Pharmacy, assigned prescription | The above, plus identifiers, strength, dose, route, quantity, instructions, prescriber | Diagnosis, record link, other prescriptions |
| Nurse | Undecided. Nothing is proposed before D3 and D4 | Everything until decided |

Two safety questions belong to the leads: whether a laboratory needs the clinical indication, and
whether a pharmacist needs allergies and interaction warnings. "Minimum" must not remove something
that is needed to work safely.

## 5. Permissions

Names follow the existing `area.action` style. The current catalogue has 22 permissions.

| Proposed permission | Held by | Allows |
|---|---|---|
| `labs.process` | Laboratory | Claim, collect, process and enter results on assigned orders. Separate from `labs.review`, the clinician's review |
| `prescriptions.dispense` | Pharmacy | Claim and record fulfilment on assigned prescriptions. Never prescribing |
| `patients.viewAssigned` | Nurse | Read the approved fields of assigned patients |
| `queue.manage` | Reception | Check in, call and seat at the own hospital |
| `slots.publishDelegated` | Reception | Publish and withdraw for a doctor who has granted it |
| `staff.assign` | Open (D7) | Assign or transfer work for others |

A doctor needs no new permission to grant or revoke publishing for their own calendar. The rule is
ownership, checked against the doctor's active employment.

Each new permission changes these together, or the parity tests fail:

- `frontend/src/types/auth/index.ts` and `frontend/src/features/admin/permissions.ts`;
- `src/shared/authz/permission-catalogue.ts` and the role ceilings in `authz-policy.ts`;
- `app_rls.permission_ceiling` (a new migration) and `prisma/seed/permissions.ts`;
- `test/authz-route-matrix.snapshot.txt`.

Laboratory holds `labs.review` and `records.view` today, and laboratory and pharmacy hold
`patients.view`, which opens the hospital's masked patient directory. "Assigned only" suggests removing
all of them. That is D8. A nurse column in the matrix is part of #134. A custom role gets no hospital
context today (#134), so it can hold no assignment until that is fixed.

## 6. Database enforcement

The API check is not enough on its own. The database should refuse an unassigned row even when a query is wrong.

| Layer | Proposal |
|---|---|
| Deny first | Restrictive policies refuse laboratory, pharmacy and nurse accounts on the clinical-content tables ADR-053 lists, the way it already does for reception and administrators |
| Then admit | An exception for laboratory on `lab_orders` and its children, and for pharmacy on `prescriptions` and the children the Pharmacy Lead approves, only where a live assignment exists |
| Helper | One `app_rls` function answers "does this user hold a live assignment to this row?". It reads the signed context, never a client value, and pins `search_path` like the existing helpers |
| Patient row | The same three roles see a `patients` row only through a live assignment |
| Assignment table | Hospital policy, plus: staff read their own rows, a doctor reads and writes only their own delegations, nobody deletes |
| Writes | A trigger limits which columns each role may change on an assigned row, as ADR-053 does for `doctors` |
| Slots | An insert or withdrawal by a non-doctor needs a live delegation for that employment, checked in the database |
| System scope | No new `system` read may return assigned rows. `tenant-scope-callsites.spec.ts` stays the review list |

RLS limits rows, not columns, and one runtime role serves everyone. The field lists in section 4 are
therefore enforced by API projections with tests on the exact keys. The Database Lead may prefer
restricted views (D5).

### 6.1 Release gate per workflow

A workflow stays off until every box in its row is proven as the restricted runtime role.

| Workflow | Database rule that must be live first |
|---|---|
| Reception: check-in and queue | Queue and arrival rows writable only by the hospital's reception category, for that hospital |
| Reception: delegated publishing | A slot insert or withdrawal by anyone but the doctor needs a live delegation, or an authorized administrator's withdrawal |
| Laboratory | Deny first, then only assigned orders and their children |
| Pharmacy | Deny first, then only assigned prescriptions and the approved children |
| Nurse | Deny first, then only assigned patients |

## 7. Revocation timing

These follow ADR-046, as corrected on 2026-12-23.

| Change | Effect |
|---|---|
| Assignment or delegation ended | Next request: refused. Live rows are read each time and never cached, so there is no cache window and no sign-out |
| Affiliation or employment ended | Same transaction ends the assignments and every session. Next request: 401 |
| Permission removed | Next request |
| Request already running | Finishes. Writes re-check the assignment inside their own transaction (section 8) |
| File link already issued | Works until it expires, 60 s at most |

Slots that were already published when a delegation ends stay published, and booked appointments stand.
The doctor and an authorized administrator can withdraw unbooked slots (owner decision, 2026-12-23; section 14).

## 8. Concurrency

| Race | Protection |
|---|---|
| Two people claim one item | A unique index allows one live assignment per lab order and per prescription. The second caller gets 409 `already_assigned` |
| Transfer while the holder is writing | Both lock the target row first, then the assignment. The later one sees the new state |
| Publishing while the doctor revokes | Publishing takes the doctor's schedule lock, then locks the delegation row and re-checks it. Whichever commits first decides |
| Check-in sent twice | A unique index gives one arrival per appointment. A repeat returns the existing entry |
| Two people move one queue entry | One conditional update on the expected status. Zero rows changed means 409 |
| Retry after a lost response | The existing `Idempotency-Key` handling |
| Dispensing twice | A database constraint on fulfilled quantity, once the Pharmacy Lead has set the rules (D10) |

## 9. Privacy, hospital isolation and audit

- An id from another hospital, an unassigned id and an unknown id all answer the same 404.
- A hospital id in a request never grants or widens access.
- A person with work at two hospitals would need one affiliation, and separate assignments, at each. The
  database allows one active affiliation per person today.
- Pool lists carry no patient identity, so browsing a pool discloses none.
- Messaging access is out of scope. The Database Lead reviews the conversation read rule under #203.

| Event | When |
|---|---|
| `staff_assignment.create`, `.transfer`, `.end` | Every change, including automatic ends |
| `slot_delegation.grant`, `.revoke` | Every change by the doctor, and automatic ends |
| `published_slot.publish`, `.withdraw` | Exists. Add the delegation id and whose calendar it was |
| `queue.check_in`, `queue.call`, `queue.seat`, `queue.remove` | New. Queue moves are not audited today |
| `staff_scope.denied` | A refused id, in the style of `patient_scope.denied` |
| `phi.read` | Exists. Every new read that returns patient data uses it and fails closed |

Assignment and delegation events are written in the same transaction as the change. They carry ids and
the hospital, never names or clinical text.

## 10. Rollout, API and tests

### 10.1 Order

| Step | Change | Needs |
|---|---|---|
| 1 | Restrictive policies for laboratory, pharmacy and nurse ("deny first") | Database Lead. It only removes access, and the API refuses these roles already, so it can go first. Confirm by test that no current screen depends on it |
| 2 | `staff_assignments`, its policies and the automatic-end triggers | D5 |
| 3 | Slot delegation, `published_by` and the 90-day limit | D5, D9 (second half), D13. It does not depend on the clinical decisions |
| 4 | Queue link to the appointment, check-in, waiting-room filter | D11, D12 |
| 5 | Laboratory permission, claim, worklist and policy exception | D1, D4, D7, D8 |
| 6 | Pharmacy fulfilment | D2, D4, D7, D8, D10 |
| 7 | Nurse | D3, D4, D7, #134 |

Each step is its own pull request. Migrations are additive and follow `backend/docs/MIGRATION_RISK_POLICY.md`,
each with a rollback file. Large indexes are built concurrently in a file of their own. No backfill is
needed: existing open orders and prescriptions start unassigned. A role gains nothing until its new
permission is granted in the matrix, so no extra feature flag is proposed. Rolling back a policy
exception returns the role to "refused".

### 10.2 API impact

Paths are illustrative.

| Client | Change |
|---|---|
| Web, doctor | `GET`, `POST` and `DELETE /me/slot-delegations`: list, grant and revoke receptionists |
| Web, reception | `POST /appointments/:id/check-in`; queue and waiting-room actions open to `queue.manage`; publish and withdraw for a named doctor on a new route. `/me/published-slots` stays doctor-only |
| Web, laboratory | Pool list, claim, assigned worklist and detail with the approved fields |
| Web, pharmacy | Pool list, claim, assigned worklist, and fulfilment after D10 |
| Web, admin | New permissions in the matrix; an assignment view if D7 needs one |
| Patient app | No contract change for slots or check-in. A dispensing status would be a separate, approved field. Patient results stay closed (ADR-031) |

New codes: 409 `already_assigned`, 409 `delegation_ended`, 409 `already_checked_in` if a repeat should
be refused rather than returned, and 422 `beyond_publishing_horizon`.

### 10.3 Tests required

- Every kind, under the restricted runtime role, with two hospitals: assigned row visible; unassigned,
  other-hospital and unknown ids give identical 404s.
- The same refusals by direct SQL as the runtime role, so the database is proven without the API.
- Exact response keys for each role.
- Ending an assignment, delegation, affiliation or employment: refused on the next request, same token.
- Every race in section 8, run in parallel.
- Audit: one event per change, and the change rolls back if the event cannot be written.
- Permission parity, route snapshot, query plans for each worklist, and migration rollback.
- The hospital-local day boundary for the waiting room and the 90-day limit, in two time zones.

## 11. Open decisions

Recommendations are engineering input. The named role decides.

| # | Question | Options | Recommendation | Approver |
|---|---|---|---|---|
| D1 | What does "assigned" mean for the laboratory? | (a) a named person; (b) everyone in the laboratory department; (c) a shared pool, then a claim | (c). Work is not blocked when someone is absent, and every opened order has one accountable person | Clinical Lead |
| D2 | And for the pharmacy? | The same three | (c), for the same reason | Pharmacy Lead, with the Clinical Lead |
| D3 | And for nurses? What is the source: a person, a ward or a shift? | (a) named patients; (b) a department or ward; (c) by shift | (a), assigned by a responsible clinician. ADR-054 O6 rules out department-wide chart access | Clinical Lead |
| D4 | Which fields are the minimum for each role? | Section 4 is a draft | Approve a list per role before any route is built | Clinical Lead; Pharmacy Lead for pharmacy |
| D5 | Storage and enforcement: one table, one per kind, or an assignee column? Views for columns? | Sections 3.3, 6 and 12 | One table with real foreign keys; API projections for columns | Database Lead |
| D6 | How long may the holder read finished work? | (a) not at all; (b) a fixed period; (c) always | (b), with the period set by the leads and the privacy owner | Clinical Lead, Pharmacy Lead, privacy owner |
| D7 | Who may assign or transfer work for others? No supervisor role exists | (a) nobody, claims only; (b) a supervisor permission; (c) the Hospital Admin | (a) for laboratory and pharmacy at first. Nurses need (b). Not (c), because that role holds no clinical access | Clinical Lead and Pharmacy Lead; Product Owner for a new role |
| D8 | Should laboratory and pharmacy lose `patients.view`, and laboratory lose `records.view` and `labs.review`? | (a) remove; (b) keep | (a), when the new permissions arrive | Clinical Lead, Security Lead |
| D9 | Slots. First half, **decided 2026-12-23**: published slots stay after a revoke. Second half, open: does a delegated publish count as the "explicit doctor approval" #72 requires for generated slots? | (a) counts; (b) does not | It counts for hand-picked slots. Generated candidates still need the doctor | Product Owner |
| D10 | Dispensing: partial quantities, refusal reasons, refills, controlled medicines, who may reverse | None drafted | No recommendation. These are pharmacy rules | Pharmacy Lead |
| D11 | Check-in storage: `queue_entries` and `waiting_room_entries` overlap | (a) one arrival row with a status, and the waiting room reads it; (b) write both in one transaction | (a). Two copies of one state drift apart. The trigger that copies check-in time to the appointment must move with it | Database Lead |
| D12 | Check-in and queue: is an active affiliation enough, or does each receptionist need an individual assignment? | (a) affiliation; (b) individual row | (a), for operational rows with the reception fields of section 4 only. Publishing always needs an individual grant | Product Owner, Security Lead |
| D13 | Which administrators may withdraw a published slot? | (a) the hospital's own Hospital Admin; (b) also Platform Admin | (a). D-02 gives a Platform Admin no operational writes | Product Owner |

## 12. Alternatives considered

| Alternative | Why not |
|---|---|
| Hospital-wide access for each role, with fewer fields | Contradicts ADR-061 items 29 and 31 |
| Check in the API only | One wrong query would show every row in the hospital |
| An assignee column on each table | No history, no transfer record, and the rule is written again for each table |
| One table with a generic `target_type` and `target_id` | No foreign keys, so the database cannot prove that target and hospital match |
| One table per kind | Workable, with simpler checks, but four copies of the lifecycle, triggers and policies. Second choice for D5 |
| Reusing `patient_doctor_assignments` | It is keyed to doctors and means a care relationship |
| Reusing staff shifts as the assignment | A shift says when someone works, not which patient or order is theirs |
| Slot delegation as a plain permission | A permission would cover every doctor in the hospital. The owner asked for one doctor and one receptionist |

## 13. Consequences and risks

- One lifecycle, one audit shape and one database rule serve every staff role.
- Every worklist query gains an assignment check. It needs a partial index on live rows and a measured
  plan before release.
- A forgotten claim can hold up an urgent order. The leads must say when an item returns to the pool, or
  who may take it over (D1, D2, D7).
- Emergency access for these roles is not designed here. Break-glass stays doctor-only (ADR-059).
- This does not implement the doctor's care-relationship rule (ADR-054 O5). The table could carry it
  later, but that is a separate decision.

## 14. Slot publishing delegation (#72, #91)

This uses `staff_assignments` with kind `slot_publishing`. It adds no second structure.

### 14.1 Rules

| Topic | Rule |
|---|---|
| Who grants | The doctor, for their own active employment. Nobody else |
| Who receives | One named receptionist with an active affiliation at the same hospital. Several receptionists need several grants |
| Scope | One doctor's employment at one hospital. A new employment needs a new grant |
| Duplicates | One live grant per receptionist and employment (unique index). A repeat returns the existing one |
| What it allows | Publish, and withdraw unbooked slots, for that doctor. The working hours, time off, overlap and 90-day rules are the same as for the doctor |
| What it does not allow | Changing working hours or time off, granting to others, or opening patient data |
| End | The doctor revokes, the affiliation ends, or the employment ends |
| After it ends | The next publish or withdrawal by that receptionist is refused, including slots they published themselves |
| Slots already published | Stay bookable. Booked appointments stand |
| Withdrawal afterwards | By the doctor or an authorized administrator (D13), for unbooked slots only. A booked slot answers 409 `slot_booked`, as today |
| Audit | Grant, revoke, automatic end, publish and withdraw. Each records who acted, for which doctor, and the grant used. Written in the same transaction as the change |
| Refusals | Same shape as #91: a machine-readable reason in `fieldErrors`, and a 0-based `slotIndex` when one slot is the cause |

### 14.2 What is blocked and what is not

| Work | Existing structure enough? | Waits for |
|---|---|---|
| A receptionist publishes or withdraws for a doctor | **No.** Nothing stores who may act for whom | D5, then a migration |
| Grant and revoke by the doctor | **No** | D5, then a migration |
| The database refuses publishing without a grant | **No.** It has nothing to check a grant against | D5 and policy review |
| Record the publisher and the grant on the slot | **No.** `published_slots` has no such columns | D5, then a migration |
| The doctor publishes, lists and withdraws their own slots | **Yes.** Works today (`src/modules/appointments/services/published-slot.service.ts:116-307`) | Nothing |
| The 90-day limit for the doctor | **Yes.** A request check | Permission to do the work |
| Publish and withdraw events in the same transaction | **Yes.** Today they are recorded after the commit (`:212-221`, `:258-267`) | Permission to do the work |
| Withdrawal by the Hospital Admin | **Yes** for storage; the table has `withdrawn_at` and the audit event names the actor. No route exists today | D13, a permission choice, and the section 6.1 gate |

Existing features are not a safe substitute. `appointments.manageOwn` and per-user overrides cover every
doctor, `patient_doctor_assignments` is about patients, and shifts say only when someone works.

### 14.3 Acceptance criteria

1. With a grant from doctor A, a receptionist publishes for A and is refused for doctor B of the same hospital.
2. The same receptionist is refused for a doctor at another hospital, with the same 404 as an unknown id.
3. After a revoke, the next publish and the next withdrawal are refused with the same token. Earlier slots remain bookable.
4. A publish and a revoke at the same moment: the first to commit decides. No slot is written after the revoke commits.
5. Ending the affiliation or the employment ends the grant in the same transaction.
6. Only the granting doctor can create a grant. A Hospital Admin, a Platform Admin and the receptionist cannot.
7. The doctor and the authorized administrator can withdraw an unbooked delegated slot. Nobody can withdraw a booked one.
8. Every action has one audit event, and the change rolls back if the event cannot be written.
9. Criteria 1 to 6 also hold by direct SQL as the restricted runtime role.

## 15. Approval sheet

Approve or reject each item. "Owner" is the Product Owner. Section 11 has the options.

| Item | Recommendation | Clinical | Pharmacy | Database | Security | Owner |
|---|---|---|---|---|---|---|
| D1 Laboratory: pool, then claim | (c) | ☐ | | | | |
| D2 Pharmacy: pool, then claim | (c) | ☐ | ☐ | | | |
| D3 Nurse: named patients | (a) | ☐ | | | | |
| D4 Minimum fields | Per-role list | ☐ | ☐ | | | |
| D5 One table, foreign keys, policies | One table | | | ☐ | | |
| D6 Reading finished work | A fixed period; also needs the privacy owner | ☐ | ☐ | | | |
| D7 Who assigns for others | Nobody at first | ☐ | ☐ | | | ☐ (new role only) |
| D8 Remove the broad permissions | Remove | ☐ | | | ☐ | |
| D9 Second half: generated slots | Doctor still approves | | | | | ☐ |
| D10 Dispensing rules | None drafted | | ☐ | | | |
| D11 One arrival row | (a) | | | ☐ | | |
| D12 Reception desk by affiliation | (a) | | | | ☐ | ☐ |
| D13 Hospital Admin withdraws slots | (a) | | | | | ☐ |
| Section 6.1 release gate | Approve | | | ☐ | ☐ | Decided |

**Accepting the ADR** needs D1 to D5, D8 and section 6.1 approved, and an independent review. A rejected
item sends its section back. Slot delegation (section 14) can go first once D5, D9 and D13 are settled.
