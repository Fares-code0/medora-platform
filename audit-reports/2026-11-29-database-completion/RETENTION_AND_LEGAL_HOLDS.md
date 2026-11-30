# D-10 — Retention and legal holds (for owner and legal review)

Status: **deferred by the owner.**
- **Not done:** no retention period is chosen, and no row has been deleted, anonymised or archived.
- **What exists:** a non-destructive configuration table that **cannot** express a destructive policy without a
  recorded approval, plus the inventory below.
- **Detailed proposal:** [`docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md`](../../docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md).

## 1. Data categories covered and existing behaviour

These are seeded into `public.retention_policies` (migration `20261128150000_retention_policy_config`), every row
with `action = NULL` and `retention_days = NULL`.

| Category | Tables | Today |
|---|---|---|
| clinical_records | medical_records + record_* children, patient allergies/medications/history/vitals/notes/documents/studies/alerts, hospital_medical_records, chronic conditions | kept indefinitely; soft delete only; hard delete of roots and history is blocked at the database (H2) |
| lab_orders | lab orders, results, specimens, attachments, timeline | kept; soft delete |
| prescriptions | prescriptions + children | kept; expiry sweep only changes status |
| appointments | appointments, events, reschedule proposals/requests, queue, waiting room, satisfaction surveys | kept; soft delete |
| legacy_clinical_provenance | legacy_clinical_entries (D-12 ledger, empty until an approved import) | append-only by trigger |
| ai_conversations | ai_conversations, ai_messages | kept; personal patient threads deleted on account unlink (R-04) |
| messages | conversations, messages, participants, links, flags, access requests | kept |
| notifications | notifications, notification_deliveries | kept |
| domain_events | outbox | kept after delivery; clinical payload fields with no consumer are no longer written |
| audit_logs | audit_events (monthly partitions) | whole partitions older than `retention.auditLogDays` (default 365) are dropped, **only by the audit maintenance role**, and every drop is recorded in `app_rls_private.privileged_operations` |
| idempotency_records | idempotency_records | a record is replaced when its key is claimed again; otherwise kept |
| sessions | sessions, trusted_devices | kept |
| login_events | login_events | kept |
| otp_codes | OTPs, verification tokens, invitations, link codes | expire by time; used/superseded link codes deleted |
| files | files + object storage | objects of soft-deleted rows removed by the orphan sweep; rows kept |
| reports | saved/scheduled reports, exports | deleted on the owner's own action |

## 2. Retention options (per category; the owner chooses)

| Option | Effect | Reversible |
|---|---|---|
| Retain | keep indefinitely (current) | yes |
| Archive | move rows older than N days to an archive store with the same RLS, readable through break-glass | yes (move back) |
| Anonymise | replace direct identifiers after N days | **no** |
| Delete | remove after N days | **no** |

**Recommendation** (from the proposal):
- clinical, lab, prescription, appointment and legacy data: retain until counsel sets the statutory period,
  then archive; never anonymise or delete without a per-case review;
- operational data (OTPs, idempotency, sessions, login events, delivered outbox events, notification
  deliveries): delete after an owner-chosen period;
- audit logs: at least as long as the clinical period for PHI access events;
- AI conversations and messages: owner/legal decision (R-30).

## 3. Deletion and anonymisation behaviour (rules for any future job)

Enforced or prepared at the database level:
- **No destructive action without an approval.** The CHECK constraint
  `retention_policies_destructive_requires_approval` refuses `archive` / `anonymize` / `delete` unless a period,
  an approver and an approval time are recorded.
- **The application cannot change a policy.** The runtime role can read `retention_policies` but has no write
  policy; changes go through a reviewed migration.
- **The application cannot destroy clinical history.** Hard deletes of clinical root and history tables are
  refused for every application scope (`20261128110100`); patient deactivation is a soft delete.

Required of any future destructive job:
- refuse when the category's period is NULL;
- run as a maintenance role, never the runtime role;
- be batch-limited and support a dry run;
- write one audit / privileged-operation row per run with counts.

## 4. Legal-hold mechanism

- **What exists:** a per-category flag, `retention_policies.legal_hold`. The CHECK
  `retention_policies_legal_hold_check` makes `delete` and `anonymize` impossible while a hold is set; only
  `retain` or `archive` are allowed.
- **How held records are excluded:**
  - category level: a held category cannot carry a destructive action at all, so a compliant job has nothing
    to execute for it;
  - per-record holds (one patient, one case, one litigation) **do not exist yet**. They need a
    `legal_holds(category, subject_type, subject_id, reason, placed_by, placed_at, released_at)` table, and
    every destructive job must `NOT EXISTS` against it. That is a design decision for the owner; it is not
    implemented.

## 5. Auditability and recovery
- Every partition drop is recorded, and so are role provisioning and key operations (privileged-operation trail).
- Archive keeps data recoverable. Anonymise and delete are irreversible, so recovery depends on backups, and
  backups have their own retention (a WAL/base-backup period is also an owner decision, see the runbook).
- A deletion in production cannot be "undone" from the application. The only route is point-in-time recovery to
  a separate cluster and selective re-import.

## 6. Questions needing external (legal) confirmation
1. Which jurisdictions' medical-records laws apply (per hospital), and the statutory minimum retention for:
   - adult records;
   - minors (often extended until majority plus N years);
   - lab results, prescriptions, imaging and documents.
2. Whether audit logs of PHI access must be kept as long as the records themselves.
3. The legal basis and maximum period for AI conversation transcripts. Is a DPA or consent required for the AI
   provider?
4. Patient erasure requests (GDPR-style) against medical-record retention duties: which wins, and what can be
   anonymised instead of deleted?
5. The legal-hold triggers and who may place and release a hold.
6. Cross-border storage and backup retention requirements.

## 7. Owner decisions needed
- **Per category:** a period and an action, and who approves them.
- **Hold model:** category flag only, or per subject/case.
- **Irreversible actions:** whether anonymisation or deletion is permitted for any clinical category.
- **Specific periods:** audit log period (`auditLogDays`); AI and message retention; backup and WAL retention.
