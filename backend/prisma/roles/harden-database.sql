-- ════════════════════════════════════════════════════════════════════════
-- Superuser-only hardening (operator runbook step, not a migration).
-- Security audit 2026-11-28 F-11; D-01; docs/multi-hospital/DATABASE_ROLES.md §7.
-- ════════════════════════════════════════════════════════════════════════
--
-- These privileges belong to PUBLIC by PostgreSQL default and can only be
-- taken away by a superuser (or the database owner, for TEMP), which the
-- migration role need not be. Run once per database, AFTER db:deploy, as a
-- superuser; replace the token first:
--
--   sed -e 's/__DATABASE__/medora/g' harden-database.sql | psql "<superuser connection>" -v ON_ERROR_STOP=1
--
-- Idempotent. Nothing in the application uses large objects or temporary
-- tables (Prisma does not; grep of src/ for lo_ / TEMP: none).

-- Large objects sit outside Row-Level Security: a runtime role that can
-- create one can stage data in it, out of every policy's reach.
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_create(oid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_creat(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_from_bytea(oid, bytea) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_put(oid, bigint, bytea) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_open(oid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_import(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION pg_catalog.lo_import(text, oid) FROM PUBLIC;

-- Temporary tables: not needed by any role but the owner. Also stops the
-- runtime role creating pg_temp functions or tables of its own.
REVOKE TEMPORARY ON DATABASE __DATABASE__ FROM PUBLIC;

-- NOT done, on purpose: REVOKE EXECUTE ON FUNCTION pg_catalog.set_config FROM
-- PUBLIC. It would stop a statement changing its own context part-way through
-- (review 2026-11-29, CRITICAL-1) a second way, but the application itself
-- calls set_config for the tenant context and for transaction-local
-- lock_timeout / statement_timeout (appointment, booking, session, scope
-- repositories), so it needs a SECURITY DEFINER setter in their place first.
-- The hole itself is closed in the database by migration
-- 20261205192000_context_reads_statement_stable: every context read verifies
-- the signature at the moment it is made.

-- Also enforced by migration 20261205110000 (repeated: a restored dump from
-- PostgreSQL <= 14 brings PUBLIC=UC back).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

DO $trail$
BEGIN
  IF to_regprocedure('app_rls_private.record_privileged_operation(text, jsonb)') IS NOT NULL THEN
    PERFORM app_rls_private.record_privileged_operation('database.harden', jsonb_build_object('database', current_database()));
  END IF;
END
$trail$;
