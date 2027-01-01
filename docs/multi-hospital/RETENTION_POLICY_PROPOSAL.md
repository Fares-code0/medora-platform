# Retention and data minimisation — proposal for owner approval (D-10)

Status: **proposal**. Implemented so far is non-destructive only: an
inventory, a retention configuration table that cannot express a
destructive policy without a recorded approval, and a list of duplicate
copies of clinical data to stop writing. **No retention period is chosen
here and nothing is deleted, anonymised or archived.**

## 1. Inventory and current behaviour (verified in code, 2026-11-28)

Also seeded into `public.retention_policies` (migration
`20261205150000_retention_policy_config`), every row `action = NULL`,
`retention_days = NULL` (= requires owner approval).

| Category | Where | Today |
|---|---|---|
| clinical_records | medical_records + record_* children, patient_allergies/medications/medical_history/vital_signs/notes/documents/studies/clinical_alerts, hospital_medical_records(+conditions), patient_chronic_conditions | Kept indefinitely, soft delete (`deleted_at`). `retention.patientRecordYears` exists in platform settings but nothing enforces it; `autoPurge` defaults off (ADR-007). |
| lab_orders | lab_orders + lab_results/specimens/attachments/timeline | Kept, soft delete. |
| prescriptions | prescriptions + children | Kept; `pharmacy.prescription-expiry-sweep` only changes status to `expired`. |
| appointments | appointments, events, reschedule proposals/requests, queue, waiting room, satisfaction_surveys | Kept, soft delete. |
| legacy_clinical_provenance | legacy_clinical_entries | Append-only by trigger (D-12). |
| ai_conversations | ai_conversations, ai_messages | Kept; `ai.usage-log-retention` is registered **blocked**. Personal patient-mode threads are deleted at account unlink (R-04). |
| messages | conversations, messages, the earlier text of edited messages (message_revisions), participants, shared links, flags, access requests | Kept; `retention.messageDays` not enforced. |
| notifications | notifications, notification_deliveries | Kept. |
| domain_events | domain_events (outbox) | Kept after delivery. |
| audit_logs | audit_events (monthly partitions) | `audit.retention-sweep` / `npm run audit:retention` drops whole partitions older than `retention.auditLogDays` (default 365), only as the audit maintenance role; the runtime role cannot (H1, `DATABASE_ROLES.md` §4). |
| idempotency_records | idempotency_records | An expired record is deleted only when its key is claimed again; otherwise kept. Holds replayable response bodies. |
| sessions | sessions, trusted_devices | Kept; the successor-token sweep only clears a rotated token after 30 s. |
| login_events | login_events | Kept. |
| otp_codes | otp_codes, verification_tokens, admin_invitations, patient_account_link_codes | Expire by `expires_at` (rows kept); superseded/used link codes deleted. |
| files | files + object storage | `files.orphan-sweep` removes stored objects whose row was soft-deleted; rows kept. |
| reports | saved/scheduled reports, report_exports | Owner-initiated delete. |

### Authorization and audit of existing retention-like jobs

- Audit partition drops require the dedicated maintenance role and are
  logged; the application role is refused by the database.
- The prescription expiry and successor-token sweeps are status/token
  updates through the application's own repositories (RLS `system` scope at
  reviewed call sites), not deletions of clinical data.
- The file orphan sweep deletes storage objects only for rows already
  soft-deleted by an authorised, audited action.
- `retention_policies` is readable by the runtime role but has **no write
  policy**: an application process cannot shorten a period or switch a
  category to `delete`. Changes go through a reviewed migration.

### Patient account deactivation never erases medical history

- `PatientRepository.deactivate` sets `deleted_at` and status `DISCHARGED`
  on the chart; no clinical row is deleted.
- A user account removed or unlinked: `patients.user_id` is `ON DELETE SET
  NULL`; the chart and its history remain. Unlink deletes only the patient's
  **personal** AI threads (R-04, patient-mode, not part of the chart).
- Residual risk (not D-10's): `patients` → children are `ON DELETE CASCADE`,
  so a *hard* delete of a patient row would erase history; the hard-delete
  guard is WS-A's (WS4-H2).

## 2. Duplicate copies of clinical information

| Copy | Content | Consumer | Proposal |
|---|---|---|---|
| `domain_events.payload` of `prescription.prescribed` | medication **name** | none (`notification-dispatch.bodyFor` reads `labOrderId`, `recordId`, `appointmentId`, `analytes`, `startsAt`, `expiresOn` only) | stop writing `medication` (diff below) |
| `domain_events.payload` of `lab_order.completed` / `lab_order.critical_released` / `lab_result.critical` | test **code** | none | stop writing `test` (diff below) |
| `domain_events.payload` of `lab_result.critical` | critical analyte names | the doctor's critical alert body | keep (needed; values already excluded) |
| notifications title/body | lock-screen-safe titles; body carries order/record ids and critical analyte names for doctors | delivery | keep |
| audit metadata | counts/flags/field names (`AuditMetadata` forbids values); one exception: the lab-order creation audit (`lab-order.service.ts` ~line 281) records the test **code** | audit | keep; owner/WS-B to confirm the test code is acceptable there (it identifies what was ordered, not a result) |
| `legacy_clinical_entries.original` | snapshot of legacy allergy/medication values | provenance (D-12) | owner decision: keep values or checksum only |
| `idempotency_records` response bodies | may contain clinical response payloads | replay window | owner decision: retention period (operational) |
| `ai_messages` | conversational text, may restate chart content | the AI thread | owner decision (ADR-007/R-30) |

Search indexes: there is no separate search store; patient search uses
trigram indexes on `patients`, which are not a copy.

### Call-site diffs — superseded: applied centrally in the outbox publisher

**Applied 2026-11-28 (WS-B, D-09):** `PrismaOutbox` drops `medication`, `test` and
`hasCriticalResult` from every payload before it is written
(`OUTBOX_DROPPED_KEYS`, `backend/src/shared/outbox/prisma-outbox.ts`), so the
per-call-site diffs below were not needed. Kept for the record:

`backend/src/modules/pharmacy/services/prescription.service.ts` (~line 413):

```diff
       payload: {
         prescriptionId: row.publicId,
         patientId: current.patient.publicId,
-        medication: current.medication.name,
         status: prescriptionStatusToWire(row.status),
       },
```

`backend/src/modules/labs/services/lab-order.service.ts` (~line 393) and
`backend/src/modules/labs/services/lab-result.service.ts` (~line 120):

```diff
           patientId: current.patient.publicId,
-          test: current.test.code,
```

Before applying: grep the consumers once more (`payload['medication']`,
`payload['test']`, webhooks/exports) and the specs that assert on payloads.
Existing rows are untouched (non-destructive).

## 3. Options

For each category the owner chooses an action and a period:

| Option | Meaning | Reversible | Notes |
|---|---|---|---|
| A. Retain | keep indefinitely (today) | yes | maximal medico-legal safety; largest exposure |
| B. Archive | move rows older than N to an archive schema/table with the same RLS, readable by a break-glass role | yes (move back) | needs an archive schema and per-category restore procedure |
| C. Anonymise | replace direct identifiers after N | **no** | for analytics/operational data only; never for the medical record within its legal period |
| D. Delete | remove after N | **no** | only for operational data (OTPs, idempotency, sessions, login events, delivered outbox events) |

Legal hold: a flag per category (`legal_hold`) that the database already
refuses to combine with delete/anonymise; a per-patient or per-case hold
would need its own table (decision).

## 4. Recommendation

1. **Clinical records, labs, prescriptions, appointments, legacy provenance:
   A (retain)** until legal counsel sets the statutory period per
   jurisdiction; then B (archive) after that period, never C/D without a
   per-case review. Patient deactivation stays a soft delete.
2. **Audit logs:** keep the existing partition-drop mechanism; the owner
   confirms `auditLogDays` (default 365 may be shorter than clinical-record
   retention requires — recommend ≥ the clinical period for PHI access
   events).
3. **Operational data (OTP/verification/link codes, idempotency records,
   sessions/trusted devices, login events, delivered domain events,
   notification deliveries):** D (delete) after an owner-chosen period, via
   a job running as a dedicated maintenance role (like audit retention),
   batch-limited, writing one audit row per run with counts.
4. **AI conversations and messages:** owner/legal decision (R-30); until
   then A.
5. **Minimisation now:** done — the publisher drops the unused clinical payload
   fields (no consumer read them).
6. Every future destructive job must: read its period from
   `retention_policies` (refuse when NULL), honour `legal_hold`, run as a
   maintenance role (never the runtime role), audit each run, and have a
   dry-run mode.

## 5. Owner decisions needed

- A retention period per category (none is set).
- Action per category (archive / anonymise / delete), and who approves.
- Legal-hold model (category flag only, or per patient/case).
- Whether irreversible anonymisation/deletion is permitted at all for any
  clinical category.
- AI retention and DPA (R-30); message retention (`messageDays`).
- Whether the D-12 ledger keeps full original values.
