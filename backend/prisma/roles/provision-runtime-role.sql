-- ════════════════════════════════════════════════════════════════════════
-- Runtime database role — provisioning TEMPLATE (not a migration).
-- ════════════════════════════════════════════════════════════════════════
--
-- Run once per environment by an operator, as the migration/owner role,
-- AFTER `npm run db:deploy`. Replace the two tokens first, e.g.:
--
--   sed -e 's/__RUNTIME_ROLE__/medora_app/g' -e 's/__OWNER_ROLE__/medora/g' \
--     provision-runtime-role.sql | psql "<owner connection>" -v ON_ERROR_STOP=1
--
-- Then give the role a password through the approved secret channel
-- (`ALTER ROLE medora_app LOGIN PASSWORD ...`, never committed) and point the
-- application's DATABASE_URL at it. Migrations and seeds keep using the
-- owner role. Design and verification: docs/multi-hospital/DATABASE_ROLES.md,
-- backend/test/database-roles.e2e-spec.ts.
--
-- The runtime role is NOT a superuser, does NOT own any table, has NO
-- BYPASSRLS, and gets data access only — no DDL. Idempotent: safe to re-run.

DO $create_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__RUNTIME_ROLE__') THEN
    CREATE ROLE __RUNTIME_ROLE__ NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
  END IF;
END
$create_role$;

GRANT USAGE ON SCHEMA public TO __RUNTIME_ROLE__;

-- Data access on every table.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO __RUNTIME_ROLE__;

-- The audit ledger is append-only (ADR-007 R2, ADR-024): read and insert only.
REVOKE UPDATE, DELETE ON public.audit_events FROM __RUNTIME_ROLE__;
-- The migration ledger and the conventions reference are the owner's to write
-- (#274). The application only READS `_prisma_migrations` (the staging boot
-- check in src/shared/database/boot-checks.ts); nothing reads
-- `_conventions_reference`. The blanket grant above covered both, so strip it
-- back here, after it, on every run. Existing tables, so no default privilege
-- can re-grant them later.
DO $ledger$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._prisma_migrations FROM __RUNTIME_ROLE__;
    GRANT SELECT ON TABLE public._prisma_migrations TO __RUNTIME_ROLE__;
  END IF;
  IF to_regclass('public._conventions_reference') IS NOT NULL THEN
    REVOKE ALL ON TABLE public._conventions_reference FROM __RUNTIME_ROLE__;
  END IF;
END
$ledger$;
-- "All tables" includes views. The patient's view of their lab orders (#236,
-- migrations 20261231030200 and 20261231090000) is read only.
DO $views$
BEGIN
  IF to_regclass('public.patient_lab_order_status') IS NOT NULL THEN
    REVOKE ALL ON public.patient_lab_order_status FROM __RUNTIME_ROLE__;
    GRANT SELECT ON public.patient_lab_order_status TO __RUNTIME_ROLE__;
  END IF;
END
$views$;
-- The grant above reaches every audit_events partition too, and a partition
-- is checked on its own when a query names it directly. Strip every
-- partition back to owner-only, with Row-Level Security and no policy
-- (migration 20261124130000 + 20261125090000, finding F-05). Access goes
-- through the parent, whose policies apply. Re-run this whenever the grant
-- above is re-run.
SELECT public.audit_events_secure_all_partitions();

-- Reference-number sequences used by defaults and triggers.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO __RUNTIME_ROLE__;

-- Functions in public: NO blanket grant (security remediation H1). Ordinary
-- functions are executable through PUBLIC by default; the owner-only
-- maintenance functions are revoked from PUBLIC by their migrations, and a
-- blanket grant here used to hand them straight back — including the audit
-- retention drop. The runtime role gets exactly one of them: keeping future
-- audit months ready (it creates an empty, secured partition).
GRANT EXECUTE ON FUNCTION public.create_audit_events_partition(date) TO __RUNTIME_ROLE__;
-- D-07 (ADR-058): the non-destructive retention framework. The evaluator only
-- counts and records; the hold functions refuse everyone but a signed system
-- scope acting as an active platform administrator; the probe returns a boolean.
-- Granted only when 20261206150000 has run: the template is also applied to
-- databases that predate it (and that migration grants to roles provisioned
-- before it).
DO $retention$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.retention_dry_run(text, text, timestamptz)',
    'public.retention_policy_state(text, integer, uuid, timestamptz, boolean)',
    'public.retention_assert_action_permitted(text, uuid, uuid, uuid)',
    'public.place_legal_hold(text, text, uuid, uuid, text)',
    'public.release_legal_hold(uuid, text)',
    'public.audit_retention_hold_active()',
    'public.retention_dry_run_rows(text, timestamptz)',
    'public.place_platform_legal_hold(text, text, uuid, text)',
    'public.retention_is_platform_admin(uuid)',
    'public.audit_partition_drop_days()'
  ] LOOP
    IF to_regprocedure(fn) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO __RUNTIME_ROLE__', fn);
    END IF;
  END LOOP;
END
$retention$;
-- Idempotent correction of a role provisioned with the old blanket grant.
-- Audit retention is the maintenance role's (provision-audit-maintenance-
-- role.sql); the drop function also refuses this role by itself.
REVOKE ALL ON FUNCTION public.drop_audit_events_partition(text) FROM __RUNTIME_ROLE__;
REVOKE ALL ON FUNCTION public.audit_events_secure_partition(regclass) FROM __RUNTIME_ROLE__;
REVOKE ALL ON FUNCTION public.audit_events_secure_all_partitions() FROM __RUNTIME_ROLE__;
REVOKE ALL ON FUNCTION public.platform_admin_count() FROM __RUNTIME_ROLE__;
REVOKE ALL ON FUNCTION public.assert_platform_admin_survives() FROM __RUNTIME_ROLE__;
-- RLS context helpers (migration 20261124130000_rls_enforcement). The
-- policies call them as the runtime role.
GRANT USAGE ON SCHEMA app_rls TO __RUNTIME_ROLE__;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls TO __RUNTIME_ROLE__;

-- Tables, sequences and functions created by later migrations (as the owner)
-- are granted automatically. Note: the append-only rule above must be
-- repeated for any new append-only table (unless its migration refuses the
-- change with a restrictive policy, as 20261231110400 does), and a new view,
-- which these defaults cover too, must be cut back to SELECT by its migration
-- and above.
ALTER DEFAULT PRIVILEGES FOR ROLE __OWNER_ROLE__ IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO __RUNTIME_ROLE__;
ALTER DEFAULT PRIVILEGES FOR ROLE __OWNER_ROLE__ IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO __RUNTIME_ROLE__;
-- Functions are NOT default-granted (H1): a future function a migration
-- revokes from PUBLIC must stay revoked. Removes the default an earlier
-- version of this template installed.
ALTER DEFAULT PRIVILEGES FOR ROLE __OWNER_ROLE__ IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM __RUNTIME_ROLE__;

-- Not granted, on purpose: CREATE on the schema, TRUNCATE, REFERENCES,
-- TRIGGER, ownership, role management, and audit retention. The runtime
-- role creates future audit months through the owner-defined SECURITY
-- DEFINER create_audit_events_partition (migration 20261125090000, F-05);
-- dropping a month is the audit maintenance role's alone (migration
-- 20261125100000, H1).

-- D-01: the private schema (signing key, privileged-operation trail) is the
-- owner's alone. Nothing there is granted; this makes a stray grant visible
-- as a diff and undoes it on re-provisioning.
DO $private$
BEGIN
  IF to_regnamespace('app_rls_private') IS NOT NULL THEN
    REVOKE ALL ON SCHEMA app_rls_private FROM __RUNTIME_ROLE__;
    REVOKE ALL ON ALL TABLES IN SCHEMA app_rls_private FROM __RUNTIME_ROLE__;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app_rls_private FROM __RUNTIME_ROLE__;
  END IF;
END
$private$;

-- Not granted, on purpose, either: membership of any role (the runtime role
-- is NOINHERIT and is never granted the owner, the audit maintenance group
-- or any other role — SET ROLE has nowhere to go), and anything in
-- app_rls_private. Maintenance — audit retention, partitions beyond the
-- application's window, re-encryption, backfills, key installation — runs
-- under the owner or the audit maintenance role (provision-audit-
-- maintenance-role.sql), never under this one (DATABASE_ROLES.md §4, §6).

-- Every session of this role in UTC (defence in depth; the application also
-- sets TimeZone=UTC per connection). A timestamptz sent without an offset is
-- read in the session TimeZone, so a non-UTC server would shift every
-- stored instant and every comparison with now().
ALTER ROLE __RUNTIME_ROLE__ SET timezone TO 'UTC';

-- D-01: provisioning is a privileged operation and leaves a trail.
DO $trail$
BEGIN
  IF to_regprocedure('app_rls_private.record_privileged_operation(text, jsonb)') IS NOT NULL THEN
    PERFORM app_rls_private.record_privileged_operation(
      'role.provision.runtime', jsonb_build_object('role', '__RUNTIME_ROLE__', 'owner', '__OWNER_ROLE__'));
  END IF;
END
$trail$;
