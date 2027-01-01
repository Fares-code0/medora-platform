# Database Role Separation (WP-5)

**Status:** designed and **verified on disposable PostgreSQL 16**; **not deployed** (no environment's
credentials or configuration were changed). Template: `backend/prisma/roles/provision-runtime-role.sql`.
Tests: `backend/test/database-roles.e2e-spec.ts`. Prerequisite for RLS (#19, blocker B2).

## 1. Why

The application, migrations and seeds all connect as one role, which owns every table and is a superuser
in CI/Compose. A superuser bypasses RLS always; a non-superuser owner bypasses it unless `FORCE` is set
(`RLS_DESIGN.md` §1). Hospital-isolation policies can only bind a **different** role.

## 2. Roles

| Role | Purpose | Attributes | Privileges |
|---|---|---|---|
| **Owner / migration** (today `medora`) | `prisma migrate deploy`, seeds, DDL, ownership of all objects | Owns the schema objects; need not be a superuser in production | Everything on its objects; bypasses RLS as owner (required for migrations and seeds) |
| **Runtime** (e.g. `medora_app`) | The application's `DATABASE_URL` | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT`, `LOGIN` with a secret password; owns nothing | `USAGE` on `public`; `SELECT/INSERT/UPDATE/DELETE` on all tables; **only `SELECT/INSERT` on `audit_events`** (ADR-007 R2); `USAGE/SELECT` on sequences; functions only through `PUBLIC` plus explicit `EXECUTE` on `create_audit_events_partition` and the `app_rls` helpers — **no** blanket or default function grant, and **no** audit retention (H1); default privileges for future owner-created tables and sequences |
| **Audit maintenance** (`medora_audit_maintenance` group + a login, e.g. `medora_audit_retention`) | Audit partition retention only, from `npm run audit:retention`, scheduled by operations | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`; owns nothing; never the application's `DATABASE_URL` | `SELECT` on `platform_settings` (the retention window); `EXECUTE` on `create_audit_events_partition` and `drop_audit_events_partition`; nothing else (template `prisma/roles/provision-audit-maintenance-role.sql`) |
| **Backup** (e.g. `medora_backup`), optional | `pg_dump` for a scheduled backup, without the owner's password or a superuser (#111, #112). Given to the backup job only | `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`, **`BYPASSRLS`**; owns nothing; read-only sessions by default | `pg_read_all_data` and nothing else: every row of every hospital, and the signing key, as a dump holds them. No write, no `EXECUTE` on our functions (template `prisma/roles/provision-backup-role.sql`; needs a superuser) |
| Read-only | — | **Not created**: no current consumer needs it (reports run inside the application). Add only with a concrete user. | — |

Not granted to the runtime role, on purpose: `CREATE` on the schema, `TRUNCATE`, `REFERENCES`, `TRIGGER`,
ownership, role or database creation.

## 3. Verification (PostgreSQL 16.15, disposable)

`database-roles.e2e-spec.ts` runs the real template in rolled-back transactions:

| Property | Result |
|---|---|
| Not superuser, no BYPASSRLS, no CREATEROLE/CREATEDB, owns 0 relations | ✔ |
| SELECT / INSERT / UPDATE / DELETE application data; `nextval` on reference sequences | ✔ |
| `audit_events`: INSERT allowed; UPDATE and DELETE refused (`42501`) | ✔ |
| `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE`, `TRUNCATE`, `CREATE ROLE` refused; `GRANT` without grant rights changes nothing | ✔ |
| A table created later by the owner is readable through default privileges | ✔ |
| Bound by RLS (proposal) while the owner bypasses it; no context → no rows | ✔ |
| Owner/migration role keeps DDL | ✔ |
| No role left behind | ✔ |

**Whole-application check.** The full backend suite was run with `DATABASE_URL` pointing at a role
provisioned from the template (committed in a throwaway database, dropped afterwards): **3,759 tests
passed**. Every failure was classified:

- **Test infrastructure (expected):** suites that create roles or databases (`database-roles`,
  `rls-proposal`, `admin-bootstrap`, envelope-key-rotation suites), and suites whose guard requires the
  `medora` user (Phase 21, facility, RLS).
- **Test cleanup of the append-only ledger (expected):** `audit-coverage`, `audit-ledger`, `audit-pivot`,
  `schema-platform` delete their own audit rows, and say in comments that they rely on running as the
  owner. The runtime role correctly cannot.
- **One application path (finding §4):** the audit retention job.

## 4. The audit partition jobs (resolved — F-05, then corrected by H1)

`AuditRepository` creates monthly partitions through `create_audit_events_partition(date)` and drops
expired ones through `drop_audit_events_partition(text)`, both owner-defined `SECURITY DEFINER`
functions with a pinned `search_path = pg_catalog, public` and schema-qualified DDL (migration
`20261125090000_audit_partition_hardening`), so no application role holds a DDL right of its own.

- Creation accepts only the first day of a month and secures the new partition at once (every
  non-owner privilege revoked, RLS on with no policy), so a partition is never addressed directly. The
  runtime role may create: an empty, secured future month destroys nothing.
- **Dropping is not the runtime role's (H1, migration `20261125100000_audit_retention_maintenance_role`).**
  F-05 originally let the runtime role call the drop, which — with the template's former blanket
  `GRANT EXECUTE ON ALL FUNCTIONS` — let the application role (or anything that compromised it) delete
  any past month of the append-only ledger. Now:
  - `audit_retention_entitled()` is true only when the *session* user owns the ledger or belongs to
    `medora_audit_maintenance`; the drop function refuses everyone else (`42501`) **whatever EXECUTE
    grants exist**;
  - the runtime template grants no function wholesale and revokes the drop and the other owner-only
    helpers; the migration strips existing grants from every non-owner, non-maintenance grantee;
  - the in-app sweep still keeps future months ready, and reports expired months as `deferred`;
  - retention is `npm run audit:retention` (`src/cli/audit-retention.ts`), run by operations with
    `AUDIT_MAINTENANCE_DATABASE_URL`, refusing to start unless the database says the connection is
    entitled. It boots only `AuditRetentionCliModule` (configuration, one database client, the
    retention policy, the audit repository and retention service) — never the application module, whose
    lifecycle hooks (for example the refresh-successor sweep over `sessions`) would run under a role
    that may not read those tables, and must not be granted them. The drop's own rules are unchanged: only an ended `audit_events_YYYY_MM` month, never the
    DEFAULT partition or another table; the window is `retention.auditLogDays`.
- Proven by `rls-runtime-role.e2e-spec.ts` (the runtime role is refused every route to removing a month —
  the drop, the owner-only helpers, `DROP`/`DETACH`/`TRUNCATE` — even after an explicit re-grant; the
  maintenance role drops only a past month), `rls-app-runtime.e2e-spec.ts` (the application as the
  runtime role defers) and `database-roles.e2e-spec.ts`.

## 5. Deployment requirements (operations)

1. Run `db:deploy` as the owner role, then the template (tokens replaced) as the owner role.
   In production and staging `db:deploy` requires verified TLS: `APP_ENV`, `DATABASE_SSL_MODE=verify-full` and
   `DATABASE_SSL_CA_FILE` set, and no TLS parameter in the URL (#342, `backend/docs/PRODUCTION_SETUP.md` §5).
2. Set the runtime role's `LOGIN PASSWORD` through the secret channel; never commit it.
3. Point the application's `DATABASE_URL` at the runtime role; keep migrations and seeds on the owner
   role. Provision the audit maintenance role from `provision-audit-maintenance-role.sql`, give its
   login's URL to the scheduled `npm run audit:retention` as `AUDIT_MAINTENANCE_DATABASE_URL` (never to
   the application), and schedule it (daily is enough).
   **3a. Backup role (proposed, for review by Security and the database lead).** Before the first scheduled backup, as a superuser:
   `sed -e 's/__BACKUP_ROLE__/medora_backup/g' backend/prisma/roles/provision-backup-role.sql | psql "<administrator connection>" -X -v ON_ERROR_STOP=1`,
   then its `LOGIN PASSWORD` through the secret channel. It is one transaction, and it makes a new role or renews
   the one it made. It refuses an existing role that lacks either backup right (`BYPASSRLS`, `pg_read_all_data`), has `REPLICATION`, is a
   superuser, owns anything, may write anything or is a member of another role. If the backup role itself lost one of the two rights, give
   that right back by hand, or drop the role and run the template again. `pg_dump` stops with an error if the role loses `BYPASSRLS`; it never
   leaves rows out silently. A provider without a superuser may not allow this role: then the owner role takes the backup.
   `backend/test/backup-role.e2e-spec.ts` covers all of it.
4. Re-run the template after any migration that adds an append-only table (the `REVOKE` must be repeated),
   unless the migration itself refuses the change with a restrictive policy (§7).
   **4a. The migration ledger is read-only for the runtime role (#274).** The template revokes every
   privilege on `_conventions_reference` and leaves only `SELECT` on `_prisma_migrations` (the staging boot
   check reads it; nothing reads `_conventions_reference`). No migration can name the runtime role, so an
   environment provisioned before this change gets it by **re-running the template** as the owner role
   (step 1). The equivalent one-off statements, as the owner role:

   ```sql
   REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public._prisma_migrations FROM <runtime role>;
   REVOKE ALL ON public._conventions_reference FROM <runtime role>;
   ```

   Verify: `SELECT has_table_privilege('<runtime role>', 'public._prisma_migrations', 'INSERT')` (and `UPDATE`,
   `DELETE`) and the same for `_conventions_reference` (any privilege) must all return `false`.
5. Rollback: point `DATABASE_URL` back at the owner role — immediate, no data change.
6. **Migration `20261127120000_r02_patient_clinical_files_deny` (R-02, PR-68): run the pre-apply checks
   first.** As the owner role, with the tokens replaced, before `db:deploy` reaches this migration:

   ```bash
   sed -e 's/__RUNTIME_ROLE__/medora_app/g' -e 's/__OWNER_ROLE__/medora/g' \
     backend/prisma/roles/r02-preapply-check.sql | psql "<owner connection>" -v ON_ERROR_STOP=1
   ```

   It is read-only and prints `R-02 pre-apply checks passed`. Any `R-02 check N failed` means **stop**: do
   not deploy, and do not edit the check to pass. The checks are: exactly four permissive policies on
   `files`; the runtime role an explicit EXECUTE grantee of `app_rls.file_in_my_conversation` with SELECT
   on `files`, and PUBLIC not; the owner owning `files`, `users`, `roles` and the three clinical link tables,
   none with FORCE RLS. The migration grants its helper to the runtime role itself, so no template re-run
   is needed for it. Design: `docs/audits/PR-68-R02-PATIENT-FILE-ACCESS-DESIGN.md` §11–§12.
   **6a. The PR-68 order (#70).** The four migrations `20261126100000_patient_appointment_actions`,
   `20261126110000_patient_account_link_codes`, `20261126120000_patient_ai` and
   `20261127120000_r02_patient_clinical_files_deny` are applied by one `db:deploy`. In each environment,
   as the owner role, in this order, keeping each output (template: `audit-reports/TEMPLATE-pr68-deploy-run.md`):
   1. `npx prisma migrate status` — which of the four are pending, and no failed row (`finished_at IS NULL`).
   2. The R-14 duplicate preflight, whenever `20261126100000` is pending. It raises if any published slot
      has more than one live appointment (every status except `cancelled`, `completed`, `no-show`, so a
      `rescheduled` row counts):

      ```bash
      psql "<owner connection>" -v ON_ERROR_STOP=1 -f backend/prisma/roles/pr68-preapply-check.sql
      ```

      It prints `PR-68 R-14 pre-apply check passed`. A failure means **stop**; resolve the duplicates with
      the clinical owner, never edit the check.
   3. `r02-preapply-check.sql` (step 6) whenever **any** of the four is pending, because one `db:deploy`
      applies them all and reaches R-02 last.
   4. A maintenance window for `20261126100000`: it builds two unique indexes on `appointments` without
      `CONCURRENTLY`, which blocks writes to `appointments` for the duration of the build.
   5. `db:deploy` as the owner.
   6. The R-02 post-apply check (read-only, tokens replaced):

      ```bash
      sed -e 's/__RUNTIME_ROLE__/medora_app/g' backend/prisma/roles/r02-postapply-check.sql         | psql "<owner connection>" -v ON_ERROR_STOP=1
      ```

      It prints `R-02 post-apply checks passed`: `files_read` calls `file_denied_to_patient` (or its
      statement-stable twin `file_denied_to_patient_ctx`) and no longer `file_of_current_patient`; each
      helper exists, is SECURITY DEFINER, is not executable by PUBLIC, and the runtime role holds EXECUTE. If
      the twin lacks EXECUTE, re-run `provision-runtime-role.sql`.
   7. A smoke test as the runtime role: `GET /me/appointments`, `GET /me/lab-orders`, and a staff file
      download.

   **6b. The patient-scope migrations (#235).** `20261204130000_rls_clinical_write_policies`,
   `20261204140000_rls_patient_cancel_attribution` (#85), `20261208100000_patient_scope_clinical_read_deny`
   (#84) and `20261208110000_reschedule_request_patient_guards` (#86) have their own pre-apply checks in
   `backend/prisma/roles/` (`rls-clinical-write-`, `patient-read-deny-`, `reschedule-request-guards-preapply-check.sql`).
   **Each pre-apply check validates the state immediately before its own migration.** One `db:deploy` applies
   every pending migration, so when several are pending the later checks cannot all be run up front: on a
   database still waiting for #85, `patient-read-deny-preapply-check.sql` fails (it expects the policy shape
   later migrations produce), while the #85 and #86 checks pass. Rehearse the upgrade stepwise on a restored
   copy first (each check right before its migration), run the checks that apply to the current state
   before the real `db:deploy`, and rely on the post-apply check below for the end state. Evidence:
   `audit-reports/2026-12-12-issue-235-local-rehearsal.md`.
   After `db:deploy`, run the read-only post-apply check as the owner, then the runtime-role smoke test:

   ```bash
   sed -e 's/__RUNTIME_ROLE__/medora_app/g' backend/prisma/roles/patient-scope-postapply-check.sql         | psql "<owner connection>" -v ON_ERROR_STOP=1
   ```

   It prints `patient-scope post-apply checks passed (#84 #85 #86)`; any failure names the table, policy or
   function, and means a migration is missing, was rolled back, or was reopened by a later change: do not
   proceed to the smoke test.

   `backend/prisma/roles/verify-patient-scope-deploy.sh pre|post` wraps the above, and the deploy's other pre-apply checks
   (GHP, soft-delete partial uniques, queue ticket), for an operator. It exits 1 on any failed check or if it cannot
   connect. It records the migration ledger, runs only the pre-apply checks that apply to the current state (and
   says why it skips the others), and runs the post-apply checks, all in a server-enforced read-only session.
   Readiness, deployment and rollback plan: `audit-reports/2026-12-12-issue-235-production-readiness.md`. Plan and
   run template:
   `audit-reports/2026-12-12-issue-235-environment-plan.md`, `audit-reports/TEMPLATE-235-deploy-run.md`.

   Nothing in the repository applies these; each environment's run is a separate, approved operation.

7. **A failed migration: `prisma migrate resolve` before any retry.** Prisma does **not** add a
   `BEGIN;` … `COMMIT;` of its own to a PostgreSQL migration. Only the migrations whose files contain a
   top-level `BEGIN;` … `COMMIT;` are guaranteed to leave the database unchanged on failure. Counted from
   the migration files: **46 carry their own transaction, 64 do not.**

   Every other migration (the remaining 46, including R-02 `20261127120000`, `20261204130000`,
   `20261204140000`, `20261204150000` and all `20261205110000`+ ones except `20261205160000`) carries its own
   top-level `BEGIN;` … `COMMIT;`. **The 64 migrations without one** (checked per file for a top-level
   `BEGIN;`):

   ```text
   20260814120000_enable_extensions
   20260814124013_conventions_reference
   20260825162641_m5_1_enums_lookups_files
   20260825163417_m5_2_identity
   20260825164010_m5_3_people_clinic
   20260825164448_m5_4_patients_availability
   20260825165251_m5_5_catalogues
   20260825165807_m5_6_scheduling
   20260826122635_m5_7_medical_records
   20260826123104_m5_8_labs_pharmacy
   20260826123621_m5_9_communication_settings
   20260826124528_m5_10_platform_audit_triggers
   20260826125022_m5_11_adr010_tables
   20260826190000_m6_3_session_rotation
   20260901041917_fix_scheduled_report_recipients_text
   20260902190000_adr030_patient_user_link
   20260906120000_adr035_admin_invitations
   20260911090000_m7_4_permission_matrix_state
   20260911100000_m10_patient_identity_sequence
   20260913120000_m11_appointment_reference_sequence
   20260913140000_m12_record_versions
   20260913160000_m13_prescription_reference_sequence
   20260915090000_m14_lab_order_reference_sequence
   20260918120000_m19_1_domain_events_outbox
   20260918130000_m19_5_delivery_sending_state
   20261024090000_br_dec_004_record_version_reason
   20261024150000_br_dec_003_removal_reasons
   20261030090000_admin_bootstrap_invitation
   20261030140000_trusted_device_push_token
   20261105100000_idempotency_records
   20261113090000_index_review
   20261113100000_appointment_no_overlap
   20261121090000_session_refresh_grace
   20261122150000_hospital_core
   20261123100000_fix_scoped_clinical_link_trigger
   20261123120000_drop_audit_events_hospital_fkey
   20261124100000_multi_hospital_enforcement
   20261124110000_platform_admin_grants
   20261124110100_platform_admin_grants_erasure
   20261124130000_rls_enforcement
   20261124140000_rls_patient_registration
   20261124141000_rls_patient_registration_marker
   20261125090000_audit_partition_hardening
   20261125091000_audit_append_attribution
   20261125092000_platform_admin_invariant
   20261125093000_appointment_same_hospital_reassignment
   20261125094000_exceptional_access_requires_approver
   20261125095000_rls_files_conversations
   20261125096000_rls_notifications_self_scope
   20261125097000_rls_message_flags_oversight
   20261125098000_rls_ai_conversations_owner
   20261125100000_audit_retention_maintenance_role
   20261125101000_rls_idempotency_records_owner
   20261125102000_legacy_ownership_requires_evidence
   20261125103000_authz_version_database_enforcement
   20261125104000_revoke_public_tenant_scope_guard
   20261126100000_patient_appointment_actions
   20261126110000_patient_account_link_codes
   20261126120000_patient_ai
   20261204100000_job_dead_letters
   20261204120000_audit_partition_secure_idempotent
   20261204160000_job_schedule_leases
   20261205100000_rls_write_guards
   20261205160000_appointments_hospital_starts_idx
   ```

   Of those, the ones that create or change RLS policies are: `20261124130000`, `20261124140000`, `20261124141000`, `20261125090000`, `20261125091000`, `20261125095000`, `20261125096000`, `20261125097000`, `20261125098000`, `20261125101000`, `20261126100000`, `20261204120000`, `20261205100000`.
   The list is reproducible with `grep -LiE '^\s*BEGIN\s*;' backend/prisma/migrations/*/migration.sql`.

   Observed with Prisma 7.10.1 on PostgreSQL 19: `prisma migrate deploy` sends a file as one multi-statement
   query, which PostgreSQL runs as a single implicit transaction, so a failure of `20261126100000` on a
   duplicate slot left **no** table or index behind, only the failed `_prisma_migrations` row. Do not rely on
   that: a file applied by hand with `psql -f`, or by any client that sends statements one at a time,
   commits each statement on its own (this is what `test/pr68-deploy-checks.e2e-spec.ts` reproduces).

   Prisma records the failed migration (`P3009`/`P3018`, `finished_at` NULL), and every later `db:deploy`
   refuses to run until it is resolved:
   1. Read the error, and find the failed row in `_prisma_migrations` (`finished_at IS NULL`).
   2. Confirm the state. For a migration with its own transaction it is unchanged (for R-02: `files_read`
      still references `file_of_current_patient`, and `app_rls.file_denied_to_patient` does not exist). For
      one without, check what exists and repair it by hand to the before-state first.
      **Repair of `20261126100000`** (read from its file; run as the owner, in this order, all `IF EXISTS`):

      ```sql
      DROP TABLE IF EXISTS public.appointment_reschedule_requests;   -- its 4 indexes, 3 CHECKs, trigger, 4 policies go with it
      DROP INDEX IF EXISTS public.appointments_one_live_booking_per_slot;
      DROP INDEX IF EXISTS public.appointments_id_hospital_key;
      ```

      The table goes first because its foreign key uses `appointments_id_hospital_key`. The indexes on the
      table are `appointment_reschedule_requests_appointment_idx`, `…_hospital_status_idx`, `…_slot_idx` and
      `…_one_pending`.
   3. Mark it rolled back: `npx prisma migrate resolve --rolled-back <migration_name>` (as the owner role,
      `DATABASE_URL` pointing at the owner).
   4. Fix the cause (duplicate slots: step 6a.2; R-02: the pre-apply checks of step 6), then `db:deploy` again.

   Use `--applied` **only** if the migration's changes are verifiably all present. Never use it to skip
   a migration that did not complete.
8. **Rolling back R-02.** `backend/prisma/rollbacks/20261127120000_r02_patient_clinical_files_deny.down.sql`
   restores the previous `files_read` policy exactly and drops the helper. That reopens the database-level
   patient read path, so it needs the same approval as the migration. Ship it as a **new** migration (a
   later timestamp, same SQL) so that `_prisma_migrations` stays truthful. Never edit or delete the
   applied R-02 migration.
9. **Migration `20261204130000_rls_clinical_write_policies` (#69, #85): run the pre-apply check first.**
   As the owner role, before `db:deploy` reaches it:

   ```bash
   psql "<owner connection>" -v ON_ERROR_STOP=1 -f backend/prisma/roles/rls-clinical-write-preapply-check.sql
   ```

   Read-only; prints `RLS clinical write pre-apply checks passed`. Any `RLS write check N failed` means
   **stop**: the policies the migration drops are not the expected ones. Rollback:
   `backend/prisma/rollbacks/20261204130000_rls_clinical_write_policies.down.sql` restores the previous
   policies exactly (it reopens patient-scope and controlled-access writes); ship it as a **new** migration,
   as in step 8. The check also refuses a table with row level security disabled, or a policy that does
   not apply `TO PUBLIC` (check 5).
10. **Migration `20261204140000_rls_patient_cancel_attribution` (#169 review L-a, L-b).** Applies after
   step 9 and needs no pre-apply check: it replaces three policies that step 9's migration created
   (`appointments_update`, `appointment_events_insert`, `appointment_reschedule_proposals_update`) inside
   one transaction, and a `DROP POLICY` on a missing policy aborts it. A patient's cancel must name the
   patient as `updated_by`, its CANCEL event must carry the patient as `actor_id` and `detail.by =
   'patient'`, with one CANCEL event per appointment, and a pending proposal may be expired only on an
   appointment the patient has cancelled. It adds `app_rls.own_appointment_has_cancel_event(uuid)`
   (SECURITY DEFINER, no PUBLIC EXECUTE; granted to the roles that may insert `appointment_events`).
   Rollback: `backend/prisma/rollbacks/20261204140000_rls_patient_cancel_attribution.down.sql` restores
   step 9's three policies exactly and drops the helper; ship it as a **new** migration, as in step 8.
   - **Any role later given INSERT on `appointment_events` also needs EXECUTE on the helper.** PostgreSQL
     checks it whenever the policy is evaluated, staff inserts included, so without it every insert by
     that role fails (closed, but an outage). `provision-runtime-role.sql` grants it to the runtime role.
   - **An environment that applied step 9 before check 5 existed** has never run check 5. Once, as the
     owner, after `db:deploy`, confirm that both queries return no rows:

     ```sql
     SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
        AND c.relname IN ('appointments','appointment_events','appointment_reschedule_proposals','patients')
        AND NOT c.relrowsecurity;
     SELECT c.relname, p.polname FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
      WHERE c.relnamespace = 'public'::regnamespace AND p.polroles <> ARRAY[0]::oid[];
     ```

     The full table list is check 5 of `rls-clinical-write-preapply-check.sql`.
11. **Migration `20261204150000_appointment_events_one_patient_cancel` (#174).** Applies after step 10.
   Adds the partial unique index `appointment_events_one_patient_cancel` on `(appointment_id)` where
   `action = 'cancel' AND detail ->> 'by' = 'patient'`: step 10's "one CANCEL event" probe is a read
   before the insert, which two concurrent patient transactions, or one multi-row INSERT, both pass. Staff
   and system CANCEL events are outside the predicate. Before deploying, as the owner, confirm this returns
   no rows (the migration itself aborts, changing nothing, if it does):

   ```sql
   SELECT appointment_id, count(*) FROM public.appointment_events
    WHERE action = 'cancel' AND detail ->> 'by' = 'patient'
    GROUP BY appointment_id HAVING count(*) > 1;
   ```

   The build takes a SHARE lock on `appointment_events` (reads continue, event inserts wait) with a 10 s
   `lock_timeout`; if the timeout expires the migration aborts cleanly and can be re-run. Rollback:
   `backend/prisma/rollbacks/20261204150000_appointment_events_one_patient_cancel.down.sql`, shipped as a
   **new** migration together with removing the `@@unique` from `07-scheduling.prisma`.
12. **Migration `20261231030100_patient_cancel_event_shape` (#174, owner decision L1 of 2026-12-10).** Applies
   after step 11 and needs no pre-apply check: it adds one RESTRICTIVE insert policy,
   `appointment_events_patient_cancel_shape`, and reads no stored row. In scope `patient` the CANCEL event
   must carry exactly `{"by": "patient", "reasonCode": <known code>}`, a reason that starts with
   `patient:<that code>` and equals the appointment's `cancelled_reason`, a status the patient may cancel
   from, the account's own name and the present time. Staff and system events are not touched. **A new
   patient reason code needs a migration as well as the application change.** Rollback:
   `backend/prisma/rollbacks/20261231030100_patient_cancel_event_shape.down.sql`.
13. **Migration `20261231030200_patient_lab_order_status_view` (#236).** Applies after step 12 and needs no
   pre-apply check: it creates one view and changes two policies of `lab_orders`, and touches no row. **Deploy
   it together with the application version that reads the view.** An older application answers patients an
   empty lab list until it is replaced; a newer one before the migration answers `GET /me/lab-orders` with an
   error. The migration grants `SELECT` on the view to every role that may read `lab_orders`. Afterwards run
   `patient-scope-postapply-check.sql` (check 6). Rollback: the application first, then
   `backend/prisma/rollbacks/20261231030200_patient_lab_order_status_view.down.sql`.
14. **Migration `20261231090000_lab_order_isolation` (#236).** Applies after step 13, in the same release, and
   needs no pre-apply check: it touches no row. It makes the view's rule hold for every role, cuts every grant
   on it back to `SELECT` (none for PUBLIC), and adds the staff-category rule of `lab_orders`, of
   writes to its four child tables and of lab-attachment files. It locks those six tables for the change (`lock_timeout`
   5 s). A later migration that changes the view, one of these policies or `app_rls.lab_actor_ctx` must update check 6 too.
   - **`SELECT` only, in both install orders.** The default privileges of `provision-runtime-role.sql` reach a
     new view with write rights; the migration removes them. Provisioning after the migration, or again, ends
     at `SELECT` too. A new view needs the same two steps.
   - **Any role later given access to `lab_orders` or `files` also needs EXECUTE on
     `app_rls.lab_actor_ctx(text, uuid)`**; without it its statements fail (closed). `provision-runtime-role.sql`
     grants it to the runtime role.
   - **The rule is only as strong as the signed context (§6).** Until a key is installed, `context_ok()` accepts
     an unsigned one. In production and staging the application refuses to start without an installed, matching
     key.
   - Afterwards run `patient-scope-postapply-check.sql` (check 6). Rollback:
     `backend/prisma/rollbacks/20261231090000_lab_order_isolation.down.sql`, before step 13's. It keeps the
     grants at `SELECT`.

## Running the e2e suite as the runtime role (#136)

The `backend` CI job runs the e2e suite as the database **owner**, which RLS does not bind. The
restricted role is therefore exercised by a separate required job, `backend-runtime-role`
(`.github/workflows/ci.yml`), that the `ci` aggregate gate also waits for. It runs for the same
changes as `backend` (`needs.changes.outputs.backend`); a skipped job is accepted, a failed one is not.

What the job does, in order, against its **own** `postgres:16-alpine` and `redis:7-alpine` services (a
database created empty for the job and discarded with the runner, never one that outlives it):

1. `npm ci`, then the owner-only setup: `npm run db:deploy`, `npm run db:seed`.
2. `npm run test:e2e:runtime-role` (`backend/test/support/run-e2e-as-runtime-role.ts`), which:
   - provisions a LOGIN role from `prisma/roles/provision-runtime-role.sql` under a per-run name
     (`medora_e2e_app_runtime_<suffix>`; roles are cluster-wide), logging the step that failed if
     provisioning fails, and asserts `rolsuper` and `rolbypassrls` are both false;
   - runs the whole `backend/test/` directory with `E2E_RUNTIME_DATABASE_URL` set, so every harness boots
     the application as that role with `DATABASE_TENANT_CONTEXT=true`, while migrations, fixtures,
     cleanup and assertions keep the owner connection;
   - sets `E2E_REQUIRE_RUNTIME_ROLE=true`, then prints a summary (applications that proved the role,
     exempt boots with their reasons, the owner-connection spec list) and drops the role in `finally`.

**No silent fallback.** With `E2E_REQUIRE_RUNTIME_ROLE=true`, every application booted through
`createAuthHarness` or `withRuntimeRole` (`backend/test/support/runtime-role.ts`) queries
`current_user, rolsuper, rolbypassrls` through **its own** Prisma connection after boot and fails the
suite unless it is the runtime role, NOSUPERUSER and NOBYPASSRLS. A harness that cannot use the role
(it builds a database of its own) must pass `ownerConnectionReason`; a spec that boots Nest or Prisma by
hand must wrap each boot in `withRuntimeRole(...)` followed by `proveRuntimeRole`, or its file must be listed
in `OWNER_CONNECTION_SPECS` with a reason; a hand-built Prisma client must be listed in
`DATABASE_CLIENT_FILES`. `runtime-role-coverage.e2e-spec.ts` checks this per boot over all of `test/`
(support files and subdirectories included) and fails, in the ordinary suite too, otherwise.
The authorization specs (`authz-matrix`, `authz-repositories`, `hospital-context`,
`hospital-patient-scope`) run their code under test as the runtime role, with fixtures written through
a separate owner client (`connectOwnerPrisma`) and internal service calls wrapped in `runAsSystem` where
production does the same. No tracked follow-up exemptions remain; the listed ones are permanent (owner-side
schema/constraint tests, owner operations on isolated databases, no-database specs).

Known gaps, recorded rather than hidden (#136 review):

- `hospital-patient-scope` calls the Phase 22 shadow (`compare`/`evaluate`) and its repository in
  `system` scope. Production runs the shadow in the **request's** scope (`PatientScopeService` wraps only
  `reachesPatient` in `runAsSystem`), so this spec does not prove the shadow under request-scope RLS. The
  shadow is observation-only. Follow-up: run it under `runWithTenantContext({ scope: 'hospital', … })`
  and reconcile any divergence it shows.
- The coverage spec checks app boots and hand-built Prisma clients by source pattern. It does not see
  production classes hand-wired onto the harness's owner client (for example
  `new PrismaPlatformPolicySource(harness.prisma)` in `platform-settings.e2e-spec.ts`), nor aliased
  `Test` imports. Those still run as the owner.
The runner also sweeps stale `medora_e2e_app_runtime_<8 hex>` roles left by killed runs (never one with a
live session) and logs, rather than swallows, a failed `DROP ROLE`.

Two-hospital RLS-negative coverage (allowed and denied) is `rls-runtime-role.e2e-spec.ts` ("hospital
scope (two hospitals)", "controlled cross-hospital access", the audit-ledger scoping) and, through HTTP,
`rls-app-runtime.e2e-spec.ts` ("cannot reach another hospital's patient").

Locally: `npm --prefix backend run test:e2e:runtime-role [-- <spec files>]` against a migrated and seeded
database whose owner can create roles.

## 6. Signed tenant context (D-01)

**Problem (audit F-01).** The RLS helpers in `app_rls` read `app.scope`, `app.hospital_id`, `app.user_id`,
`app.patient_id` and `app.registering_patient`, and any SQL running as the runtime role could write them
with `set_config` — claim `system`, any hospital, patient or user. RLS then protected only against
application logic bugs, not against SQL running on the runtime connection (injection, a future unsafe raw
query, a leaked runtime URL).

**Design.**

| Part | Where |
|---|---|
| The application signs every context it sets: `app.ctx_sig = v1.<key id>.<exp>.<HMAC-SHA256>` over `v1, key id, exp, scope, hospital_id, user_id, patient_id, registering_patient` (unit-separated). `exp` = now + 300 s. | `src/shared/database/tenant-context.ts`, `tenant-context.adapter.ts` |
| The registration marker is re-signed by the adapter with the marker included (F-08); any other application statement that sets an `app.*` setting is refused before it reaches the database. | `tenant-context.adapter.ts` |
| Key: `DATABASE_CONTEXT_KEY` (base64, ≥ 32 bytes) in the application; the same key in the owner-only `app_rls_private.context_key` (no USAGE for the runtime role). | `src/config/env.schema.ts`; migration `20261205190000_signed_tenant_context` |
| `app_rls.context_ok()` — SECURITY DEFINER, `search_path = pg_catalog, pg_temp` — true when no context setting is present, or no key is installed (rollout), or the signature verifies with a non-retired key and `now ≤ exp ≤ now + 900 s`. The form is checked first: four parts, version `v1`, key id exactly 16 lower-case hexadecimal characters, expiry 1 to 12 digits, MAC exactly 64 lower-case hexadecimal characters. Since `20261231090100` each length is a test of its own beside the pattern for the characters, which is faster and allows the same; the two belong together (`test/rls-context-ok-lengths.e2e-spec.ts`). | migrations `20261205190000`, `20261231090100_context_ok_length_checks` |
| One RESTRICTIVE policy `signed_tenant_context` on **every** RLS table: `USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)` and the same `WITH CHECK`. An InitPlan: verified once per statement. Written `IS NOT NULL` so the planner keeps its row estimates (a bare boolean security qual is estimated at 50%). | migration `20261205190000`; `app_rls_private.ensure_signed_context_policies()` for later tables |

**Rollout.** With no key installed the database does not enforce signing (behaviour as before). The
application, with `DATABASE_TENANT_CONTEXT=true`, checks at boot (`prisma.service.ts`) that signing is
installed and enforced and that the database accepts a context it signed (key match, clock skew); in
production it refuses to start otherwise, elsewhere it warns. `DATABASE_CONTEXT_KEY` is required in
production. Order: deploy the migration → install the key (below) → set `DATABASE_CONTEXT_KEY` and roll
the application.

**Install / rotate the key** (owner role, psql; the key from the secret store):

```bash
psql "<owner connection>" -v ON_ERROR_STOP=1 -v context_key="$DATABASE_CONTEXT_KEY" \
     -f backend/prisma/roles/provision-context-key.sql
```

Rotation without downtime: install the new key (both verify) → roll the application to the new key →
re-run with `-v retire_key_id=<old id>`. A retired key never verifies again and cannot be reinstated.

**Measured cost** (PostgreSQL 18.4, `EXPLAIN ANALYZE SELECT count(*)` over 100 000 rows as a restricted
role, signed hospital context, median of 7): 20.2 ms without the policy, 22.7 ms with it; the
verification itself is one InitPlan of ≈ 0.1–0.3 ms per statement (≈ 118 µs per call warm). Row estimates
unchanged.

**Cost since `20261231090100`** (measured 2026-12-31 as the restricted role under a valid hospital context, on a
shared, busy 4-core virtual machine with the Alpine images: CPU time of the PostgreSQL process, median of 24
alternating rounds, before → after):

| | PostgreSQL 19.0 | PostgreSQL 16.16 |
|---|---|---|
| One call of `context_ok()` | 34.0 → 12.6 µs | 33.6 → 12.4 µs |
| Badge-count statement | 351 → 259 µs (−24%) | 478 → 382 µs (−17%) |
| Lab-orders page, 20 of 500 rows | 734 → 598 µs (−20%) | 1383 → 1202 µs (−9%) |

The percentages are the median of the differences round by round. The previous text measured against itself
differed by up to 5%. The time a client waits improved less clearly, because the check is only one part of it.
An earlier, separate measurement found about 39% less per call. So: the check is cheaper, but do not expect
these percentages on other hardware or for a whole request. The number of calls per statement is the same as
before, so this does not solve #175 (badge counts over their time limit under load), and it does not concern
#554 (a performance dataset with several hospitals). Both stay open.

**System scope.** `system` is still a signed context available to the application process (jobs and the
request-path lookups that decide who the caller is; the reviewed list is in
`backend/src/shared/database/tenant-scope-callsites.spec.ts`). A second LOGIN gated by
`pg_has_role(session_user, …)` would only help once those request-path lookups become narrow SECURITY
DEFINER functions, so the API pool no longer needs `system`; until then both pools live in one process
and an attacker with code execution holds both. Owner decision (see the WS-A report).

**Every read is verified (migration `20261205192000`, review CRITICAL-1).** The statement-level policy alone
was not enough: `set_config()` is an ordinary function, so a statement can rewrite its own `app.*` settings on
row 2 of a sub-select, after the InitPlan check passed on row 1, and per-row helpers, triggers and the raw
registration-marker read then trusted the forged values. Now the getters (`app_rls.scope()`,
`current_hospital_id()`, `current_user_id()`, `current_patient_id()`, `registering_patient()`) return NULL unless
the signature verifies at the moment of the read; policies call row helpers through `<helper>_ctx` twins that
take the context as arguments from `(SELECT app_rls.…())` InitPlans, so verification runs once per InitPlan, never
per row. Regression: `backend/test/db-privilege-midstatement.e2e-spec.ts`.

**What it does not stop.** Code execution in the application process (it holds the key). SQL injection
inside a request reuses only that request's own signed context, for at most 300 s.

## 7. Privileged operations and the remaining surface

* `app_rls_private.privileged_operations` — append-only trail (UPDATE / DELETE / TRUNCATE refused by
  trigger) of key install / retire, role provisioning (both templates), signed-context policy installs,
  audit partition drops (`drop_audit_events_partition`), and database hardening.
* Clinical roots and their history (`medical_records`, `lab_orders`, `lab_results`, `prescriptions`,
  `appointments`, `hospital_medical_records`, `patients`, `record_versions`, `appointment_events`,
  `lab_timeline_events`, `prescription_history_entries`, `prescription_timeline_events`,
  `record_timeline_events`) carry a RESTRICTIVE `FOR DELETE USING (false)` policy
  (`<table>_no_hard_delete`, migration `20261205110100`, WS4-H2): no scope, `system` included, hard-deletes
  them as the runtime role; the owner (migrations, operator tooling) and FK referential actions are exempt;
  soft delete is unchanged. `record_diagnoses` and `record_treatment_plan_items` carry it since
  `20261213100000`, and since `20261231110400` also the clinical rows that hang on a patient, a record, an
  order or a prescription: `patient_notes`, `patient_allergies`, `patient_medications`,
  `patient_medical_history`, `patient_vital_signs`, `patient_clinical_alerts`, `patient_documents`,
  `patient_studies`, `hospital_medical_record_conditions`, `record_notes`, `record_allergies`,
  `record_medications`, `record_attachments`, `lab_attachments` and `prescription_notes`.
* An entry of the clinical history is not changed either: `record_versions`, `appointment_events`,
  `record_timeline_events`, `lab_timeline_events`, `prescription_timeline_events` and
  `prescription_history_entries` carry a RESTRICTIVE `FOR UPDATE USING (false)` policy
  (`<table>_no_update`, migration `20261231110400`), with the same exemptions.
* `create_audit_events_partition` creates only last month … 24 months ahead unless the caller is the
  ledger owner or the audit maintenance role (F-11, migration `20261205110000`). CREATE on `public` is
  revoked from PUBLIC.
* PUBLIC executes no `app_rls` function; the roles with USAGE on `app_rls` do.
* Hardening (large-object functions, TEMP): `backend/prisma/roles/harden-database.sql`, once per
  database and again after a restore. See "What `harden-database.sql` needs" below.
* Maintenance — audit retention, partitions outside the window, the ownership backfill, key
  installation — runs under the owner or the audit maintenance role, never the runtime role.
  Two commands are different because they need the application's `DATA_ENCRYPTION_KEY`:
  `crypto:reencrypt` and `insurance:encrypt` start the application, which refuses the owner in
  production and staging. They run as the runtime role under the signed `system` context, and stop
  if Row-Level Security would hide a row from them.

### What `harden-database.sql` needs (#488)

Measured on PostgreSQL 19.0 and 16 with a database owner that has `CREATEROLE CREATEDB NOSUPERUSER`.
**No provider has been selected, and none was tested.**

| Statement | Needs | As a non-superuser database owner |
|---|---|---|
| `REVOKE TEMPORARY ON DATABASE … FROM PUBLIC` | database owner | works |
| `REVOKE CREATE ON SCHEMA public FROM PUBLIC` | schema owner: the database owner on PostgreSQL 15+ | works (migration `20261205110000` already does it) |
| `REVOKE EXECUTE` on `lo_create`, `lo_creat`, `lo_from_bytea`, `lo_put`, `lo_open` | the functions' owner, the bootstrap superuser: a **superuser** | **does nothing**: PostgreSQL answers with a WARNING, not an error |
| `REVOKE EXECUTE` on `lo_import` (both) | as above | not needed: PUBLIC never holds it by default |
| `database.harden` record | `INSERT` on the trail: the migration owner | works |

Everything else needs no superuser: the migrations (the four extensions are *trusted*) and the runtime
role, audit-maintenance and context-key scripts all ran as that same role.

The script reads the privileges back. If PUBLIC still holds any, it exits 3, names them and records
`database.harden.incomplete`; `database.harden` means that nothing was left open. `preflight.sql` repeats
the check as a warning. `backend/test/harden-database.e2e-spec.ts` covers both roles.

**If the server gives no superuser.** Any SQL running as the runtime role can then create large objects.
They sit outside Row-Level Security, and every request uses the same role, so content staged there is not
separated by hospital. It gives no access to tenant tables. The application uses none, so
`SELECT count(*) FROM pg_largeobject_metadata` must be 0 and can be monitored.

Before a provider is chosen, run the script on a disposable database there, as the role the provider
supports, and record the output in #488. If it exits 3, the owner decides: another provider, the provider
applying the `REVOKE`s, or accepting the gap in writing with that monitor. **[OWNER]**
