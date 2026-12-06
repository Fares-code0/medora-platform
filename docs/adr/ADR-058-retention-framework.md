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
