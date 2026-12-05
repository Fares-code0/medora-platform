# Medora database completion — security, privacy, integrity, performance

Branch `claude/db-security-perf-completion`, fast-forwarded to `origin/main` @ `01edb56` (PR #61 and PR #68
merged). **Nothing is committed, pushed or deployed. No CI was run.** All testing used disposable PostgreSQL
clusters (16.16, 18.4, 19.0) in the session scratchpad; the PostgreSQL server on port 5432 was never touched.

Detailed workstream evidence (SQL, plans, outputs) lives in the session scratchpad reports
(`ws1-security.md`, `ws3-patient-app.md`, `ws4-integrity.md`, `impl-ws{a,b,c,d,e,f,g,h}.md`,
`impl-wsa-critical.md`, `review-final.md`); this file is the consolidated result.

---

## 1. Verdict

**READY AFTER SPECIFIC FIXES.**

No known Critical or High issue remains open. Every finding has been fixed and verified as the restricted
runtime role, or recorded below. It is not "production ready" because:
- the owner decisions in §15 are still open;
- the full suite was never run in the real CI environment (Linux, Redis, port 5432), since CI was not authorised;
- the production steps in §11 (signing key, role hardening, UTC pin, preflight) have to be carried out by an
  operator.

## 2. Decision-by-decision matrix (owner-approved D-01 … D-12)

| Decision | Status | What was done | Evidence |
|---|---|---|---|
| D-01 Runtime role ≠ maintenance/privilege | **IMPLEMENTED AND VERIFIED** | Signed tenant context: HMAC-SHA256 over every context GUC (incl. `registering_patient`), key in owner-only `app_rls_private.context_key`, verified by definer `context_ok()`; one RESTRICTIVE `signed_tenant_context` policy per RLS table (catalog-driven, future tables via `ensure_signed_context_policies()`); every context getter verifies **at the moment of reading** (closes mid-statement `set_config` flips — CRITICAL-1/HIGH-1 found by the independent review); `<helper>_ctx` twins fed by InitPlans; row-trigger guard refuses unverified contexts; privileged-operation trail; audit-partition window (F-11); PUBLIC EXECUTE removed from `app_rls`; boot check refuses production without enforced signing or on an owner-member/bypass role (F-07); job timeouts abort further SQL (F-14); hardened call-site guard (F-12). | `db-privilege-signed-context` (23), `db-privilege-midstatement` (13), `db-privilege-session-timezone` (2); negative controls 19/23 and 10/12 fail without the migrations; independent re-review: all original PoCs and new angles fail |
| D-02 Identity/login tables by nature | **IMPLEMENTED AND VERIFIED** | 22 tables classified (`docs/multi-hospital/IDENTITY_TABLE_PROTECTION.md`); secrets readable only by the account or system; sessions by account/platform/own-hospital staff; `users` visibility by relationship, privileged columns only under system/platform; pre-auth flows run under system; link codes redeemed only through definer functions (no hospital can read codes); push token release via definer function | `db-identity-protection`, auth-* suites, `patient-account-link`, `push-delivery`, `platform-settings` (API keys) |
| D-03 Audit forgery | **IMPLEMENTED AND VERIFIED** | Trusted-attribution trigger on every partition: actor = verified context user, role stamped from DB, session must be the actor's, `occurred_at` = database clock (`statement_timestamp()`, ±2 min tolerance), attribution only through live/approved grants; append-only preserved; mid-statement anonymous-row forgery closed (MEDIUM-R1) | `db-audit-forgery`, `audit-ledger`, `audit-coverage`, midstatement MEDIUM-R1 test (fails without guard) |
| D-04 Optimistic concurrency | **IMPLEMENTED AND VERIFIED** (server-side) | Medical-record edit compares `updated_at` under the row lock → 409 `stale_write`, true version history; concurrent reschedules → 409; reschedule-request approval in one transaction; status transitions were already compare-and-set | `db-txn-integrity` (17) — negative control 11/17 fail on old code |
| D-05 Atomic outbox | **IMPLEMENTED AND VERIFIED** | 17 + 6 call sites publish via `publishWithin(tx)` inside the business transaction (appointments, oversight, time-off, patient booking/cancel/reschedule requests, labs, prescriptions, records, doctor verification/practice decisions, verification-reopened notices); dedupe key + SKIP LOCKED relay for duplicates. The license-expiry sweep is publish-only (nothing to make atomic) | `db-txn-integrity`, `outbox-transactional`, doctor-administration specs |
| D-06 Atomic idempotency | **IMPLEMENTED AND VERIFIED** | Claim committed inside the business transaction (`commitIdempotencyWithin`), fencing on a lost claim (`IdempotencyClaimLost` → 409 + rollback), release only for never-committed operations; booking, prescriptions, lab orders, reschedule requests, messaging create/send | `db-txn-integrity` (16 concurrent duplicates → 1 operation; rollback; `complete()` failure; fencing) |
| D-07 Satisfaction surveys | **IMPLEMENTED AND VERIFIED** | `hospital_id` added + backfilled from the appointment, trigger derives it and rejects mismatched patient/doctor; RLS: that hospital/system read, system writes; dashboard histogram stays aggregate | `db-identity-*`/WS-B specs, doctor-dashboard |
| D-08 Patient access grants | **IMPLEMENTED (DB layer) — backend integration NOT IMPLEMENTED** | Kept; RLS through the patient's hospital records, granter = caller, no self-grant, revoke once, never delete. No backend code path uses the table yet (reported, no workflow invented) | WS-B grant specs |
| D-09 Domain events | **IMPLEMENTED AND VERIFIED** | Requests may only append (hospital stamped from context; other-hospital/no-context refused); read/claim/update/delete only by the relay under system; PHI fields with no consumer (`medication`, `test`, `hasCriticalResult`) dropped from payloads | `db-events-isolation`, `outbox-transactional` |
| D-10 Retention & minimisation | **PARTIALLY IMPLEMENTED — REQUIRES OWNER APPROVAL** | Non-destructive only: `retention_policies` config (16 categories, all periods NULL = awaiting approval; CHECKs forbid destructive actions without period + approver; legal-hold flag); payload minimisation; proposal `docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md`. **No period chosen, nothing deleted/anonymised/archived** | `db-clinical-retention` (4) |
| D-11 Hospital-specific primary doctor | **IMPLEMENTED AND VERIFIED** | Expand/contract: per-hospital partial unique (+ legacy variant), then the global index dropped (index only, no data); chart shows only the viewer hospital's primary (fails closed to `null`); roster counts live primaries | `db-clinical-primary-doctor` (7) + API spec (1) |
| D-12 Legacy allergies & medications | **IMPLEMENTED (tooling) — import NOT RUN, REQUIRES OWNER APPROVAL** | Append-only provenance ledger `legacy_clinical_entries` (checksummed originals, `unverified_legacy`, never treated as current unless the source says so, hospital never guessed); dry-run / import / verify scripts (`prisma/backfill/legacy-clinical/`); nothing deleted; procedure in `docs/multi-hospital/LEGACY_ALLERGY_MEDICATION_MIGRATION.md` | `db-clinical-legacy-migration` (5): counts and checksums match, drift detected |

## 3. Earlier audit items (completion addendum A)

| Item | Status |
|---|---|
| H2 clinical hard deletes + history | **VERIFIED** — RESTRICTIVE `DELETE USING (false)` on 13 clinical root/history tables (owner + FK actions exempt; user erasure unchanged) |
| `app.scope='system'` self-promotion | **VERIFIED closed** (signed + verified context, D-01) |
| Maintenance vs runtime | **VERIFIED** — runtime template data-only; audit maintenance role; `harden-database.sql` (superuser steps incl. REVOKE TEMP, large objects) |
| Timezone-dependent date checks (H1) | **VERIFIED** — UTC-explicit CHECKs, VALIDATE in its own transaction (review MEDIUM-1); plus the real root cause found by WS-G: `@prisma/adapter-pg` writes offset-less timestamps read in the session zone → every connection now pinned `TimeZone=UTC` (app, seeds, raw pg clients, role templates) |
| Unvalidated constraint (L1) | **VERIFIED** — validated conditionally |
| Slot overlap → 409 (L2) | **VERIFIED** — `23P01` mapped to 409 `slot_conflict`; lock/pool timeouts on patient booking → 503 retryable |
| Lost updates | **VERIFIED** (D-04) |
| Outbox / idempotency atomic | **VERIFIED** (D-05/D-06) |
| Write guards (lead) | **VERIFIED** — read-only controlled access cannot write child clinical rows (F-03); patient scope cannot read internal records/notes/unreleased results or write clinical/status rows (P-1/F-05); no self-approved message access (F-04) |
| Status-machine backstops (M4), same-patient links (M6) | **VERIFIED** — triggers mirror `lab-status.machine.ts` / `record-status.machine.ts` exactly |
| Pre-existing runtime-role-only failures on main | **FIXED** — break-glass identity read and oversight content were broken in production-mode only (timezone root cause) |

## 4. Security architecture and privilege review

- **Boundary:** RLS (FORCE not used by design; owner exempt) + signed, per-read-verified tenant context + a
  NOSUPERUSER/NOBYPASSRLS/NOINHERIT runtime role owning nothing, refused at boot if it is (a member of) the owner
  or any bypassing role.
- **Verified as the real runtime role:**
  - cannot read the key;
  - cannot `SET ROLE` to privileged roles;
  - cannot execute `app_rls_private`;
  - no PUBLIC EXECUTE on context functions;
  - every SECURITY DEFINER function pins `search_path`;
  - cannot forge or replay signatures, or flip context mid-statement;
  - no cross-hospital or cross-patient reads or writes on the probed tables;
  - cannot hard-delete clinical history;
  - cannot forge audit attribution.
- **Accepted residual risks:**
  - an attacker with SQL execution can reuse its own signed context for up to 300 s;
  - the runtime role can call the `_ctx` twins directly, which reveals yes/no facts, never rows;
  - "no key installed ⇒ signing not enforced" during rollout (production refuses to start in that state);
  - hospitals can see the doctor directory;
  - platform can read session rows;
  - `staff_members`, `doctors`, `admin_profiles`, `platform_settings` and `platform_integrations` are still
    without RLS (§15).

## 5. Audit integrity verification

Forgery attempts as the runtime role were all refused or neutralised:
- wrong actor;
- backdated time;
- another hospital's attribution through a stale grant;
- multi-row actor swap;
- mid-statement anonymous row;
- UPDATE, DELETE or TRUNCATE on the ledger or a partition;
- creating partitions outside the window;
- dropping partitions.

Legitimate system and unauthenticated events (failed logins) still work. Partitions are bounded in UTC and stay
contiguous with older non-UTC-cut months (0 discontinuities, tested from UTC and from America/Los_Angeles
sessions).

## 6. Patient App database coverage

Full matrix: scratchpad `ws3-patient-app.md`. Summary after PR #68 and this work:
- **COMPLETE:**
  - auth, sessions and settings;
  - notifications;
  - profile read;
  - doctor and hospital discovery;
  - published slots and booking (concurrency-safe, idempotent);
  - cancellation;
  - staff-approved reschedule requests (no direct patient rescheduling);
  - lab-order status layer;
  - insurance policy view;
  - AI assistant (owner-scoped; history removed on unlink);
  - account linking.
- **BLOCKED BY DECISION:**
  - patient-visible medical records, results release (ADR-031 Proposed);
  - messaging (owner disabled);
  - profile edit;
  - insurance claims/verification;
  - data export (501);
  - consent version.
- **NOT REQUIRED:** emergency (operator numbers).
- **Privacy, enforced at the database:** the patient scope reads no internal record, private doctor note,
  unreleased result, other patient's data, other hospital's restricted data, audit row or event payload. The
  Patient App specs pass as the runtime role with signing enforced (reviewer: 7 files, 98/98).

## 7. Transactions and concurrency

- **Bookings:** 64 parallel bookings of one slot give exactly 1, and 0 overlapping active pairs.
- **Idempotency key:** 32 claims of the same key give 1 success.
- **Refresh rotation:** 24 parallel rotations give 1 rotation; the others take the grace path.
- **Record edits:** two concurrent edits give 200 + 409, with correct history.
- **Reschedules:** two concurrent reschedules give 200 + 409.
- **Patient booking under contention:** returns 503 (retryable) instead of 500.

The whole application runs at READ COMMITTED, relying on row locks plus compare-and-set; deadlocks and lock
timeouts map to 503.

## 8. Outbox and idempotency

See D-05 and D-06.
- **Outbox:** a rollback leaves no event; a commit leaves exactly one; duplicates are absorbed by the dedupe key.
- **Idempotency:** a retry after a committed request replays, or answers 409 `idempotency_request_committed`
  when only the marker was stored (patient booking). It is never re-executed. A lost claim fences the late
  original.

## 9. Retention and privacy proposal

`docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md`. These still need owner decisions:
- periods for each category;
- the legal-hold model;
- AI conversation retention;
- whether any irreversible deletion or anonymisation is allowed.

Deactivating a patient never erases medical history.

## 10. PostgreSQL 19 compatibility

| Check | 16.16 | 18.4 | 19.0 |
|---|---|---|---|
| All migrations deploy + `db:check` no difference | ✔ | ✔ | ✔ (89/89 via `prisma migrate deploy`) |
| Extensions (pgcrypto, btree_gist, citext, pg_trgm, pg_stat_statements) | ✔ | ✔ | ✔ |
| DB-level specs (21 files / 362 tests, WS-F) | 358 / 4 env | — | 358 / 4 env (same 4) |
| Catalog fingerprint vs 16 | — | — | identical except extension versions |
| Dump/restore 16 → 19 (4.26 M rows) | — | — | rows identical |
| `pg_upgrade --link` 16 → 19 | — | — | rows + catalog identical (needs `--no-data-checksums`, `localhost` on Windows) |
| Full backend suite as runtime role | — | 4,453 pass (before last fixes) | **4,443 pass; every failure classified, real ones fixed and re-run** (§14) |
| Hot-query plans/timings | baseline | same plans | same plans, faster or equal |

**No PostgreSQL 19 blocker.** `postgres:19-alpine` exists on Docker Hub (2026-11-23; digest
`sha256:cac45fb483ca…`; pin it). Configuration switch: see §13 (what was changed and what is left).

## 11. Performance (before → after, runtime role, 461k-appointment dataset)

| Path | Before | After |
|---|---|---|
| Admin hospital summary | 4,363 ms | 54–120 ms |
| Platform counts | 4,522 ms | 57–122 ms |
| Doctor appointments p1 | 467 ms | 10–19 ms |
| Doctor summary cards | 405 ms | 16 ms |
| Doctor dashboard KPIs | 468 ms | 34–66 ms |
| Records worklist | 498 ms | 43–81 ms |
| AI thread list (25) | 455–495 ms | ≈8 ms |
| Conversation inbox (last message) | 25–33 ms / 1,621 buf | 1.4 ms / 140 buf |
| Hospital week counts (new index) | 9 ms | 2.6 ms |
| Policy-heavy test suite (71 files) | 637 s | 516 s |

Causes:
- **Per-row RLS helper evaluation (F-13).** Policies now run the helpers as InitPlans, once per statement.
  The rewrite was proven equivalent by 1,216 tests (no new failure) and by the reviewer's 505-count comparison.
- **Whole-table aggregates and N+1 reads** in the AI and inbox paths.
- **A missing composite index** `appointments (hospital_id, starts_at)`; justified by its query, ~4.4 MB, no
  measurable write overhead.

Signing costs about 55 µs per verified read, plus about 0.2 ms per row written on five guarded tables.

Remaining:
- enum filters can't use indexes under RLS;
- a patient-name `ILIKE` under RLS can't use the trigram index (2.5 s on 19 for 50k patients);
- a full-table `count(*)` still runs the grant check per row;
- pool and timeout defaults (§15).

## 12. Operational readiness

- **New files:**
  - `backend/prisma/ops/preflight.sql`: read-only check; exits 3 on any failure, including invalid indexes;
  - `catalog-fingerprint.sql`, `row-fingerprint.sql` and `restore-drill.sh`, with a README;
  - `docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md`: logical backup, physical backup and PITR, restore with
    `--exit-on-error` and `PGTZ=UTC`, role provisioning order, recovering a half-applied migration, the
    migration safety checklist, monitoring, and the lesson that `fsync=off` lost a disposable cluster during
    this work.
- **Restore drill:** performed on 16 → 19.
- **Production prerequisites, in order:**
  1. `db:deploy` as the owner;
  2. `provision-runtime-role.sql` and `provision-audit-maintenance-role.sql`;
  3. `provision-context-key.sql` (key from the secret channel; the same base64 key goes in `DATABASE_CONTEXT_KEY`);
  4. `harden-database.sql` as a superuser;
  5. `ALTER DATABASE … SET timezone='UTC'`;
  6. `preflight.sql` must pass;
  7. start the app with `DATABASE_TENANT_CONTEXT=true`.

## 13. Change inventory

27 new migrations (`backend/prisma/migrations/20261205*`, additive; one drops only the superseded global
primary-doctor index after its replacement exists). One migration on this branch was edited and none on `main`:
`20261205141000` (uncommitted, only ever run on disposable databases) had its `VALIDATE` step moved into the new
`20261205141100`. 141 changed or added paths in total (`git status`):
- **Renumbered (2026-12-04, integration of `main` @ `c43de464`):** these 27 migrations were created as
  `20261128XXXXXX_<name>` and renamed to `20261205XXXXXX_<name>` (same suffix digits and names; every
  reference in code, SQL, specs and docs updated) so they sort after `main`'s `20261204*` migrations. They had
  only ever been applied to disposable databases; a database that applied the old names must be rebuilt.
- **Migrations:** `20261205100000_rls_write_guards` … `20261205194000_context_verified_trigger_guard` (list:
  `ls backend/prisma/migrations | grep 20261205`).
- **Schema:**
  - `07-scheduling.prisma`: primary-doctor uniques and the appointments index;
  - `11-platform.prisma`: audit `occurredAt` database default;
  - new `16-retention.prisma` and `16-legacy-clinical.prisma`.
- **Roles and ops:**
  - `prisma/roles/provision-runtime-role.sql`, `provision-audit-maintenance-role.sql`;
  - new `provision-context-key.sql`, `harden-database.sql`;
  - `prisma/ops/*`, `prisma/backfill/legacy-clinical/*`.
- **Backend `src/`:**
  - `shared/database` (signed context, UTC, boot checks, error mapping);
  - `shared/idempotency`, `shared/jobs`, `shared/outbox`, `shared/audit`, `shared/activity`, `shared/authz`,
    `shared/crypto`, `config/env.schema.ts`;
  - modules: appointments, medical-records, pharmacy, labs, patients, doctors, users, auth, messaging, ai,
    platform-settings.
- **Seeds:** `seed*.ts` (UTC).
- **Tests:**
  - new `db-privilege-*`, `db-identity-*`, `db-audit-*`, `db-events-*`, `db-txn-*`, `db-clinical-*`,
    `db-perf-*`, `rls-write-guards`;
  - adjusted for signed context, UTC and the new rules: rls-runtime-role, rls-inventory (CRLF),
    rls-patient-clinical-files, audit-ledger, audit-coverage, outbox-transactional, license-expiry,
    multi-hospital-data-model (version gate ≥ 16; PG18+ `23001` for RESTRICT), facility-foundation,
    rls-proposal (version gate ≥ 16), db-txn-integrity, messaging-oversight (grant-scoped count),
    audit-ledger (real clock, no longer drops the current month), tenant-scope-callsites (API-key entry),
    db-privilege-midstatement (MEDIUM-R1 case).
- **Docs:** `docs/multi-hospital/{IDENTITY_TABLE_PROTECTION, RETENTION_POLICY_PROPOSAL,
  LEGACY_ALLERGY_MEDICATION_MIGRATION, BACKUP_RESTORE_RUNBOOK, DATABASE_ROLES, RLS_DESIGN}.md`, this report.
- **PostgreSQL 19 standardisation** (applied after the full suite passed on 19, as authorised):
  - `backend/docker-compose.yml`: `postgres:19-alpine@sha256:cac45fb4…`, new volume `postgres19-data` at
    `/var/lib/postgresql` (a 16 volume cannot be opened by 19);
  - `.github/workflows/ci.yml`, `.github/workflows/perf-nightly.yml`: the same pinned image;
  - `README.md`, `backend/README.md`, `backend/perf/README.md`: wording.
- **Not changed:** `CLAUDE.md` still says "PostgreSQL 16 via Prisma" (line 14). Its own rules forbid rewriting
  existing instructions, so updating it is yours to approve. The CI workflow edits were verified only by YAML
  parsing, because CI execution was not authorised.

## 14. Tests executed (final)

- **Gates:**
  - `npm run typecheck`: 0 errors;
  - `npm run lint`: 0 problems;
  - `npm run build`: OK;
  - `db:check`: "No difference detected" on 18 and 19 with all migrations.
- **Full backend suite, app booted as the restricted runtime role, signing enforced:** PostgreSQL 18 and 19
  results below; environmental failures classified in `impl-wsh.md`.

**Final run: PostgreSQL 19.0, full backend suite** (297 spec files), with the app booted as the restricted runtime
role, signing enforced, database built with `prisma migrate deploy` (93/93 migrations):

| Pass | Passed | Failed | Skipped |
|---|---|---|---|
| Half 1 (149 files) | 2,232 | 12 | 47 |
| Half 2 (148 files) | 2,211 | 9 | 75 |
| **Total** | **4,443** | **21** | **122** |

The machine went into Modern Standby twice during half 2 (22:12 → 03:07 and 03:14 → 03:31, Windows
Kernel-Power events 506/507), which froze the run and timed out hooks that straddled the sleep. Keep-awake was
then enabled.

Every one of the 21 failures was classified, and every real one fixed and re-run:

| Failure | Class | Resolution |
|---|---|---|
| `tenant-scope-callsites` | real (new `runAsSystem` in the API-key service) | reviewed and allow-listed (pre-authentication lookup) — 10/10 |
| `messaging-oversight` audit-row count | test, caused by D-03 (database clock stamps insert time) | scoped to the grant's ref — passes |
| `rls-app-runtime` partition | pre-existing calendar time-bomb in `audit-ledger` (a fixed 2027 clock dropped the real current month in Nov 2026) | sweep uses the real clock and a 1985 month — passes, November survives |
| `multi-hospital-data-model` (port-gated, run with opt-in) | **PostgreSQL 18+/19 behaviour**: an ON DELETE RESTRICT violation reports `23001`, not `23503` (verified on 18.4 and 19.0) | version-aware expectation — 10/10. The app maps neither code, so app behaviour is unchanged |
| `doctor-profile`, `dashboard-coalescing`, `db-privilege-midstatement` catalog check, `db-audit-forgery`, `doctor-verification-documents`, `patients-reveal` | standby or timing | **re-run on a fresh PG19 DB: 216/217 pass**; the remaining `patient-working-hours-isolation` route sweep exceeds the 5 s default on this Windows machine, passes 5/5 with a longer timeout, and also fails on the baseline |
| redis-cache, redis health, redis-rate-limiter, rate-limit, redis-permission-cache, bullmq, badge-cache, reference-cache, metrics cache-hit, database-roles / rls-proposal / platform-admin-invariant (seed cache bust) | environment: **no Redis on this machine** | CI has Redis |
| envelope-key-rotation ×3, admin-bootstrap | environment: Windows `spawnSync npx ENOENT` | Linux CI unaffected |
| openapi-contract, production-seed-credentials | environment: Windows CRLF / back-slash paths | structural diff equal; Linux CI unaffected |
| isolated-database sweep, rls-runtime-role isolated retention | environment (5 s timeout / isolated DB beside port 5432) | — |
| facility-foundation (port-gated, opt-in) | — | passes on PG19 |

**PostgreSQL 18.4:** the same full suite ran earlier, before the last fixes: 4,453 passed and 30 failed, the
same classes. Its real failures (license-expiry, API keys, push tokens) were fixed and re-run by WS-H. The
policy-heavy subset passed with and without the InitPlan rewrite: 1,216 tests, no new failure.

**PostgreSQL 16.16:** database-level specs (WS-F): 358/362, the same 4 environment failures as on 19.

**Independent review:** found CRITICAL-1, HIGH-1 and MEDIUM-1, and later MEDIUM-R1; all fixed. Its re-review
verdict: CRITICAL-1 and HIGH-1 closed. Its runs: `db-privilege-*` 35/35 and Patient App specs 98/98, both as
the runtime role.

## 14b. Owner-review documents (2026-11-30, nothing applied)

| Topic | Document | State |
|---|---|---|
| A/B: PostgreSQL 19 compatibility, proposed `CLAUDE.md` line, production upgrade plan | [PG19_COMPATIBILITY_AND_UPGRADE_PLAN.md](PG19_COMPATIBILITY_AND_UPGRADE_PLAN.md) | Dev/CI switched; `CLAUDE.md` and production await final confirmation |
| C: D-12 legacy allergy/medication import | [D12_LEGACY_IMPORT_PLAN.md](D12_LEGACY_IMPORT_PLAN.md) | deferred; dry run only on a seeded disposable DB (3 legacy allergy rows, 3 patients); **import not run** |
| D: database connection settings | [CONNECTION_SETTINGS_PROPOSAL.md](CONNECTION_SETTINGS_PROPOSAL.md) | proposed values only; nothing applied |
| E: retention and legal holds | [RETENTION_AND_LEGAL_HOLDS.md](RETENTION_AND_LEGAL_HOLDS.md) (+ `docs/multi-hospital/RETENTION_POLICY_PROPOSAL.md`) | deferred; no period chosen, nothing deleted |
| F: clinical exposure matrix (patient / doctor / reception / hospital admin / platform admin) | [CLINICAL_EXPOSURE_MATRIX.md](CLINICAL_EXPOSURE_MATRIX.md) | for approval; no rule changed |

**Limitations surfaced by the clinical exposure analysis** (reported, not changed):
- **Same database scope for all hospital roles:** the database does not distinguish doctor, reception and
  hospital admin. All run in the same `hospital` scope, so reception and admins are kept away from clinical data
  by the **API only** (PatientScopeService).
- **Cross-hospital access is wider at the database than at the API:**
  - the API limits break-glass and information-request reads to the granted categories;
  - the database exposes every clinical table of that patient at that hospital, read-only, during a live grant;
  - patient notes and medications have no category.
- **Hospital admin reading clinical summaries:** a hospital admin can read clinical summaries of its own
  patients after a second admin approves an exceptional-access request. The read path does not check role (owner
  question).
- **Patients see appointment `notes`:** the patient sees the single appointment `notes` column, which staff and
  the patient both write. `bloodType` and lab `testName` are also patient-visible; owner question.
- **Hard-delete guard coverage:** `patient_notes`, allergy and medication tables are not under the hard-delete
  guard; they are soft-deleted by the application.
- **RLS can be switched off:** RLS is enforced only with `DATABASE_TENANT_CONTEXT=true`, whose default is off.
  The production boot check refuses an unsafe role; preflight and the runbook require it on.
- **Possibly unreachable route:** `/admin/record-issues` appears unreachable to both admin tiers (unverified;
  reported).

## 15. Remaining blockers and owner decisions

**REQUIRES OWNER APPROVAL**
1. **Retention:** periods, legal holds, archival/anonymisation, AI conversation retention; WAL and base-backup
   retention.
2. **Legacy migration:** run the import in production; how to handle legacy entries with ambiguous status.
3. **Clinical semantics:**
   - may one doctor be primary for a patient at two hospitals (the `one_live_per_pair` index is still global);
   - should `patientsCount` include consulting assignments;
   - staff `notes` in the patient appointment detail; `bloodType` and `testName` exposure;
   - ADR-031 (results release) and ADR-033 Q3/Q4.
4. **Client-supplied version (`If-Match`):** for records, profile and reschedule; today only the server-side
   interleaving window is guarded.
5. **Database configuration:**
   - pool and timeouts: `DATABASE_POOL_MAX`, `idle_in_transaction_session_timeout` (recommended 60 s),
     whether the runtime role gets a `statement_timeout` (an existing decision prefers transaction-local
     timeouts);
   - staging enforcement of the signing and role boot checks.
6. **Visibility and identity scope:** doctor-directory visibility for hospitals; RLS for `staff_members`,
   `doctors`, `admin_profiles`, `platform_settings` and `platform_integrations`; unauthenticated audit events
   with no context (recommend keeping); user erasure cascades (unchanged).
7. **Backfill / re-alignment:** timestamps written on non-UTC sessions; re-aligning existing audit partitions;
   check `SHOW TimeZone` on production first.
8. **PostgreSQL 19 rollout:** dev/CI are switched (pinned digest); production needs an upgrade window (dump/restore
   or `pg_upgrade --link --no-data-checksums`, rehearsed 16 → 19 with 4.26 M rows identical). Update `CLAUDE.md`
   line 14 if you approve.

**NOT IMPLEMENTED** (needs product scope): backend use of `patient_access_grants`; slot-publishing API;
insurance claims and verification; data export.

**BLOCKED (environment):** CI-only behaviour (Redis, Linux paths, port 5432) can only be confirmed in CI.
