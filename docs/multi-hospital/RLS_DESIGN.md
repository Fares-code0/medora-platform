# Phase 22 — PostgreSQL Row-Level Security: Design, Coverage and Readiness

**Status:** **ACTIVATED** (PR #61). RLS is enabled with policies on **74 tables** by migrations
`20261124130000_rls_enforcement` onward (most recently `20261125101000_rls_idempotency_records_owner`), and
binds the runtime role from `backend/prisma/roles/provision-runtime-role.sql`. The implemented tenant
context is `app.scope` / `app.hospital_id` / `app.user_id` / `app.patient_id`
(`docs/multi-hospital/IMPLEMENTATION_CONTRACTS.md` §6); Appendix A is kept current by
`backend/test/rls-inventory.e2e-spec.ts`. Sections 1–8 below are the **design record**: §1 is the
pre-activation baseline of 2026-11-23, and the proposal file they cite is historical.

*Original status (2026-11-23):* DESIGN — not activated. Companion documents:
[`DATABASE_ROLES.md`](DATABASE_ROLES.md) (runtime role, verified) and
[`RLS_BACKEND_CONTRACT.md`](RLS_BACKEND_CONTRACT.md) (tenant-context contract for #20). The proposed
policies live in `backend/prisma/rls-proposal/phase22-rls-proposal.sql` (not a migration) and are
exercised only by `backend/test/rls-proposal.e2e-spec.ts`, inside transactions that are always rolled
back. **Owner:** database engineering. **As of:** 2026-11-23, `main` `ae63773`.

RLS is defence in depth behind the application's hospital-scoped authorization (SECURITY_AND_DATA_ISOLATION
§2, gate G-8). It does not replace Phase 22 enforcement in the Backend, which was not complete when this was written; for the
current state see the status of SECURITY_AND_DATA_ISOLATION.md.

## 1. Verified starting point (PostgreSQL 16, fresh `db:deploy` of 41 migrations) — pre-activation baseline, 2026-11-23

| Fact | Evidence |
|---|---|
| No table has RLS enabled; no policy, no view, no `SECURITY DEFINER` function exists | `pg_class.relrowsecurity` 0 of 124 tables; `pg_policies` empty; `pg_views` 0; `pg_proc.prosecdef` none |
| The application connects as the **owner of every table** | `pg_tables.tableowner = medora` for all 138 public tables (incl. partitions) |
| In CI and Compose that role is a **superuser** | `pg_roles.rolsuper = true` for `medora` (the postgres image's `POSTGRES_USER`) |
| Consequence | A superuser bypasses RLS always, even with `FORCE ROW LEVEL SECURITY`; a non-superuser owner bypasses it unless `FORCE` is set. **No policy can protect anything until the application uses a separate non-owner, non-superuser role.** Proven by test 10 |
| Migrations and seeds run as the same role | `npm run db:deploy`, `db:seed` use `DATABASE_URL` |

## 2. Tenant-context requirements

The Backend↔PostgreSQL contract is **implemented** (#20, PR #61): `app.scope`, `app.hospital_id`,
`app.user_id`, `app.patient_id` and, while a patient registers, `app.registering_patient`, signed by `app.ctx_sig` (`backend/src/shared/database/tenant-context.ts`,
[`RLS_BACKEND_CONTRACT.md`](RLS_BACKEND_CONTRACT.md)). At the time of this design the names were still open.
The requirements it had to satisfy, and the tests prove why:

1. **Transaction-local only** (`set_config(name, value, true)` / `SET LOCAL`). A session-level setting
   survives on a pooled connection into the next request (test 8).
2. **Set inside the same transaction as the queries it scopes.** With Prisma's driver adapter, a query
   outside an explicit transaction runs on whichever pooled connection is free; the setting must be
   applied in an interactive `$transaction` that wraps the request's database work.
3. **Fail closed.** Missing, empty or malformed context resolves to NULL and matches no row (test 9).
4. **Server-derived.** The value comes from the Backend's resolved hospital context (Phase 22), never
   from a client.
5. **One hospital per session.** Doctors have at most one active employment and staff at most one
   active affiliation (DR-02, MRD-05 a), enforced by unique indexes (test 7), so resolution cannot be
   ambiguous. Hospital Admins with more than one hospital are unresolved by design.

## 3. Coverage inventory (128 tables, from the catalog)

The authoritative per-table list — class, primary key, ownership path, foreign-key parents, sensitivity,
expected behaviour and whether a policy is required — is **Appendix A**, generated from the catalog and
guarded by a test. The groupings below explain the patterns.

Legend — **H** `hospital_id` column, **R** `hospital_medical_record_id`, **P** `patient_id`, **D** doctor/employment.

### 3.1 Clinical, directly hospital-owned (policy: `hospital_id = context`) — 19 tables
`hospital_medical_records` (HP), `hospital_patient_states` (HRP, since `20261231100000`), `appointments`, `lab_orders`, `medical_records`,
`patient_doctor_assignments`, `prescriptions` (HRPD), `ai_conversations`, `conversations`,
`hospital_medical_record_conditions`, `notifications`, `patient_allergies`, `patient_clinical_alerts`,
`patient_documents`, `patient_medical_history`, `patient_medications`, `patient_notes`, `patient_studies`,
`patient_vital_signs` (HRP).

- SELECT/UPDATE/DELETE: `hospital_id = context`. INSERT/UPDATE `WITH CHECK` the same.
- **Legacy rows have `hospital_id IS NULL`** (Phase 21 assigned no owner). Under this policy they are
  invisible to every tenant (test "legacy rows"). Activation needs an owner-approved ownership mapping or
  an explicit legacy policy — **blocker B3**.
- Cross-hospital access is legitimate only through a grant or Break-Glass (DR-06, OD-04), neither built;
  those need their own policies later.
- `notifications` / `conversations` also have user-facing access (the patient app reads its own). A second, restrictive policy keeps a
  notice of a hospital to recipients who work there now, and to the patient it is about (`20261231100300`, ADR-065);
  patient-role sessions need a patient policy, not a hospital one.

### 3.2 Clinical children, ownership derived through a parent (policy: `EXISTS` parent in context) — 30 tables
`record_allergies`, `record_attachments`, `record_diagnoses`, `record_issue_reports`, `record_medications`,
`record_notes`, `record_timeline_events`, `record_treatment_plan_items`, `record_versions` → `medical_records`;
`lab_results`, `lab_specimens`, `lab_attachments`, `lab_timeline_events` → `lab_orders`;
`prescription_history_entries`, `prescription_notes`, `prescription_safety_warnings`,
`prescription_timeline_events` → `prescriptions`; `appointment_events`, `appointment_reschedule_proposals`
→ `appointments`; `ai_messages` → `ai_conversations`; `messages`, `conversation_participants`,
`conversation_shared_links`, `communication_access_requests` → `conversations`; `message_attachments`,
`message_flags`, `message_revisions` (since `20261231110300`) → `messages`; `notification_deliveries` → `notifications`; plus `files` (H) and
`report_exports` (via `files`).

- `EXISTS` policies cost a parent lookup per row; every parent FK is indexed. Measured on 2026-12-31 (#19):
  synthetic data, 4 hospitals, 200,000 orders with 600,000 results and 200,000 appointments with 600,000
  events; best of 4 runs, as the table owner and as the restricted role in scope `hospital`:

  | Query | PG 19 owner / role | PG 16 owner / role |
  |---|---|---|
  | Results of a page of 20 orders | 30 / 19 ms | 34 / 20 ms |
  | One analyte of one patient (lab trend) | 0.1 / 0.5 ms | 0.1 / 1.9 ms |
  | Events of a page of 20 appointments | 0.2 / 0.3 ms | 0.2 / 0.5 ms |
  | Newest 50 results of one analyte, no parent condition | 0.1 / 2,060 ms | 0.04 / 1,077 ms |

  A query that starts from the parent pays under 2 ms, so no copied `hospital_id` is needed. A query on the
  child alone can be slow (last line): PostgreSQL may check every parent row of the database first, whatever
  the `LIMIT`. The doctor dashboard had two such reads of `record_notes`, by author: 440 and 471 ms with
  400,000 notes. Migration `20261231030300_record_notes_author_indexes` gives them an index, and both take
  8 ms. **A new query on a child table needs a condition on its parent, or an index that finds few rows.**
- Two-level children (`message_attachments` → `messages` → `conversations`) chain two lookups.

### 3.3 Hospital operational data (policy: `hospital_id = context` for staff; separate read policies for discovery) — 17 tables
`clinics`, `clinic_operating_hours` (via `clinics`), `hospital_locations`, `hospital_departments`, `hospital_insurance_coverage`, `rooms`,
`resources`, `staff_shift_assignments`, `hospital_staff_affiliations`, `hospital_role_assignments` (H);
`doctor_employments`, `doctor_availability`, `doctor_time_off`, `published_slots` (HD); `hospitals`
(the tenant table itself); `audit_events`, `domain_events` (H, nullable).

- Patients legitimately read *other* hospitals' `hospitals`, `clinics`, `hospital_locations` and
  `published_slots` (discovery and booking, DR-09/DR-10): those need a separate SELECT policy for the
  patient role, limited to active hospitals.
- `doctor_availability`, `doctor_time_off`, `rooms`, `resources`, `staff_shift_assignments` keep legacy
  rows with no hospital (same B3 question).
- `audit_events` is append-only and partitioned (ADR-024); reading it across hospitals is a Platform
  Admin question (**OD-07**). Inserts must never be blocked by RLS — a failed audit insert loses the event.
- `domain_events` is the outbox, read by workers without a request context (see §5).

### 3.4 Patient-level data without a hospital column — 7 tables
`patients`, `patient_insurance`, `patient_chronic_conditions` (retired: only `system` since `20261231100000`),
`patient_access_grants`, `satisfaction_surveys`, `queue_entries`, `waiting_room_entries`.

- `patients` and the first two are part of the global identity (DR-03) — visible to any hospital that
  holds a record for the patient; a policy needs `EXISTS hospital_medical_records(patient, context)`.
- `patient_emergency_contacts` was one of them until `20261231100200` gave each contact its hospital (ADR-065).
- `queue_entries` and `waiting_room_entries` lacked a hospital column; PR #28 (#21) adds a direct,
  nullable `hospital_id`, so Appendix A classifies them as **Direct**. Existing rows stay unowned until
  an approved mapping (#17).
- `patient_access_grants` and `satisfaction_surveys` need a decision on whether they are hospital- or
  patient-owned.

### 3.5 Global, identity and platform data (no hospital policy) — 52 tables
Reference catalogues (`chronic_conditions`, `icd_codes`, `lab_test_catalogue`, `lab_analyte_specs`,
`medications`, `medication_monographs`, `medication_strengths`, `drug_interactions`, `insurance_providers`,
`specialties`, `visit_types`, `departments`, `holidays` (hospital-owned with RLS since `20261218100000`, #261; see Appendix A), `clinic_working_days` (hospital-owned with RLS since `20261218110000`, #261; see Appendix A), `permissions`, `roles`,
`role_permissions`, `permission_matrix_state`, `ai_prompt_templates`, `document_templates`, `policies` (hospital-owned with RLS since `20261219110000`, #261 D-261-02; see Appendix A),
`announcements` (hospital-owned with RLS since `20261219100000`, #261 D-261-01; see Appendix A), `platform_settings`, `platform_integrations`, `_conventions_reference`), identity and
per-user data (`users`, `user_*`, `sessions`, `trusted_devices`, `otp_codes`, `verification_tokens`,
`login_events`, `admin_profiles`, `admin_invitations`, `api_keys`, `ai_user_settings`,
`notification_preferences`, `idempotency_records`; `incident_bookmarks` has owner-only RLS since `20261206102000`), staff/doctor profiles
(`doctors`, `doctor_specialties`, `doctor_verification_documents`, `staff_members` — global people, hospital membership is via employment/affiliation), and
platform operations (`backups` — platform operators only since `20261206102000`) and per-owner reports (`saved_reports`, `scheduled_reports`, `scheduled_report_runs` — owner-only RLS since `20261206102000`; `report_exports` gains an owner boundary).

- No hospital policy. Per-user tables could later get `user_id = current user` policies; that is a
  separate, user-scoped design. `departments` is global today; a per-hospital variant
  already exists (`hospital_departments`). `holidays` gained a nullable `hospital_id` and the rooms
  policy shape in `20261218100000` (#261); its existing rows stay hospital-less legacy rows (#17).

## 4. Proposed policy shapes (proven in tests)

The proposal now creates a policy for **every Direct and Indirect table of Appendix A (68 tables)**;
a test asserts RLS is enabled with at least one policy on each. Behaviour is proven per pattern on
representative tables (below), not on each of the 68 individually.

| Pattern | Shape | Test |
|---|---|---|
| Direct | `USING / WITH CHECK (hospital_id = app_rls.current_hospital_id())` | 1, 2, 3, 9 |
| Indirect | `EXISTS (SELECT 1 FROM parent p WHERE p.id = fk AND p.hospital_id = ctx)` | 1, 2, 9 |
| Effective employment (DB-1 / F4) | `app_rls.effective_doctor_hospital(user)` — active employment, doctor not soft-deleted and practice not suspended, hospital ACTIVE and not deleted | 4–6 |
| Context accessor | transaction-local GUC; empty / malformed → NULL → no match | 8, 9 |
| Privileged access | none — only the owner/superuser bypass exists; an explicit policy needs OD-07 | 10 |
| Two-level indirect (`message_attachments`, `message_flags` → `messages` → `conversations`) | `EXISTS` join through both parents | coverage |
| Patient identity (`patients` + 3 children) | SELECT/UPDATE where an HMR exists for the context hospital; **no INSERT policy** (B8) | patient identity |
| Queue records (PR #28) | direct `hospital_id` | queue |
| Concurrency / pooling | transaction-local context on two connections | concurrency suite |

## 5. Operational paths that must keep working

- **Migrations and seeds** run as the owner role and are unaffected by RLS (owner bypass), which is what
  they need. The application role must be a *different* role for RLS to mean anything.
- **Background jobs and the outbox worker** run without a request: they either use a dedicated role with
  an explicit, audited policy, or run as the owner. Must be decided with Backend (F5 overlaps: a job must
  not inherit a request's context).
- **Audit writes** must never be refused (ADR-024 §4).
- **Patient app** sessions are not hospital-scoped (patient → resource): they need patient policies.

## 6. Activation blockers

| # | Blocker | Owner |
|---|---|---|
| B1 | Tenant-context contract (GUC name, where it is set, transaction wrapping in the Prisma adapter) — #20 | Backend + Database |
| B2 | A non-owner, non-superuser application role and grants, in every environment — #19 | Database + operations |
| B3 | Ownership of legacy rows with `hospital_id IS NULL` (mapping or explicit legacy policy) — #17 | Owner decision |
| B4 | OD-07 — Platform Admin / Hospital Admin access, incl. audit reads — #16 | Owner decision |
| B5 | Patient-role and discovery policies (§3.1, §3.3) — #19 | Database, after B1 |
| B6 | Hospital ownership for `queue_entries`, `waiting_room_entries` — #21 | Database, needs B3-style mapping |
| B8 | Creating a patient under RLS: a new patient has no HospitalMedicalRecord at insert time, so no identity policy can admit the INSERT; the flow (create patient + HMR, or a dedicated insert policy) needs a decision | Owner + Backend |
| B9 | The audit partition job needs DDL and cannot run as the runtime role (`DATABASE_ROLES.md` §4) | Database + Backend (decision) |
| B7 | **Resolved** — #18, [`OWNER_DECISIONS.md`](OWNER_DECISIONS.md) "Doctor lifecycle (#18)". A doctor on VACATION has clinical context. An unverified doctor may log in but has none; a suspended doctor has none; a terminated employment ends the login. The Backend enforces it (#60, #61). The historical proposal file allows VACATION and ignores verification | Decided |

## 7. Rollout plan (once B1–B4 are resolved)

1. Create the application role (no superuser, no BYPASSRLS, not owner); grant table privileges; keep
   migrations on the owner role.
2. Backend sets the context transaction-locally in every request transaction (B1), behind a flag.
3. One migration per pattern: enable RLS + policies, **without FORCE**, table group by table group,
   starting with §3.1; patient and discovery policies before the patient app is affected.
4. Run the isolation suite against the application role in CI; measure `EXISTS` policy cost on list
   endpoints.
5. Only then switch the application's `DATABASE_URL` to the non-owner role. Rollback: switch back to the
   owner role (instant, no data change), then drop policies in a corrective migration.

## 8. Test plan

Implemented (PostgreSQL 16, disposable): `rls-proposal.e2e-spec.ts` (16 tests, incl. coverage of all 68
tables, INSERT/DELETE both directions, FK boundary, queue, patient identity, two concurrent connections,
connection reuse), `rls-inventory.e2e-spec.ts` (inventory = catalog), `database-roles.e2e-spec.ts`
(runtime role), `database-statement-timeout.e2e-spec.ts` (7). Removing `ENABLE ROW LEVEL SECURITY` from
the proposal fails the 10 policy-dependent tests (verified). Original plan:

`backend/test/rls-proposal.e2e-spec.ts` (PostgreSQL 16, disposable `medora_test` only):
1 cross-hospital reads; 2 cross-hospital writes refused (`rowCount 0`, `42501`); 3 appointments;
4–6 effective employment with ended employment, suspended/deleted doctor, suspended/deleted hospital,
history retained; 7 no ambiguous resolution (`23505`); 8 pooled-connection context leak (transaction-local
vs session-level); 9 missing/empty/malformed context; legacy rows invisible; 10 no privileged policy,
owner/superuser bypass even with FORCE. Removing `ENABLE ROW LEVEL SECURITY` from the proposal makes the six
policy-dependent tests fail (verified), so they test PostgreSQL behaviour, not their own fixtures.

## 9. Owner decisions still required (no policy is invented meanwhile)

| Table | Holds | Decision needed | Until decided |
|---|---|---|---|
| `satisfaction_surveys` | A patient's rating of a doctor and visit (PHI) | **Decided (owner D-07, 2026-11-28):** hospital-owned, `hospital_id` derived from the rated appointment | RLS since `20261205122000`: that hospital (and system) reads; writes system only; the dashboard histogram stays aggregate. |
| `patient_access_grants` | A grant model (PHI) | **Decided (owner D-08, 2026-11-28):** keep, secured | RLS since `20261205123000` (reach through the patient's hospital records; granter = caller; no self-grant; revoke once). Still no backend code path. |
| `domain_events` | Outbox payloads with nullable hospital attribution | **Decided (owner D-09, 2026-11-28):** append-only for requests, relay under system | RLS since `20261205124000`: request scopes may only INSERT (hospital stamped from context); SELECT/UPDATE/DELETE system only. |

## Patient-scope reads (#84, migration `20261208100000_patient_scope_clinical_read_deny`)

Under `app.scope = 'patient'` the database admits only what the approved patient features read: `appointments`, `appointment_events`, `appointment_reschedule_requests`, `appointment_reschedule_proposals`, `patients` and `patient_insurance`, own rows only. Everything else clinical is denied on SELECT, UPDATE and DELETE:

- The 31 tables with a RESTRICTIVE `<t>_deny_patient_scope` policy (`20261205100000`) keep it. The migration additionally removes the patient arm from the PERMISSIVE `_read` policy of the 15 parents (`medical_records`, `prescriptions`, `patient_allergies`, `patient_medications`, `patient_clinical_alerts`, `patient_doctor_assignments`, `patient_documents`, `patient_medical_history`, `patient_notes`, `patient_studies`, `patient_vital_signs`, `hospital_medical_record_conditions`, `queue_entries`, `waiting_room_entries`, `hospital_medical_records`), so the denial no longer rests on one policy. Children inherit through the parent's `EXISTS`.
- `lab_results`, `lab_specimens`, `lab_attachments`, `lab_timeline_events` (parent `lab_orders` was still readable then) and `patient_chronic_conditions` (follows `patients_read`) gain an explicit `scope IS DISTINCT FROM 'patient'` term in `_read`.
- `app_rls.clinical_visible` is not redefined and `conversations_read` is unchanged. The policies inline their `CASE scope` (`20261205191000`), so no scope-specific function was needed: the patient `WHEN` arm is deleted.
- **NULL-hospital rows (#17), decision:** `lab_orders` denies a patient's own `hospital_id IS NULL` rows (the application never served them); `appointments` keeps admitting them because `GET /me/appointments`, the detail, cancel and the personal AI context return them today.
- **Pending owner confirmation (restrictive defaults):** `hospital_medical_records` denied (no patient-scope reader exists); `patient_allergies` / `patient_medications` denied (ADR-031 RA-031.1); the NULL-hospital choice above. `patient_emergency_contacts` is not named by #84 and is unchanged.
- **Side effect on `domain_events_publish` (`20261205124000`, unchanged):** its patient arm admits `hospital_id IS NULL OR EXISTS (hospital_medical_records ...)`; with the HMR unreadable under patient scope it is now NULL-hospital-only. Nothing breaks today (`PrismaOutbox` never sets `hospitalId`); a future patient-scope publisher that sets `hospital_id` is refused (fail-closed).
- `patient_emergency_contacts` stays readable by the patient: their own rows, whichever hospital recorded them (owner decision 2026-12-09).
- The migration sets `lock_timeout = 5s` and locks its 21 tables up front in a fixed order (`lab_orders`, its children, then the parents), so it fails cleanly instead of queueing behind a long query.
- **Lab orders, column restriction (#236, migration `20261231030200_patient_lab_order_status_view`).** Scope `patient` no longer reads `lab_orders`: its arm left `lab_orders_read` and `lab_orders_deny_patient_scope` was added. The patient reads the security-barrier view `patient_lab_order_status`: own rows of a signed patient context, not deleted, with a hospital, and only the columns the owner allowed (test name, category and specimen, status and its times, hospital). A patient treated at two hospitals sees their own orders from both: that is intended. The view runs as its owner, so its `WHERE` is the whole rule. Since `20261231090000_lab_order_isolation` that rule holds for **every** role, the table owner and the backup role included: no verified `patient` context, no row. Three readers use it through `src/shared/database/patient-lab-order-status.ts`: `GET /me/lab-orders`, the patient assistant's context and the lab id of a patient's notification. A new column needs an owner decision and a new migration. With `DATABASE_TENANT_CONTEXT` off (development and the owner-run tests) nothing sends a context, so `PrismaService.withContextOr` sets the patient's for those reads only; with it on, the request's own context decides and the code cannot choose one.
  - **Why owner's rights and not `security_invoker`.** An invoker view needs the caller to read the rows of `lab_orders`, which is what scope `patient` lost: RLS hides rows, not columns, so the clinical columns would be readable again. The view therefore keeps `security_barrier` and its own complete rule.
  - **Why no separate view-owner role.** Such a role would be bound by RLS on `lab_orders`, so it would need `BYPASSRLS` or a policy of its own, and `migrate deploy` would need the right to create cluster roles, which a managed PostgreSQL may refuse. The view and the table keep one owner. If the view gets another owner, or the table is put under `FORCE`, the view returns nothing; it does not open.
  - **What is checked.** `patient-scope-postapply-check.sql` check 6 fails on a second way in, another owner, `FORCE`, membership of the runtime role in the owner, any grant beyond `SELECT`, any other view over the lab tables, and any new `SECURITY DEFINER` function whose text names a lab table and that the runtime role may execute. `retention_dry_run` reaches `lab_orders` through its registry, so that check does not see it; it returns only a total and the oldest date for the caller's own hospital (ADR-058), and a test holds it to that. Tests: `backend/test/lab-order-isolation.e2e-spec.ts`.
- **Lab orders, staff category (migration `20261231090000_lab_order_isolation`).** In scope `hospital` the hospital match is not enough: `lab_orders_staff_category` (RESTRICTIVE, all commands) also requires an active, not deleted account whose category is doctor or laboratory, the two whose ceiling holds `labs.review` (`src/shared/authz/authz-policy.ts`; a test compares them). Nurse, pharmacy, reception, administrator, a patient's account and a scope without a known account read and write nothing. A live controlled-access grant for `labs` still opens the granted patient's orders at the granted hospital, for reading only. The children are read with their parent; to write them (`<child>_staff_category_insert/_update/_delete`) the account itself must be of such a category. `files_lab_attachment_category` applies the same to `files` rows of kind `lab_attachment`; the uploader keeps their own. **Not narrowed:** laboratory staff read every lab order of their hospital in the database. ADR-054 O7 ("assigned lab orders only") needs an assignment source that does not exist yet (ADR-063, proposed). The API gives laboratory accounts no lab order today.
- **Appointments, column restriction: not done, needs a design choice (#236).** The hidden values are free text in shared columns (`reason`, `notes`, `cancelled_reason`, `appointment_events.reason`, `decision_reason`), shown only when the patient wrote them. The application applies that rule today. Taking the base row away from scope `patient`, as for lab orders, also takes away the patient's own cancellation and reschedule request, whose `UPDATE` / `INSERT` policies and child-table policies need to read the parent row.

Pre-apply check `prisma/roles/patient-read-deny-preapply-check.sql`; rollback `prisma/rollbacks/20261208100000_patient_scope_clinical_read_deny.down.sql`; tests `test/rls-patient-scope-read-deny.e2e-spec.ts`.


## What belongs to one hospital (migrations `20261231100000` to `20261231100200`, `20261231100500` and `20261231110300`)

DR-03 gives every hospital its own Medical Record of a patient, and OD-12 lets staff take part in a conversation only
where they work now. Since these migrations the database holds both rules:

- **Removing a patient** is `hospital_medical_records.deleted_at`. The row stays readable in its own hospital, so that
  the removal can be explained and undone; the care team of a removed record is empty, and a hospital that removed the
  patient changes nothing of the shared identity (`<table>_live_record_*` on `patients`, `patient_insurance`,
  `patient_emergency_contacts`, `patient_access_grants`).
- **A removal waits for the critical results.** The trigger `hospital_medical_records_removal_guard` (`20270102100400`) refuses it while a critical
  result of the patient at that hospital is unreviewed, or has a critical value that came after the review.
- **Status, risk level and medical notes** are `hospital_patient_states`, one row per record, read and written only in its own hospital.
  It is its own table because an approved `identity` grant lets a doctor of another hospital read the record row, and
  the grant does not cover a clinical judgement. `patients.status`, `patients.risk_level` and `patients.deleted_at` are
  refused to every scope but `system` (trigger `patients_a_shared_state_guard`), and `patients.medical_notes` takes no text at all. A risk level changes only together with
  who assessed it and when, and never back to `not_assessed` (trigger `hospital_patient_states_risk_guard`, `20270102100100`).
- **Chronic conditions** are `hospital_medical_record_conditions`. `patient_chronic_conditions` is kept and closed.
- **Emergency contacts** belong to the record of the hospital that recorded them (ADR-065). The restrictive policy
  `patient_emergency_contacts_one_hospital` limits scope `hospital` to its own rows for every command. No approved grant
  opens them, `identity` included. A contact without a hospital is read by the patient only.
- **A conversation between colleagues** has `conversations.staff_hospital_id`. Everything of it (participants, messages,
  attachments, flags, links, names) needs scope `hospital` of that hospital and a live employment, affiliation or role
  there, looked up when the statement runs. **One about a patient asks for more** (`20270102100200`): somebody in it treats the patient there today, and the
  reader is that doctor or was asked in, and is not a doctor whose care of the patient has ended since they joined. An open assignment that names no hospital is neither: it treats nobody and keeps nobody out. The context alone is not enough, because it is signed before the statement.
  A file that was sent in a conversation follows the conversation, for its uploader too, and nobody attaches a file that
  they cannot read. A participant's seat is never handed to another account by an update.
- **The unread numbers of the badge** come from one function, `app_rls.my_badge_counts` (`20261231110000`), and not from
  the policies. It is `SECURITY DEFINER`, so it applies the rules above itself: person and hospital come from the signed
  context only, the argument is refused for anybody else, and the employment is looked up when the statement runs.
  For every other scope it gives no row, and the count is made under the policies. A change of the policies of
  `notifications`, `conversations` or `conversation_participants` must change it too:
  `rls-hospital-isolation.e2e-spec.ts` compares both counts for everybody in every context.
- **Who treats the patient** (ADR-065): only the Hospital Admin of the row's hospital, looked up when the statement runs, adds a
  `consulting` row of `patient_doctor_assignments`, in their own name and for a doctor employed there now, or ends a live one. They can
  change nothing else of it (the trigger `patient_doctor_assignments_only_ends`) and not bring it back. A
  doctor writes their own `primary` row for the patient whom the same transaction registers. Everything else, and every delete, is
  `system` (restrictive policies `patient_doctor_assignments_who_assigns`, `…_who_ends`, `…_who_deletes`).
- `platform` reads messages between colleagues only with an approved access request, as before. An account that once took
  part gets nothing from that.
- **The text an edit replaces** is kept in `message_revisions` (`20261231110300`), for a conversation between colleagues and for
  one with a patient. The author adds it, with the text the message has at that moment, in a conversation that they may open and
  that is open, in their own hospital or record. No scope, `system` included, reads, changes or deletes a row; it goes only with
  its message. The insert policy uses the functions of `20261231090500`, so this migration is rolled back before that one.

The application holds the same rules in its queries, because the table owner (and any environment without the restricted
role) is not bound by policies. Tests: `test/hospital-isolation.e2e-spec.ts` (HTTP, both roles),
`test/rls-hospital-isolation.e2e-spec.ts` (SQL as the restricted role), `test/hospital-isolation-migrations.e2e-spec.ts`.


## Appendix A — Per-table RLS coverage (generated from the PostgreSQL catalog)

Generated from a fresh `db:deploy` of 42 migrations (incl. `20261123130000_queue_hospital_ownership`, PR #28), then updated for the multi-hospital enforcement migrations (`20261124100000`–`20261124130000`: four new tables, `roles.hospital_id`; RLS now **enforced** — see §5 and `rls-runtime-role.e2e-spec.ts`). Updated 2026-11-28 for the owner-approved D-02…D-12 migrations (`20261205100000`–`20261205191000`): **132 tables**, each listed once: Direct 39, Global/reference 36, Indirect 34, Internal/system 23, Unresolved 0. `backend/test/rls-inventory.e2e-spec.ts` fails if a table is added, removed or listed twice. Updated 2026-12-06 for ADR-053 (`20261206100000` global hospital policy, `20261206101000` remaining RLS): eight more tables carry policies, the clinical-content tables carry the clinical-actor restriction, and the **Policy** column now reads "Yes" exactly when the table has Row-Level Security and at least one permissive policy (rows made stale by `20261205120000` corrected) — `rls-inventory.e2e-spec.ts` checks it against the catalog. Updated 2026-12-06 for `20261206102000_reports_bookmarks_backups_rls` (owner decision): `saved_reports`, `scheduled_reports`, `scheduled_report_runs`, `incident_bookmarks` and `backups` now carry policies; `saved_reports` and `scheduled_reports` are reclassified Global/reference -> Internal/system (they hold per-owner data).

**Audit of tenant-owned tables (2026-12-06, catalog of a fresh deploy).** Every table with a `hospital_id` or `patient_id` column has RLS enabled and at least one permissive policy, with one exception. Tables without a permissive policy: (a) `legacy_clinical_entries` — RLS enabled and deliberately no policy (deny-all for the runtime role; D-12 provenance ledger, owner/operator only); (b) the shared reference/configuration catalogues, none of which has a `hospital_id` or `patient_id` column (`_conventions_reference`, `ai_prompt_templates`, `announcements`, `chronic_conditions`, `clinic_working_days`, `departments`, `doctor_specialties`, `document_templates`, `drug_interactions`, `holidays`, `icd_codes`, `insurance_providers`, `lab_analyte_specs`, `lab_test_catalogue`, `medication_monographs`, `medication_strengths`, `medications`, `policies`, `specialties`, `visit_types`) — the same for every hospital by design (the global baseline, ADR-053). **FORCE ROW LEVEL SECURITY is used on no table (0 of 127 RLS tables)**: the migration/owner role bypasses RLS by design (seeds, fixtures, migrations) and the application connects as a non-owner, `NOBYPASSRLS` role, for which RLS is always enforced (section 1, test 10). This is the documented exception to "enabled and forced"; adopting FORCE is an owner decision (it would subject the owner role and its migrations to the policies).

| Table | Class | PK | Ownership path | FK parents | Sensitivity | Expected RLS behaviour | Policy |
|---|---|---|---|---|---|---|---|
| `_conventions_reference` | Internal/system | id | — | — | Operational | No hospital policy; per-user or system access | No |
| `admin_invitations` | Internal/system | id | — | roles, users | Operational | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `admin_profiles` | Global/reference | id | — | users | PII | SELECT: `system`/`platform` or own row (`user_id` = context user); writes: `system`/`platform` (D9, `20261206101000`, ADR-053) | Yes |
| `ai_conversations` | Direct | id | hospital_id | hospital_medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; plus a patient/participant policy for the patient app | Yes |
| `ai_messages` | Indirect | id | ai_conversations | ai_conversations | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `ai_prompt_templates` | Global/reference | id | — | — | Reference | Read-only for the runtime role: `ai_prompt_templates_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `ai_user_settings` | Global/reference | user_id | — | users | PII | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `announcements` | Direct | id | hospital_id | hospitals, users | Operational | ALL: hospital_id = context (USING and WITH CHECK); system/platform all rows; legacy NULL rows per #17 (#261, D-261-01, ADR-062, 20261219100000) | Yes |
| `api_keys` | Internal/system | id | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `appointment_events` | Indirect | id | appointments | appointments, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `appointment_reschedule_proposals` | Indirect | id | appointments | appointments, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `appointment_reschedule_requests` | Direct | id | hospital_id (= its appointment's) | appointments, published_slots, users | PHI | SELECT: parent appointment visible and same hospital; INSERT/UPDATE: parent clinically writable; DELETE: system only (migration 20261126100000, ADR-049). Patient scope (#86, 20261208110000): INSERT only `pending` with no decision fields and `requested_by` NULL or own; UPDATE (BEFORE UPDATE trigger) only `pending` to `withdrawn`/`superseded` with `decided_at` set, `decided_by` NULL, `decision_reason` NULL or `expired`, no other column changed. All scopes: a decided row never changes (bar `updated_at` and the SET NULL of `requested_by`/`decided_by`) | Yes |
| `appointments` | Direct | id | hospital_id | departments, doctor_employments, doctors, hospital_departments, hospital_medical_records, patients, published_slots, users, visit_types | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 | Yes |
| `audit_events` | Internal/system | id,occurred_at | hospital_id (nullable attribution) | — | Audit | INSERT from any scope, attribution checked (20261125091000); SELECT scoped by hospital (OD-07); no UPDATE/DELETE grant; partitions owner-only with RLS (20261125090000); retention only by the audit maintenance role (20261125100000, H1) | Yes |
| `backups` | Internal/system | id | — | users | Secret | ALL: `system`, or `platform` scope for a user with an active `platform_admin_grants` row (`app_rls.platform_operator_ctx`); never a hospital scope, never a hospital admin (`20261206102000`, ADR-053) | Yes |
| `chronic_conditions` | Global/reference | id | — | — | Reference | Read-only for the runtime role: `chronic_conditions_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `clinic_operating_hours` | Indirect | id | clinics | clinics, users | Operational | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `clinic_working_days` | Direct | id | hospital_id | hospitals | Operational | SELECT: hospital_id = context or hospital_id IS NULL (the platform-wide default week); INSERT/UPDATE/DELETE: hospital_id = context; system/platform all rows; legacy NULL rows per #17 (#261, 20261218110000) | Yes |
| `clinics` | Direct | id | hospital_id | hospitals | Operational | ALL for staff: hospital_id = context; plus patient discovery SELECT (active hospitals only) | Yes |
| `communication_access_requests` | Indirect | id | conversations | conversations, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `conversation_participants` | Indirect | conversation_id,user_id | conversations | conversations, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); care conversations: its two parties only, in its own hospital and record (#203) | Yes |
| `conversation_shared_links` | Indirect | id | conversations | conversations, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `conversations` | Direct | id | hospital_id | hospital_medical_records, patients | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; plus a patient/participant policy for the patient app; a patient's conversation with the care team (`20261231060000`, `20261231090500`, #203) opens only to its two parties, in its own hospital and record; a conversation between colleagues only to current staff of `staff_hospital_id` (`20261231100100`) | Yes |
| `departments` | Global/reference | id | — | staff_members | Reference | No policy; read-only reference for the runtime role | No |
| `doctor_availability` | Direct | id | hospital_id | doctor_employments, doctors | Operational | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 | Yes |
| `doctor_employments` | Direct | id | hospital_id | doctors, hospital_departments, hospitals | Operational | ALL: hospital_id = context | Yes |
| `doctor_specialties` | Global/reference | doctor_id,specialty_id | — | doctors, specialties | PII | Read-only for the runtime role: `doctor_specialties_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `doctor_time_off` | Direct | id | hospital_id | doctor_employments, doctors | Operational | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 | Yes |
| `doctor_verification_documents` | Global/reference | id | — | doctors, files, users | PII | ALL: `system`/`platform`, or the doctor the document describes (`app_rls.own_doctor_ctx`); outside `system`/`platform` a document is filed undecided and its decision/check columns never change (trigger, review G-M1) (D9, `20261206101000`, ADR-053) | Yes |
| `doctors` | Global/reference | id | — | departments, users | PII | SELECT: any verified context (cross-hospital directory); INSERT/DELETE: `system`/`platform`; UPDATE writes: `system`/`platform` or own row, `user_id` not re-pointable (USING = read rule, for the `FOR NO KEY UPDATE` schedule lock). Outside `system`/`platform`, `verified_by`/`practice_status` are fixed and verification may only reopen to `pending` (trigger, review G-M1). Hospital-filtered read: owner decision (ADR-053, Blocked) (D9, `20261206101000`) | Yes |
| `document_templates` | Global/reference | id | — | users | Reference | No policy; read-only reference for the runtime role | No |
| `domain_events` | Internal/system | id | hospital_id (nullable attribution) | hospitals | Audit | INSERT by request scopes with the hospital stamped from context; read/claim/update/delete by the relay under system only (D-09, `20261205124000`) | Yes |
| `drug_interactions` | Global/reference | id | — | medications | Reference | Read-only for the runtime role: `drug_interactions_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `files` | Direct | id | hospital_id | hospitals, users | Operational | ALL: hospital_id = context; legacy NULL files need a policy decision (#17); RESTRICTIVE: a `lab_attachment` row only for a doctor or laboratory account of the hospital, its uploader, or `system` (`20261231090000`); a `message_attachment` row that was sent only to those who may open the conversation, and a clinical file that a hospital holds only in the context of that hospital, its uploader included (`20261231100100`) | Yes |
| `holidays` | Direct | id | hospital_id | hospitals | Operational | ALL: hospital_id = context (USING and WITH CHECK); system/platform all rows; legacy NULL rows per #17 (#261, 20261218100000) | Yes |
| `hospital_departments` | Direct | id | hospital_id | departments, hospitals | Operational | ALL for staff: hospital_id = context; plus patient discovery SELECT (active hospitals only) | Yes |
| `hospital_insurance_coverage` | Direct | id | hospital_id | hospitals, insurance_providers | Operational | ALL for staff: hospital_id = context; plus patient discovery SELECT (active hospitals only) | Yes |
| `hospital_locations` | Direct | id | hospital_id | hospitals | Operational | ALL for staff: hospital_id = context; plus patient discovery SELECT (active hospitals only) | Yes |
| `hospital_medical_record_conditions` | Direct | id | hospital_id | chronic_conditions, hospital_medical_records, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `exceptional_access_grants` | Direct | id | hospital_id | hospital_medical_records, hospitals, patients, users | PHI | ALL: own hospital or own request (requester_user_id = context user); decided by the owning Hospital Admin | Yes |
| `information_requests` | Direct | id | target_hospital_id | hospital_medical_records, hospitals, patients, users | PHI | ALL: target hospital or own request; decided by the owning Hospital Admin | Yes |
| `hospital_medical_records` | Direct | id | hospital_id | hospitals, patients | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `hospital_patient_states` | Direct | hospital_medical_record_id,hospital_id,patient_id | hospital_id | hospital_medical_records | PHI | SELECT/INSERT/UPDATE: hospital_id = context, or `system`; nothing for `patient` and `platform`; no DELETE policy (`20261231100000`) | Yes |
| `hospital_role_assignments` | Direct | id | hospital_id | doctor_employments, hospital_staff_affiliations, hospitals, roles, users | Operational | ALL: hospital_id = context | Yes |
| `hospital_staff_affiliations` | Direct | id | hospital_id | hospital_departments, hospitals, staff_members | Operational | ALL: hospital_id = context | Yes |
| `hospitals` | Direct | id | id (tenant table) | — | Operational | ALL for staff: hospital_id = context; plus patient discovery SELECT (active hospitals only) | Yes |
| `icd_codes` | Global/reference | id | — | — | Reference | Read-only for the runtime role: `icd_codes_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `idempotency_records` | Internal/system | id | — | users | PHI (cached responses) | ALL: the caller's own rows (`user_id = app.user_id`) or `system` (the expiry sweep); no context sees nothing (20261125101000, M1) | Yes |
| `incident_bookmarks` | Internal/system | id | — | users | Operational | ALL: `system`, or the owner (`owner_id` = context user) in `platform` scope or as staff of the context hospital, holding `logs.view`. Owner-only: the schema has no incident-participant model (`20261206102000`, ADR-053) | Yes |
| `insurance_providers` | Global/reference | id | — | — | Reference | No policy; read-only reference for the runtime role | No |
| `lab_analyte_specs` | Global/reference | id | — | lab_test_catalogue | Reference | Read-only for the runtime role: `lab_analyte_specs_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `lab_attachments` | Indirect | id | lab_orders | files, lab_orders, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84: `_read` also requires scope other than `patient`.** **#236 (`20261231090000`): in scope `hospital` only an active doctor or laboratory account writes.** | Yes |
| `lab_orders` | Direct | id | hospital_id | departments, doctor_employments, doctors, hospital_departments, hospital_medical_records, lab_test_catalogue, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#236: scope `patient` denied; the patient reads the view `patient_lab_order_status`. `hospital` scope only for doctor and laboratory accounts, or a `labs` grant (`20261231090000`).** | Yes |
| `lab_results` | Indirect | id | lab_orders | lab_analyte_specs, lab_orders, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84: `_read` also requires scope other than `patient`.** **#236 (`20261231090000`): in scope `hospital` only an active doctor or laboratory account writes.** | Yes |
| `lab_specimens` | Indirect | lab_order_id | lab_orders | lab_orders, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84: `_read` also requires scope other than `patient`.** **#236 (`20261231090000`): in scope `hospital` only an active doctor or laboratory account writes.** | Yes |
| `lab_test_catalogue` | Global/reference | id | — | — | Reference | Read-only for the runtime role: `lab_test_catalogue_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `lab_timeline_events` | Indirect | id | lab_orders | lab_orders, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84: `_read` also requires scope other than `patient`.** **#236 (`20261231090000`): in scope `hospital` only an active doctor or laboratory account writes.** | Yes |
| `legacy_clinical_entries` | Internal/system | id | — (verbatim `source_hospital_id`) | — | PHI | Append-only provenance ledger for D-12; RLS enabled with no policy — owner/operator only (`20261205145000`) | No |
| `legal_holds` | Direct | id | hospital_id | hospitals, retention_policies | PHI | SELECT only: hospital-scope holds (`scope='hospital'`, hospital_id NOT NULL) are readable by system scope or by the hospital whose id matches the context (a hospital never reads another hospital's holds or reasons); platform-scope holds (`scope='platform'`, hospital_id NULL, patient/user subjects) only by a system scope acting for an active platform administrator (`retention_is_platform_admin`); no write policy — placed (`place_legal_hold`, `place_platform_legal_hold`) and released (`release_legal_hold`, never by the placer) only by SECURITY DEFINER functions (signed system scope + platform admin), each change recorded in `app_rls_private.privileged_operations`; append-only by trigger (D-07, `20261206150000`, `20261206155000`) | Yes |
| `login_events` | Internal/system | id | — | users | Operational | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `medical_records` | Direct | id | hospital_id | appointments, departments, doctor_employments, doctors, hospital_departments, hospital_medical_records, patients | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `medication_monographs` | Global/reference | medication_id | — | medications | Reference | Read-only for the runtime role: `medication_monographs_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `medication_strengths` | Global/reference | id | — | medications | Reference | Read-only for the runtime role: `medication_strengths_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `medications` | Global/reference | id | — | — | Reference | Read-only for the runtime role: `medications_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `message_attachments` | Indirect | id | messages → conversations | files, messages | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); refused on a care conversation (#203) | Yes |
| `message_flags` | Indirect | id | messages → conversations | messages, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `message_revisions` | Indirect | id | messages → conversations | messages, users | PHI | INSERT only, by the author of the message, with its present text, in a conversation that is open to them (`20261231110300`); no SELECT, UPDATE or DELETE policy for any scope | Yes |
| `messages` | Indirect | id | conversations | conversations, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); care conversations: its two parties only, no write after it closed, nothing for `platform` (#203) | Yes |
| `notification_deliveries` | Indirect | id | notifications | notifications | PHI | Scope `system`, or a notice the caller can read (`20261231100300`) | Yes |
| `notification_preferences` | Global/reference | user_id | — | users | PII | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `notifications` | Direct | id | hospital_id | appointments, hospital_medical_records, lab_orders, medical_records, patients, prescriptions, users | PHI | The recipient's own rows, and of a hospital's notices only those of the hospital where they work; a patient: those about themselves (`20261231100300`). Written and deleted by the jobs (`system`) | Yes |
| `otp_codes` | Internal/system | id | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `patient_access_grants` | Indirect | id | patients → hospital_medical_records | patients, roles, users | PHI | Reach through the patient's hospital records; granter is the caller, no self-grant, revoke once, never delete (D-08, `20261205123000`) | Yes |
| `patient_account_link_codes` | Internal/system | id | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `patient_allergies` | Direct | id | hospital_id | hospital_medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_chronic_conditions` | Indirect | patient_id,condition_id | patients (retired) | chronic_conditions, patients, users | PII/PHI | RESTRICTIVE: `system` only (`20261231100000`); the conditions of a chart are `hospital_medical_record_conditions` | Yes |
| `patient_clinical_alerts` | Direct | id | hospital_id | hospital_medical_records, patients | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_doctor_assignments` | Direct | id | hospital_id | doctor_employments, doctors, hospital_medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** RESTRICTIVE: written by the Hospital Admin of the hospital (`consulting`), a registration or `system` (`20261231100500`) | Yes |
| `patient_documents` | Direct | id | hospital_id | files, hospital_medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_emergency_contacts` | Direct | id | hospital_id | hospital_medical_records, patients | PII/PHI | ALL: hospital_id = context (`patient_emergency_contacts_one_hospital`, ADR-065); the patient reads their own; a row without a hospital: `system` and the patient | Yes |
| `patient_insurance` | Indirect | id | patients → hospital_medical_records | insurance_providers, patients | PII/PHI | SELECT where an HMR exists for the context hospital; global identity (DR-03); writes via identity flows; the encrypted number and its digest change only under scope `system` or as the owner (trigger, #410) | Yes |
| `patient_medical_history` | Direct | id | hospital_id | hospital_medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_medications` | Direct | id | hospital_id | doctors, hospital_medical_records, patients, prescriptions | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_notes` | Direct | id | hospital_id | hospital_medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_studies` | Direct | id | hospital_id | hospital_medical_records, lab_orders, patients | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patient_vital_signs` | Direct | id | hospital_id | hospital_medical_records, medical_records, patients, users | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `patients` | Indirect | id | hospital_medical_records (patient_id) — visible where the hospital holds a record | doctors, users | PII/PHI | SELECT where an HMR exists for the context hospital; global identity (DR-03); writes via identity flows | Yes |
| `permission_matrix_state` | Internal/system | id | — | users | Operational | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `permissions` | Global/reference | id | — | — | Reference | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `platform_integrations` | Internal/system | id | — | users | Secret | ALL: `system` or `platform` scope (encrypted credentials; D9, `20261206101000`, ADR-053) | Yes |
| `ownership_assignments` | Internal/system | id | hospital_id (evidence of an assignment, append-only) | hospitals, users | Operational | ALL: system scope only (backfill evidence); one row per assigned row; filling a legacy NULL `hospital_id` anywhere (except `files` adoption) requires a matching row (20261125102000, M2) | Yes |
| `platform_admin_grants` | Internal/system | id | — (platform scope, OD-07) | users | Operational | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `platform_settings` | Internal/system | key | — | users | Operational | SELECT: any verified context (scope or user); INSERT/UPDATE/DELETE: `system` or `platform`. Readers outside a request use `runAsSystem` (D9, `20261206101000`, ADR-053) | Yes |
| `job_dead_letters` | Internal/system | id | — | users (`replayed_by`, SET NULL) | Operational (sanitized, no PHI) | ALL: `system` scope only; the dead-letter store runs every statement under `runAsSystem` (D9, `20261206101000`, ADR-053) | Yes |
| `job_schedule_leases` | Internal/system | job_name, slot_start | — | — | Operational (job name, slot time, instance label; no PHI) | ALL: `system` scope only; the schedule-lease store runs every statement under `runAsSystem` (D9, `20261206101000`, ADR-053) | Yes |
| `legacy_record_decisions` | Internal/system | id | hospital_id (of a decision to assign or to take back, append-only) | hospitals | Operational | No permissive policy: no context of the application reads or writes it. Written by `app_rls_private.assign_legacy_record`, `leave_legacy_record` and `withdraw_legacy_conversation`, as the owner; append-only by trigger (`20270102100300`, [LEGACY_RECORDS.md](LEGACY_RECORDS.md)) | No |
| `policies` | Direct | id | hospital_id | hospitals, users | Operational | ALL: hospital_id = context (USING and WITH CHECK); system/platform all rows; legacy NULL rows per #17; (title, version) unique per hospital, legacy rows platform-wide (#261, D-261-02, ADR-062, 20261219110000) | Yes |
| `prescription_history_entries` | Indirect | id | prescriptions | prescriptions | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `prescription_notes` | Indirect | id | prescriptions | prescriptions, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `prescription_safety_warnings` | Indirect | id | prescriptions | prescriptions, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `prescription_timeline_events` | Indirect | id | prescriptions | prescriptions, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `prescriptions` | Direct | id | hospital_id | departments, doctor_employments, doctors, hospital_departments, hospital_medical_records, medical_records, medications, patients | PHI | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17; RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `published_slots` | Direct | id | hospital_id | doctor_employments, hospitals | Operational | ALL for staff: hospital_id = context; plus patient discovery SELECT (active hospitals only) | Yes |
| `queue_entries` | Direct | id | hospital_id | hospitals, patients, rooms | PII/PHI | ALL: hospital_id = context; legacy NULL rows per #17; ticket unique per (hospital_id, ticket, `service_day`), the hospital-local day set by trigger from `hospitals.timezone` (#275, `20261212110000`; legacy NULL rows keep the old global UTC-day rule) **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
| `record_allergies` | Indirect | id | medical_records | medical_records | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_attachments` | Indirect | id | medical_records | files, medical_records, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_diagnoses` | Indirect | id | medical_records | icd_codes, medical_records, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_issue_reports` | Indirect | id | medical_records | medical_records, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) | Yes |
| `record_medications` | Indirect | id | medical_records | medical_records, prescriptions | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_notes` | Indirect | id | medical_records | medical_records, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_timeline_events` | Indirect | id | medical_records | medical_records, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_treatment_plan_items` | Indirect | id | medical_records | medical_records | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `record_versions` | Indirect | id | medical_records | medical_records, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK); RESTRICTIVE: `hospital` scope of an admin/reception account reads only through controlled access and writes nothing (`20261206100000`, ADR-053) | Yes |
| `report_exports` | Indirect | id | files | files, users | PHI | ALL: EXISTS parent row in context hospital (USING and WITH CHECK) AND, RESTRICTIVE, `system` or the requester holding `appointments.manageOwn` (`20261206102000`, ADR-053) | Yes |
| `resources` | Direct | id | hospital_id | departments, hospital_departments, hospitals | Operational | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 | Yes |
| `retention_evaluation_items` | Direct | id | hospital_id | retention_evaluations | Operational | SELECT only: system scope, or hospital_id = context; no write policy — written only by `retention_dry_run()` (SECURITY DEFINER); append-only by trigger (D-07, `20261206150000`) | Yes |
| `retention_evaluations` | Direct | id | hospital_id | hospitals, retention_policies | Operational | SELECT only: system scope, or hospital_id = context; no write policy — written only by `retention_dry_run()`; append-only, `mode` is `dry_run` only (D-07, `20261206150000`) | Yes |
| `retention_policies` | Global/reference | category | — | — | Operational | Readable by every context; no write policy — the runtime role cannot change a period (D-10, `20261205150000`) | Yes |
| `retention_sources` | Global/reference | category,source_table | — | retention_policies | Operational | Readable by every context; no write policy — the registry changes by migration only (D-07, `20261206150000`) | Yes |
| `retired_patient_notes` | Internal/system | id | hospital_medical_record_id (on evidence or by decision) | hospital_medical_records, patients | PHI | No permissive policy: no context of the application reads or writes it (`20270102100100`, [LEGACY_RECORDS.md](LEGACY_RECORDS.md)) | No |
| `role_permissions` | Global/reference | role_id,permission_id | — | permissions, roles, users | Reference | SELECT: any verified context; writes: `system`/`platform`, or `hospital` scope for its own custom roles (`20261205120000`). Global policy (`20261206100000`, ADR-053): a custom-role grant stays inside the base category ceiling (`app_rls.permission_ceiling`); no non-admin system role holds a platform-only capability | Yes |
| `roles` | Internal/system | id | hospital_id (custom roles only; system roles NULL) | hospitals, roles | Reference | SELECT: any verified context; writes: `system`/`platform`, or `hospital` scope for its own hospital's custom roles (`20261205120000`). Global policy (`20261206100000`, ADR-053): a custom role derives from doctor/nurse/reception/laboratory/pharmacy and its base cannot change | Yes |
| `rooms` | Direct | id | hospital_id | departments, hospital_departments, hospitals | Operational | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 | Yes |
| `satisfaction_surveys` | Direct | id | hospital_id (derived from the appointment) | appointments, doctors, hospitals, patients | PHI | That hospital and system read; writes system only; trigger derives hospital and rejects a mismatched patient/doctor (D-07, `20261205122000`) | Yes |
| `saved_reports` | Internal/system | id | — | users | Operational | ALL: `system`, or the owner in `platform` scope / as staff of the context hospital, holding `appointments.manageOwn` (`20261206102000`, ADR-053) | Yes |
| `scheduled_report_runs` | Internal/system | id | — | scheduled_reports | Operational | SELECT: as the parent report's owner; INSERT/UPDATE/DELETE: `system` only (`20261206102000`, ADR-053) | Yes |
| `scheduled_reports` | Internal/system | id | — | users | Operational | ALL: `system`, or the owner in `platform` scope / as staff of the context hospital, holding `appointments.manageOwn` (`20261206102000`, ADR-053) | Yes |
| `sessions` | Internal/system | id | — | users | Secret | The account itself, platform, a hospital for its own staff, or system (D-02, `20261205120000`; see IDENTITY_TABLE_PROTECTION.md) | Yes |
| `specialties` | Global/reference | id | — | specialties | Reference | Read-only for the runtime role: `specialties_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `staff_members` | Global/reference | id | — | departments, users | PII | SELECT: any verified context (shared staff pool a Hospital Admin affiliates from); writes: `system`/`platform`. Hospital-filtered read: owner decision (ADR-053, Blocked) (D9, `20261206101000`) | Yes |
| `staff_shift_assignments` | Direct | id | hospital_id | hospital_staff_affiliations, staff_members | Operational | ALL: hospital_id = context (USING and WITH CHECK); legacy NULL rows per #17 | Yes |
| `trusted_devices` | Internal/system | id | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `user_activity_log` | Global/reference | id | — | users | PII | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `user_credentials` | Internal/system | user_id | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `user_integrations` | Global/reference | user_id,integration | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `user_interface_preferences` | Global/reference | user_id | — | users | PII | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `user_permissions` | Global/reference | user_id,permission_id | — | permissions, users | PII | SELECT: `system`/`platform` or own rows; writes: `system`/`platform` only (`20261205120000`) — platform-level, never hospital configuration; the resolver caps overrides by the category ceiling (ADR-053) | Yes |
| `user_settings` | Global/reference | user_id | — | users | PII | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `users` | Global/reference | id | — | roles | PII | Visibility by relationship (self, staff, own patients, doctor directory, grants, co-participants); privileged columns change only under system/platform (D-02, `20261205120000`, `20261205126000`; see IDENTITY_TABLE_PROTECTION.md) | Yes |
| `verification_tokens` | Internal/system | id | — | users | Secret | Identity/self rows: own rows by context user, `system`/`platform` as the migration states (`20261205120000_identity_table_protection`) | Yes |
| `visit_types` | Global/reference | id | — | — | Reference | Read-only for the runtime role: `visit_types_read` (SELECT, all rows) + `signed_tenant_context`; no write policy (G-7, 20261216110000) | Yes |
| `waiting_room_entries` | Direct | id | hospital_id | appointments, hospitals, patients | PII/PHI | ALL: hospital_id = context; legacy NULL rows per #17 **#84 (`20261208100000`): patient scope reads nothing here (the `_read` policy has no patient arm; pending owner confirmation).** | Yes |
