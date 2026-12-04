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
2. Set the runtime role's `LOGIN PASSWORD` through the secret channel; never commit it.
3. Point the application's `DATABASE_URL` at the runtime role; keep migrations and seeds on the owner
   role. Provision the audit maintenance role from `provision-audit-maintenance-role.sql`, give its
   login's URL to the scheduled `npm run audit:retention` as `AUDIT_MAINTENANCE_DATABASE_URL` (never to
   the application), and schedule it (daily is enough).
4. Re-run the template after any migration that adds an append-only table (the `REVOKE` must be repeated).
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
7. **A failed migration: `prisma migrate resolve` before any retry.** Prisma does **not** wrap a
   PostgreSQL migration in a transaction (verified in the R-02 design, §11.5). Migrations that change a
   policy carry their own `BEGIN;` … `COMMIT;`, so a failure inside them leaves the database unchanged.
   Prisma still records the migration as failed (`P3009`/`P3018`, `finished_at` NULL), and every later
   `db:deploy` refuses to run until it is resolved:
   1. Read the error, and find the failed row in `_prisma_migrations` (`finished_at IS NULL`).
   2. Confirm the database is unchanged. For R-02: `files_read` still exists and still references
      `file_of_current_patient`, and `app_rls.file_denied_to_patient` does not exist.
   3. Mark it rolled back: `npx prisma migrate resolve --rolled-back <migration_name>` (as the owner role,
      `DATABASE_URL` pointing at the owner).
   4. Fix the cause (for R-02, re-run the pre-apply checks of step 6), then `db:deploy` again.

   Use `--applied` **only** if the migration's changes are verifiably all present. Never use it to skip
   a migration that did not complete. A migration *without* its own transaction that fails mid-way can
   leave a partial state; repair it by hand to either the before or the after state first, then resolve.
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
