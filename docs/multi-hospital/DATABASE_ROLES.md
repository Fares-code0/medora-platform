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
| Key: `DATABASE_CONTEXT_KEY` (base64, ≥ 32 bytes) in the application; the same key in the owner-only `app_rls_private.context_key` (no USAGE for the runtime role). | `src/config/env.schema.ts`; migration `20261128190000_signed_tenant_context` |
| `app_rls.context_ok()` — SECURITY DEFINER, `search_path = pg_catalog, pg_temp` — true when no context setting is present, or no key is installed (rollout), or the signature verifies with a non-retired key and `now ≤ exp ≤ now + 900 s`. | migration `20261128190000` |
| One RESTRICTIVE policy `signed_tenant_context` on **every** RLS table: `USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)` and the same `WITH CHECK`. An InitPlan: verified once per statement. Written `IS NOT NULL` so the planner keeps its row estimates (a bare boolean security qual is estimated at 50%). | migration `20261128190000`; `app_rls_private.ensure_signed_context_policies()` for later tables |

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

**System scope.** `system` is still a signed context available to the application process (jobs and the
request-path lookups that decide who the caller is — 18 files). A second LOGIN gated by
`pg_has_role(session_user, …)` would only help once those request-path lookups become narrow SECURITY
DEFINER functions, so the API pool no longer needs `system`; until then both pools live in one process
and an attacker with code execution holds both. Owner decision (see the WS-A report).

**Every read is verified (migration `20261128192000`, review CRITICAL-1).** The statement-level policy alone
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
  (`<table>_no_hard_delete`, migration `20261128110100`, WS4-H2): no scope, `system` included, hard-deletes
  them as the runtime role; the owner (migrations, operator tooling) and FK referential actions are exempt;
  soft delete is unchanged.
* `create_audit_events_partition` creates only last month … 24 months ahead unless the caller is the
  ledger owner or the audit maintenance role (F-11, migration `20261128110000`). CREATE on `public` is
  revoked from PUBLIC.
* PUBLIC executes no `app_rls` function; the roles with USAGE on `app_rls` do.
* Superuser-only hardening (large-object functions, TEMP): `backend/prisma/roles/harden-database.sql`,
  once per database, as a superuser.
* Maintenance — audit retention, partitions outside the window, re-encryption, backfills, key
  installation — runs under the owner or the audit maintenance role, never the runtime role.
