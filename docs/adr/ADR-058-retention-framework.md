# ADR-058 — Non-destructive retention framework (owner decision 7)

Status: Accepted (framework only). Periods, actions and legal rules: **pending owner / counsel**.

## Decision
Owner decision 7 approved the retention policy *direction* and nothing else: no period is chosen, no legal rule is
decided, and **no automatic irreversible deletion is approved**. This ADR adds the machinery to measure and to hold,
and none that can delete, anonymise or archive.

## What exists (migration `20261206150000_retention_framework`)
- `retention_policies` (additive): `scope_kind` (`tenant|platform|external`), `app_action_allowed`; new categories
  `uploaded_documents`, `temporary_files` (= `report_exports`), `backups` (external, no application action),
  `job_dead_letters`, `job_schedule_leases`. Existing categories cover clinical records (`clinical_records`, `lab_orders`,
  `prescriptions`, `appointments`), audit logs (`audit_logs`), authentication/security logs (`login_events`, `sessions`,
  `otp_codes`), `files`, `notifications`, outbox (`domain_events`), idempotency (`idempotency_records`). All stay
  `action NULL, retention_days NULL` = pending.
- `retention_sources`: registry of table, age column and hospital/patient/user key per category (migration-written, read-only).
- `legal_holds`: per-subject (`hospital|patient|user`), **every hold carries the hospital whose data it protects** (cross-hospital matter = one hold per hospital); a hospital scope reads only its own holds, system reads all; reasons must never contain PHI; append-only history (trigger), RLS read-only;
  placed/released only by `place_legal_hold` / `release_legal_hold` (SECURITY DEFINER; signed **system** scope AND an
  active platform administrator; recorded in `privileged_operations`). A hold no registered source could match is refused.
- `retention_evaluations` + `_items`: one append-only row per run; `mode` CHECK allows **only** `dry_run`.
- `retention_dry_run(category, run_key, now)`: SECURITY DEFINER with an explicit tenant boundary (hospital scope filters every source by its own hospital and skips sources without a hospital key; it reads holds as owner so no caller reads them), the only writer of evaluation rows (no INSERT policy exists, so rows cannot be forged), one category per run,
  system or hospital scope only; platform categories system-only; hospital scope skips sources with no hospital key;
  idempotent per (category, run key, hospital); candidate counts exist only for an `approved` policy (none today); held
  rows (category flag or subject hold) are never candidates.
- `retention_assert_action_permitted(category, subject_type, subject_id, hospital_id)`: the guard any future job must call;
  raises for unset period, retain, external, unapproved, category hold, subject hold, or a category-wide action while subject holds exist.
- `audit_retention_hold_active()` and `drop_audit_events_partition`: the drop is refused while a hold exists on `audit_logs`.
- Application: `RetentionService` (no mutating method), `npm run retention:dry-run [-- --category X] [--run-key K]`
  (signed system scope, prints JSON), audit sweep defers drops while a hold is active.

## Existing irreversible mechanisms — NOT changed (owner decision needed)
`audit.retention-sweep` drops audit partitions older than `retention.auditLogDays` (default 365) under the maintenance role;
`jobs.dead-letter-retention-sweep` deletes dead letters after `DEAD_LETTER_RETENTION_DAYS` (30); the schedule-lease store
deletes aged leases; the idempotency store deletes expired records. They predate decision 7 and are active.
Options for the audit drop: (a) keep (today, with holds now honoured); (b) gate behind an approved `audit_logs` policy
(changes today's default — needs approval); (c) disable. Same question for dead letters/leases/idempotency.

## Blocked — owner input needed
Per category: period, action, approver; who may place/release holds (today: platform admin only) and legal triggers;
whether holds may name a hospital admin; audit-log period relative to clinical; backup/WAL expiry (infrastructure);
the age-only candidate definition per category (e.g. delivered outbox only); approval of any execute mode (needs a new migration).

## Owner rules applied in round 3 (migration `20261206155000_retention_hold_scope_audit_drop_gate`)

### Decision
- **A. Audit logs: automatic partition deletion is PAUSED** under the old 365-day policy until the owner approves a period.
- **B. Dead letters: workflow preserved; no new period.** Documented only.
- **C. Schedule leases / idempotency keys: existing cleanup verified** (below); nothing changed.
- **D. Legal holds carry an explicit scope** (`hospital` | `platform`), cannot be released by their creator, and every change is audited.
- **E. The dry run stays read-only** and reports candidate counts, category, hold status, proposed action and reason.

### Rationale
Audit logs are the evidence trail; an irreversible `DROP TABLE` of a month must follow an owner decision, not a default
that predates decision 7. A hold that names no scope is ambiguous (whose data? who may see the reason?). A single person
placing and lifting a hold defeats its purpose.

### Scope and implementation status (all uncommitted on this branch, not deployed)
- **A.** Two independent gates, both must be open, any doubt = keep: (1) code: `AUDIT_PARTITION_DROP_ENABLED` must be exactly
  `true` (unset, `TRUE`, `1`, a typo = off; schema transform, `env.spec.ts`); the sweep also reads
  `audit_partition_drop_days()` and treats `NULL`, non-positive, non-integer or an error as "not approved"; (2) database:
  `drop_audit_events_partition` refuses (`55000`) unless the `audit_logs` policy is `approved` with action `delete`
  (`audit_partition_drop_days()`), and only for months that ended more than that period ago; a legal hold
  (`audit_retention_hold_active()`) still refuses first. Partition creation is unchanged. Visibility: the sweep result,
  the job outcome and a WARN log list `wouldHaveDropped` (past the window) and `approaching` (within 31 days);
  `npm run audit:retention` prints them. No audit data was dropped, rewritten or backfilled.
- **B.** `jobs.dead-letter-retention-sweep` (`DEAD_LETTER_RETENTION_DAYS`, default 30) deletes by `failed_at` and is
  EXISTING behaviour. `prisma-dead-letter.store.ts` is changed on another branch and was not touched, so it is not gated here.
  Archival-before-deletion safeguards to require before any dead-letter period is approved: (a) export/archive the entry
  (job, payload digest, attempts, error, replay history) to the approved store and verify it before deleting;
  (b) delete only entries older than the approved period AND already archived or replayed; (c) never delete under a
  hold or while unreplayed entries exist for a job the owner marks critical; (d) record each purge in the privileged-operation trail;
  (e) keep the delete batched and bounded. Open owner decision: keep the 30-day deletion, change it, or pause it like audit.
- **C.** Verified in code: `job_schedule_leases` purge deletes only rows with `slot_start < cutoff` (7 days,
  `SCHEDULE_LEASE_RETENTION_DAYS`) AND (`finished_at IS NOT NULL OR expires_at <= now()`); a live lease is never deleted
  (`test/schedule-lease.e2e-spec.ts`, `retention`). `idempotency.expiry-sweep` deletes only `idempotency_records` with
  `expires_at <= now` (the 24 h Idempotency-Key window, ADR-014; `test/idempotency.e2e-spec.ts` keeps the live key). Both
  touch only their own platform table; neither joins, cascades into, or names a business or clinical table.
  No duration was invented.
- **D.** `legal_holds.scope` with CHECK (`hospital` => `hospital_id` NOT NULL; `platform` => `hospital_id` NULL and
  patient/user subject). Existing rows are hospital scope. RLS: a hospital reads only its own hospital-scope holds;
  platform-scope holds only under a system scope acting for an active platform administrator. Holds record reason, scope,
  creator (`placed_by`), time and status (`released_at IS NULL` = active). `place_platform_legal_hold` is new;
  `release_legal_hold` refuses the placer (`42501`); the guard and the dry run treat platform holds as applying in every
  hospital and fail closed. Audit: every place/release writes `app_rls_private.privileged_operations`
  (`retention.legal_hold.place|release`, with scope, placer, releaser; the reason is not copied). Role templates grant the
  new functions behind `to_regprocedure`.
- **E.** `retention_dry_run_rows` is STABLE (runs in a READ ONLY transaction); `retention_dry_run` records its output (one
  append-only evaluation row). `npm run retention:dry-run -- --preview` records nothing. Output per source and hospital:
  category, policy state, counts of candidates/held/total, oldest age, hold status (`category|rows|none`), proposed
  action and an eligible/ineligible reason. Record identifiers are deliberately not listed (counts only; no PHI).

### Security implications
Placement/release stay behind signed system scope + platform administrator; the two-person rule needs at least two active
platform administrators, otherwise a hold can only be lifted after a second one is granted. Platform holds are invisible
to hospitals. The audit drop can only be enabled by owner-role DML on `retention_policies` AND a deployment setting.
Reasons must never contain PHI. The audit sweep under the runtime role still cannot drop (H1).

### Outstanding owner decisions
1. Period, action and approver per category (none chosen). Audit-log period in particular; until then deletion stays off.
2. Existing deleting jobs: dead letters (30 d), and confirmation of the 7-day lease and 24 h idempotency windows.
3. Legal/privacy role: the application has none. Holds are therefore restricted to the most privileged existing
   authority, an active platform administrator (`platform_admin_grants` + role `admin`). Owner to confirm whether a
   dedicated privacy/legal role should be introduced and whether it may place or release holds.
4. Whether hospital administrators may place holds for their own hospital.

### Production rollout — pending
Apply migration `20261206155000` (after `20261206150000`); leave `AUDIT_PARTITION_DROP_ENABLED` unset; verify
`audit.retention-sweep` outcome shows `dropEnabled=false` and review `wouldHaveDropped`. Re-run role provisioning so the new
functions are granted; confirm at least two platform administrators exist. Nothing has been deployed.

### Review follow-up: holdable categories (M1) and table-level controls (M2)
- **Which categories can be held.** `retention_sources.holds_enforced` is true only where a hold is actually honoured:
  `audit_events` (`drop_audit_events_partition` refuses while a hold exists) and sources that NO application code deletes
  (searched in `backend/src`): `medical_records`, `hospital_medical_records`, `lab_orders`, `prescriptions`,
  `appointments`, `legacy_clinical_entries`, `conversations`, `notifications`, `domain_events`. Any future deleter of these must call
  `retention_assert_action_permitted`. `place_legal_hold` / `place_platform_legal_hold` refuse (`0A000`) a hold whose
  category has no enforced source for that subject type, so a hold never gives false assurance.
- **Not holdable yet (follow-up / owner decision: wire the deleter to the guard):** `ai_conversations` (deleted on unlink in
  `patient-account-link.repository.ts`), `idempotency_records`, `job_dead_letters`, `job_schedule_leases` (their purge
  jobs), `reports` (`saved_reports` owner deletion), and, because their deleters were not verified, `sessions`,
  `login_events`, `otp_codes`, `files`, `uploaded_documents`, `temporary_files`. Those files belong to other branches and
  were not edited. Flip `holds_enforced` only in the migration that wires the deleter.
- **M2.** The two-person rule is also a table CHECK (`legal_holds_releaser_differs_check`, binds the owner), and the audit
  trail is an AFTER INSERT/UPDATE row trigger (`legal_holds_audit_trg`) writing `privileged_operations` (no reason text),
  so a direct owner INSERT or release is audited too; the functions no longer write the trail themselves (no double rows).
