# ADR-059 — Break-Glass: category-scoped database access, lifecycle guard, and the undecided policy

**Status:** Proposed (Round 2, owner decision 3) · **Date:** 2026-12-05 · **Builds on:** ADR-042 §5,
ADR-047 §5/§7, `docs/multi-hospital/OWNER_DECISIONS.md` (DR-06, OD-01…OD-05) · **Number:** allocated
by the lead for this workstream; to be registered in `docs/DECISIONS.md` by the lead.

## Owner decision

> Break-glass emergency access: **approved in principle; the exact operational policy requires
> validation.**

This ADR implements only safe, non-activating infrastructure and the gap fixes that *restrict* access to
what was already approved. It decides no operational policy.

## Round 3 — owner-approved rules (Decision, Rationale, Scope, Implementation status)

**Status of this section:** the rules below were approved by the owner for **Break-Glass = the Emergency
Override (`kind = 'EMERGENCY'`) only**. **Exceptional Access (`kind = 'EXCEPTIONAL'`, approved by the
target hospital's admin; ADR-047, ADR-053) is unchanged**: requesters doctor | Hospital Admin (own hospital)
| Platform Admin, duration 1..1440 (default 60), reason of 12 trimmed characters, its approval flow, and an
approved grant held by an administrator still reads as before (ADR-053 relies on it as the hospital admin's
clinical path). The new emergency rules are enforced by the lifecycle guard trigger for `kind = 'EMERGENCY'`
only (no new emergency CHECK constraint), and the guard mirrors the API per kind.
Migrations `20261206163000_break_glass_owner_rules` and `20261206164000_identity_user_no_grant_patient_account`.

### Decision

1. **Emergency Override: maximum 30 minutes.** API: `durationMinutes` 1..30 for `EMERGENCY` (default 30 =
   the cap, so no unvalidated shorter value is invented). Database: the lifecycle guard trigger, for an
   `EMERGENCY` insert, requires `duration_minutes` 1..30 and bounds the window by `LEAST(duration, 30)`, and on
   the decision update that first sets a window requires `expires_at <= decided_at + 30 min`. These are guard
   rules, not CHECK constraints, on purpose: a CHECK is re-evaluated on every UPDATE of a row, so a legacy
   emergency row longer than 30 minutes could then never be revoked, expired or reviewed. The guard refuses on
   UPDATE only a change that lengthens or clears `expires_at` or alters duration, reason, patient, hospital, kind
   or widens categories; revoke, expire and review are never refused because of a row's legacy values (tested).
   Like every guard here it binds the runtime role, not the table owner (migrations and operator tooling). No future-dated start or decision (server clock ± 5 min clock-skew tolerance,
   20261206162000, both kinds, unchanged). **Renewal = a new request**; an existing grant can never be extended
   (a later or cleared `expires_at` is refused for both kinds, 20261206162000; shortening is allowed).
2. **An Emergency Override is bound to** one patient, one hospital (composite FK to that patient's record
   there), an authorized requester, explicit permitted categories (non-empty, API vocabulary), a mandatory
   reason, and expires on its own. **Reason:** at least 12 *non-whitespace* characters for an Emergency
   Override (API and guard, on insert). The pre-existing minimum for **both** kinds was 12 *trimmed* characters
   (`length(btrim(reason)) >= 12`, unchanged and still applying to Exceptional Access); counting non-whitespace
   is the stricter, emergency-only rule. Adjustable, not owner-validated. **Auto-expiry** is evaluated in the
   database on every read (`has_controlled_category_access_ctx`: `starts_at <= now() < expires_at`), for both
   kinds, whether or not any job has marked the row EXPIRED.
3. **Emergency requester eligibility:** a doctor in clinical standing only. Reception, Hospital Admins,
   Platform Admins, nurses and every other role are never eligible to open one: refused by the API
   (`requestExceptional`) and by the database (`controlled_access_actor_ctx` must return `clinical_doctor`
   for an `EMERGENCY` insert). The read helper additionally requires an **EMERGENCY** grant's requester to
   *still* be a doctor in standing (the API re-checks on every read); an approved EXCEPTIONAL grant reads
   exactly as before whoever holds it. `nurse` exists as a seeded role but has no permission bundle and no
   standing model, so it is not eligible; adding it is an owner decision.
4. **No mandatory second approval for an Emergency Override** (unchanged: OD-04). Instead everything is
   recorded: the request (`exceptional_access.emergency_override`), **every access**
   (`exceptional_access.read`, one mandatory-audit row per read with the grant id; already existing — no new
   access-log table was needed), and a **post-event review within 24 hours**: `review_status` (`PENDING` |
   `REVIEWED`; NULL for Exceptional Access), `review_due_at` (= start + 24 h, set by a database trigger on
   insert and immutable), `reviewed_by`, `reviewed_at`, `review_outcome`, `review_note`. Database guards: the
   review is recorded once; the reviewer is not the requester (guard and CHECK); the reviewer is an *active
   Hospital Admin of the grant's hospital* **and holds `logs.view`** (role bundle or per-user override,
   `app_rls.user_holds_permission`); the review time is "now"; a late review is still recorded (overdue =
   `PENDING` past `review_due_at`). The API (`POST /exceptional-access/:id/review`, the `review` queue)
   requires the same `logs.view` and returns `reviewStatus` / `reviewDueAt` in the grant views.
   Notification: the existing in-app `security` activity entry to every active admin of the hospital
   (unchanged); no new provider, channel or address.
5. **Privacy fix (pre-existing on `main`).** `app_rls.identity_user_visible` and its `_ctx` twin (the one
   `users_read` actually calls) let a hospital-scope context read the patient's `users` row (email, phone,
   status, role) for *any grant it had created* — pending, approved, rejected, revoked or expired — **and for any
   information request it had created** (the identical clause). Both clauses are removed from both functions
   (20261206164000, a whitespace-tolerant in-place rewrite with a post-condition, so it composes with other edits
   of the functions in any order). Whether a requester may see an account for an independent reason is
   evaluated by the functions' other clauses, not through the grant or the request. Tests: every grant and
   information-request state, with positive controls.

6. **Shortening is a privilege; reads are bounded at the database; review follows the event** (independent
   review fixes, same migration). (a) The grant and information-request tables' policies are `FOR ALL`, so any
   hospital-scope user of the target hospital could reach a row. The guards now require the requester or the
   hospital's admin for any narrowing of categories / approved items, any earlier `expires_at` /
   `share_expires_at` and any change to `EXPIRED`; `EXPIRED` is only the passing of the end (refused before it
   for everyone — revoke instead); and a window is set only by an approval, never on a row that stays PENDING.
   (b) `has_controlled_category_access_ctx` compares against `statement_timestamp()` (a transaction opened
   before the end stops reading) and, for `EMERGENCY`, also requires `statement_timestamp() < starts_at + 30
   minutes`. (c) A review of an Emergency Override is refused while it is PENDING or still ACTIVE before
   `expires_at` (API and database): revoked, expired or past its end only. (d) "Non-whitespace" for the emergency
   reason excludes every Unicode space and the zero-width characters U+200B–U+200D, U+2060 and U+FEFF, identically
   in the API (JS) and the guard (`[[:space:]]` plus the explicit set).
7. **System scope.** `system` scope (background jobs, the staffing revocation) skips the actor, eligibility and
   "now" checks, and the new shortening rules, by design (it is not an RLS-bound request actor). A search of
   `src` found one system-scope writer of these tables: `hospital-staffing.repository.ts` (transfer / end of
   employment), which only sets `status = 'REVOKED'`, `revoked_at`, `revoked_by` on the requester's PENDING /
   ACTIVE grants and PENDING / APPROVED requests. No system-scope path writes `EXPIRED`, windows, categories or
   review columns. Left unchanged.

### Rationale

The owner wanted Break-Glass to be short-lived, narrow, attributable and reviewed after the fact rather than
gated by a second approver in an emergency. Exceptional Access is the approval-based path and was not part of
that decision, so it keeps its approved behaviour. The database mirrors every API rule so that a statement
issued through the runtime role cannot do what the API refuses (the grant tables' policies are `FOR ALL`).
Every change is restrictive and nothing is activated.

### Scope

In: the Emergency Override (the lifecycle guard, the read helper, the API's request / review
paths and views), the review columns, and `identity_user_visible(_ctx)` (the grant and information-request
clauses). Out: Exceptional Access behaviour (unchanged), the category taxonomy, the global-hospital-policy
branch (the migrations here do not reference its objects and do not depend on migration order with it).

### Implementation status

Implemented and tested on the restricted runtime role: `test/break-glass-owner-rules.e2e-spec.ts` (new, with
Exceptional-Access regression assertions), `test/controlled-access-category-rls.e2e-spec.ts`,
`test/controlled-access*.e2e-spec.ts`, `test/rls-clinical-write-policies`, `test/rls-write-guards`,
`test/db-identity-protection`; unit: `break-glass.policy.spec.ts`. Test edits are limited to the new
emergency rules and to the review (a review now also sets `review_status`). The only new CHECK is the review-consistency
CHECK (status ↔ `reviewed_at`), which the backfill satisfies; a test proves a legacy 60-minute emergency row can
still be revoked, expired and reviewed, and cannot be extended.

### Security implications

- A stolen or mis-scoped session of reception, an administrator or a nurse can no longer open an Emergency
  Override, and an emergency grant held by someone who stops being a doctor in standing reads nothing at once.
- An Emergency Override cannot be written with, or stretched to, more than 30 minutes, and the read helper stops
  reading an EMERGENCY grant 30 minutes after its start even if a legacy or owner-written row carries a longer
  stored window (such a row stays revocable and reviewable); unreviewed overrides are visible as `PENDING` past
  `review_due_at`; nobody reviews their own override, and a review is only of an event that is over.
- A requester no longer learns a patient's account details through any grant or information request.
- Residual: the table owner (migrations, operator tooling) is exempt from the guard triggers (as from RLS) but
  not from CHECKs. System scope is exempt from the guard's actor, eligibility and "now" rules (decision 7). The password re-authentication itself is API-only (the database sees its timestamp).
  Overdue reviews are *visible* but nothing escalates them (no scheduler, no new channel — owner decision).
  Exceptional Access keeps its wider requester set and 24 h bound (see the open question below).

### Outstanding owner decisions

1. **Whether the 30-minute cap and doctor-only eligibility (and the non-whitespace reason rule) should also
   apply to Exceptional Access.** Today they do not (ADR-047 / ADR-053 behaviour unchanged).
2. Roles beyond `doctor` for an Emergency Override (e.g. `nurse`; a dedicated "authorized for Break-Glass"
   permission, OD-04).
3. The reviewer: today "Hospital Admin of the hospital holding the existing `logs.view` permission" (the only
   audit permission in the model). A dedicated security/privacy reviewer role, or a cross-hospital reviewer,
   would need a new role/permission.
4. Oversight notification channel and escalation of an overdue review (none today beyond the in-app entry).
5. The emergency category set (taxonomy is unchanged: identity, records, labs, prescriptions, allergies).
6. Whether the emergency reason needs more than 12 non-whitespace characters (adjustable), and whether the
   default duration should be shorter than the 30-minute cap.
7. Reviewing Exceptional grants (today only Emergency Overrides carry a review; Exceptional ones have an
   independent Hospital Admin approval).

### Production rollout pending

**Yes — pending.** Break-glass is **not activated in production** and nothing here activates it. There is no
feature flag or off switch for the controlled-access routes in this tree (they are mounted, and an
Emergency Override starts active by design, OD-04); this change adds none and turns nothing on. Before any
activation: owner decisions above, a production-like rehearsal of the migrations (including the review backfill on
existing emergency rows), and a
decision on an explicit activation switch.

## What already existed (verified against the code)

`src/modules/controlled-access/**`, table `exceptional_access_grants` (kinds `EXCEPTIONAL`, `EMERGENCY`),
`information_requests`, helper `app_rls.has_controlled_access`, specs `controlled-access*.e2e-spec.ts`.

| Required property | Existing implementation | Backing |
|---|---|---|
| Explicitly requested | `POST /exceptional-access` with `kind`; no implicit path | DR-06 |
| Requester authenticated + re-authenticated | `@Authenticated()` + `ReauthenticationPort.verify(password)` | ADR-047 |
| Eligibility | EMERGENCY: doctor in clinical standing (exactly one active employment); EXCEPTIONAL: doctor in standing or admin with resolved scope | OD-04 / ADR-047 §5 (doctors only for EMERGENCY); the *authorized-doctor permission* is **not** decided |
| Justification recorded | `reason` (≥ 12 chars, CHECK) | OD-04 |
| Patient / hospital / scope | patient resolved to its record at the hospital (composite FK), `categories` ⊆ {identity, records, labs, prescriptions, allergies} | OD-03 (taxonomy delegated) |
| Temporary | `duration_minutes` 1..1440 (CHECK), window CHECK | bounded per OD-04; **value not validated** |
| Expiry server-side | API checks the window on every read; `has_controlled_access` checks `starts_at <= now() < expires_at` | OD-01 / OD-04 |
| Grant and use audited | lifecycle rows written in the change's transaction (XH-09); every read writes `exceptional_access.read` with the grant id as target (mandatory writer, fails closed); `emergency_override` at CRITICAL | OD-04, ADR-047 §6 |
| Reviewable afterwards | `POST /exceptional-access/:id/review` (JUSTIFIED/UNJUSTIFIED) by the target hospital's admin, `review` queue | ADR-047 §5 / BG3; flow **not validated** |
| Ordinary never silently emergency | `kind` is explicit; EXCEPTIONAL always waits for an independent target-hospital admin approval (CHECK) | DR-06, F-11 |
| No tenant-isolation / identity bypass | reads only through the grant, by the requester, re-checking eligibility at read time; RLS read-only | OD-04 |
| Attributable | requester = signed context user (`app.user_id`), read refused to anyone else | OD-04 |

**Emergency auto-activation** (an EMERGENCY grant is ACTIVE at once) is backed by an owner decision —
OD-04 (FINAL, "without waiting for the normal Hospital Admin approval workflow") and DR-06 path 2 — so it
is kept as shipped with no flag.

## Gaps found and fixed (restrictive only)

1. **The database ignored categories** (`20261206161000_controlled_access_category_rls`). Every clinical
   read policy allowed `OR has_controlled_access(user, patient, hospital)`, so during a live grant the
   requester's context could read *every* clinical table of that patient at that hospital, including
   tables no category names (notes, medications, vitals, documents, studies, appointments,
   conversations, …). Now `app_rls.has_controlled_category_access_ctx(ctx_user, patient, hospital,
   category)` also requires the category among the grant's approved `categories` (or the request's
   `approved_items`), and is used only on the five tables the API's category reads touch:
   `hospital_medical_records` (identity — and therefore `patients`), `medical_records` (records),
   `lab_orders` (labs), `prescriptions` (prescriptions), `patient_allergies` (allergies). Children follow
   their parent row. Every policy on those tables that admitted rows through controlled access is
   rewritten to the category-aware helper — the permissive `<t>_read` and, when ADR-053's
   `<t>_clinical_actor_read` restriction (admin/reception read clinical tables only through exceptional
   access) is deployed first, that exception too, kept and made category-aware (ADR-053's migration does
   the mirror when it runs second; both orders were deployed and tested). On every other table the
   controlled-access disjunct is removed (**deny by default**). Post-condition assert: no policy calls the
   deprecated uncategorised helper, and every use of the category helper carries its table's category.
   `clinical_visible` (unused by policies) was redefined without the uncategorised disjunct. Context is
   passed as InitPlan arguments; 20261205192000's catalog checks are re-run as asserts.
2. **No database lifecycle guard** (`20261206162000_controlled_access_lifecycle_guard`). The `*_tenant`
   policies are FOR ALL, so a runtime-role statement could extend `expires_at` (unapproved renewal),
   widen categories, convert `kind`, insert an ACTIVE EXCEPTIONAL grant naming any approver, insert a
   grant attributed to another user, re-decide, un-revoke, rewrite a review, or DELETE the evidence.
   A BEFORE trigger on both tables (non-owner roles only, like RLS; `system` scope — the staffing
   revocation — is exempt from the actor rules) now mirrors what the API enforces, and only that:
   - **who may create** (`app_rls.controlled_access_actor_ctx`, mirroring `assertMayRequestExceptional`
     / `requesterHospital`): requester = the signed context user, an active undeleted account; EMERGENCY
     only by a `doctor` in clinical standing at the context hospital (verified, practice active or
     vacation, an unended employment there, hospital ACTIVE); EXCEPTIONAL also by a Hospital Admin for
     its own hospital (hospital scope) or a Platform Admin (platform scope); patient scope, other roles
     and custom roles never. Information requests: the same actors, with `requester_hospital_id` = the
     context hospital (NULL for a Platform Admin);
   - **server clock**: `reauthenticated_at`, an EMERGENCY's `starts_at`, an approval's `starts_at` and
     `decided_at`, rejections, revocations and reviews must be "now" (statement_timestamp() ± 5 min, a
     clock-skew tolerance between application and database — not a policy value), so no dormant,
     future-dated or back-dated grant or decision;
   - duration within the existing 1..1440 CHECK and window ≤ requested duration; EMERGENCY-only ACTIVE
     inserts; immutable identity of the grant (no ordinary → emergency conversion); categories/items
     never NULL, within the API vocabulary (CHECK), and only narrow; the status machine;
     decisions/reviews by the signed user holding an active Hospital Admin assignment at the hospital on
     an active, undeleted account (ADR-047 §5), once; revocation by the requester or that admin, once;
     no extension or renewal; no DELETE.
   `a0_require_verified_tenant_context` (20261205194000) is added to both tables.
   Not enforced in the database (API only): the password re-authentication itself (the database sees
   only its timestamp), the authenticated session, and the "exactly one employment" rule beyond what the
   schema already guarantees.
3. **The review note was discarded** (`20261206160000_exceptional_access_review_note`): the review
   endpoint accepted `note` but stored nothing. New nullable `review_note`, written with the review.

## Policy configuration placeholders

`backend/src/modules/controlled-access/break-glass.policy.ts` records each value in force with its
provenance (`BREAK_GLASS_IN_FORCE`; the DTO's duration bounds now read from it — same values) and the
undecided policy as `null` (`BREAK_GLASS_UNDECIDED`), where `null` means deny / not enabled:
`renewalAllowed`, `secondClinicianApprovalRequired`, `escalationRecipients`, `emergencyCategorySet`,
`authorizedDoctorPermission`, `maxEmergencyMinutes`. Nothing reads them to activate anything;
`renewalPermitted()` is `true` only for an explicit owner `true`, and the database refuses any extension
regardless.

## Blocked — owner input needed (Round 2; items marked in "Round 3" above are decided)

| Item | Exact information needed | Today (kept as shipped, not widened) |
|---|---|---|
| Eligible requesters | Which roles/permission may request EMERGENCY (the OD-04 "authorized doctor" permission), and whether admins (Hospital / Platform) may request EXCEPTIONAL | EMERGENCY: any doctor in clinical standing; EXCEPTIONAL: doctors in standing and admins with a resolved scope |
| Eligible data categories | The clinically signed-off emergency category set; whether notes, medications, vitals, documents, studies, appointments, conversations, conditions, history get a category | identity, records, labs, prescriptions, allergies; everything else deny-by-default |
| Maximum duration | Owner-validated maximum emergency window (and grant duration, given OD-01's "no fixed default") | 1..1440 min, default 60 (CHECK + DTO) |
| Second-clinician approval | Whether an EMERGENCY needs a second clinician (before or after) | none (OD-04: without waiting for approval) |
| Notification / escalation | Recipients, channel, escalation if unreviewed, deadline for the retrospective review | in-app security entry to every active admin of the target hospital; no escalation, no deadline |
| Renewal | Whether a grant may be renewed/extended, by whom, how often | never (API has no route; database refuses) |

## Consequences

- **Behaviour change (database only):** a runtime-role context holding a live grant no longer reads
  uncategorised tables or categories it was not granted. The API never read them, so no API response
  changes. Tests that relied on the broad database behaviour were updated to grant the categories they
  read (`rls-clinical-write-policies`, `rls-runtime-role`, `rls-write-guards`).
- Residual, documented: `identity` exposes the `patients` row and the identity tables that follow it
  (`patient_insurance`, `patient_emergency_contacts`, `patient_chronic_conditions`; since ADR-065 only
  `patient_insurance`, because the other two belong to one hospital now); `records` exposes
  the record's child tables (notes, diagnoses, medications on the record). Narrowing those further is a
  category-taxonomy decision.
- No API contract change; no client change needed.


## Owner decision addendum — Exceptional Access approval direction (2026-12-09)

The owner selected **two-admin approval with audit as a required policy for the future Exceptional Access implementation** for clinical summaries (ADR-054 O9). This is not merely an optional recommendation, but it is **not an instruction to change the current system now**. It conflicts with the currently implemented Exceptional Access path, which requires an independent approval by the target hospital's admin. The current API/database behavior must remain unchanged until a separate reviewed implementation design resolves:

- two distinct, eligible approvers and whether both must be active Hospital Admins of the target hospital;
- requester/approver separation and whether a Platform Admin may participate;
- whether the two approvals are sequential or independent, and the pending/declined/timeout/revocation state machine;
- audit events for each approval and every subsequent read;
- matching API guards and database lifecycle/RLS enforcement.

This decision applies to **EXCEPTIONAL access only**. It does not alter the Emergency Override (EMERGENCY) path, including its doctor eligibility, 30-minute cap, or post-event review rules. No access is widened by this addendum. The existing single-admin path remains in force until the replacement design is reviewed and separately approved, then implemented and tested under the restricted runtime role, and separately approved for deployment. This addendum does not authorize any present-day code, schema, migration, RLS, route, or deployment change.
