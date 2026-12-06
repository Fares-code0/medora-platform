# ADR-059 — Break-Glass: category-scoped database access, lifecycle guard, and the undecided policy

**Status:** Proposed (Round 2, owner decision 3) · **Date:** 2026-12-05 · **Builds on:** ADR-042 §5,
ADR-047 §5/§7, `docs/multi-hospital/OWNER_DECISIONS.md` (DR-06, OD-01…OD-05) · **Number:** allocated
by the lead for this workstream; to be registered in `docs/DECISIONS.md` by the lead.

## Owner decision

> Break-glass emergency access: **approved in principle; the exact operational policy requires
> validation.**

This ADR implements only safe, non-activating infrastructure and the gap fixes that *restrict* access to
what was already approved. It decides no operational policy.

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

## Blocked — owner input needed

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
  (`patient_insurance`, `patient_emergency_contacts`, `patient_chronic_conditions`); `records` exposes
  the record's child tables (notes, diagnoses, medications on the record). Narrowing those further is a
  category-taxonomy decision.
- No API contract change; no client change needed.
