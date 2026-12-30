-- ════════════════════════════════════════════════════════════════════════
-- Database hardening (operator runbook step, not a migration).
-- Security audit 2026-11-28 F-11; D-01; docs/multi-hospital/DATABASE_ROLES.md §7.
-- ════════════════════════════════════════════════════════════════════════
--
-- These privileges belong to PUBLIC by PostgreSQL default. Who may take each
-- one away (#488; the full table is in DATABASE_ROLES.md §7):
--
--   large-object functions   their owner, the bootstrap superuser: in practice
--                            a SUPERUSER. Owning the database is NOT enough.
--   TEMPORARY on database    the database owner (or a superuser)
--   CREATE on schema public  the schema owner: the database owner on a
--                            database created by PostgreSQL 15+ (or a superuser)
--
-- Run once per database, AFTER db:deploy and again after every restore, as a
-- superuser where the server offers one, with verified TLS
-- (backend/docs/PRODUCTION_SETUP.md §5); replace the token first:
--
--   set -o pipefail
--   sed -e 's/__DATABASE__/medora/g' harden-database.sql | psql -X "<superuser connection>"
--
-- It is done only when it prints "database hardening complete": without
-- pipefail, a sed that cannot find this file gives psql nothing to run, and exit 0.
--
-- Without a superuser (many managed services give none) run it as the owner:
-- it applies what the role may apply, then FAILS (psql exit status 3) and names
-- what is still open. PostgreSQL only WARNS when a REVOKE by a non-owner does
-- nothing, so the outcome is judged by reading the privileges back, never by
-- the statements having run. A failure is a gap to record and have accepted
-- (DATABASE_ROLES.md §7), not a step to skip.
--
-- Do not wrap it in one transaction (psql -1): the failure would undo the
-- steps that worked. For the same reason a ~/.psqlrc that turns autocommit off is
-- overridden below. Idempotent. Nothing in the application uses large objects
-- or temporary tables (Prisma does not; grep of src/ for lo_ / TEMP: none).

\set ON_ERROR_STOP 1
\set AUTOCOMMIT on

DO $target$
BEGIN
  IF current_database() <> '__DATABASE__' THEN
    RAISE EXCEPTION 'connected to database "%", but this script was prepared for "%": nothing was changed',
      current_database(), '__DATABASE__';
  END IF;
END
$target$;

-- Temporary tables: not needed by any role but the owner. Also stops the
-- runtime role creating pg_temp functions or tables of its own.
DO $temporary$
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'TEMPORARY on the database: %', SQLERRM;
END
$temporary$;

-- Also enforced by migration 20261205110000 (repeated: a restored dump from
-- PostgreSQL <= 14 brings PUBLIC=UC back).
DO $schema$
BEGIN
  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'CREATE on schema public: %', SQLERRM;
END
$schema$;

-- Large objects sit outside Row-Level Security: a runtime role that can
-- create one can stage data in it, out of every policy's reach.
-- PostgreSQL already withholds lo_import from PUBLIC; it is listed so that a
-- database where someone granted it is corrected.
DO $large_objects$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'pg_catalog.lo_create(oid)',
    'pg_catalog.lo_creat(integer)',
    'pg_catalog.lo_from_bytea(oid, bytea)',
    'pg_catalog.lo_put(oid, bigint, bytea)',
    'pg_catalog.lo_open(oid, integer)',
    'pg_catalog.lo_import(text)',
    'pg_catalog.lo_import(text, oid)'
  ] LOOP
    CONTINUE WHEN NOT has_function_privilege('public', fn, 'EXECUTE');
    BEGIN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', fn);
    EXCEPTION WHEN insufficient_privilege THEN
      RAISE NOTICE '%: %', fn, SQLERRM;
    END;
  END LOOP;
END
$large_objects$;

-- NOT done, on purpose: REVOKE EXECUTE ON FUNCTION pg_catalog.set_config FROM
-- PUBLIC. It would stop a statement changing its own context part-way through
-- (review 2026-11-29, CRITICAL-1) a second way, but the application itself
-- calls set_config for the tenant context and for transaction-local
-- lock_timeout / statement_timeout (appointment, booking, session, scope
-- repositories), so it needs a SECURITY DEFINER setter in their place first.
-- The hole itself is closed in the database by migration
-- 20261205192000_context_reads_statement_stable: every context read verifies
-- the signature at the moment it is made.

-- What PUBLIC still holds, read back from the catalog, and the trail. A
-- partial run is recorded as `database.harden.incomplete`, never as
-- `database.harden`. Committed before the verdict below, so it survives it.
DO $trail$
DECLARE
  gaps text[] := ARRAY[]::text[];
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'pg_catalog.lo_create(oid)',
    'pg_catalog.lo_creat(integer)',
    'pg_catalog.lo_from_bytea(oid, bytea)',
    'pg_catalog.lo_put(oid, bigint, bytea)',
    'pg_catalog.lo_open(oid, integer)',
    'pg_catalog.lo_import(text)',
    'pg_catalog.lo_import(text, oid)'
  ] LOOP
    IF has_function_privilege('public', fn, 'EXECUTE') THEN
      gaps := gaps || ('EXECUTE on ' || fn);
    END IF;
  END LOOP;
  IF has_database_privilege('public', current_database(), 'TEMPORARY') THEN
    gaps := gaps || 'TEMPORARY on the database'::text;
  END IF;
  IF has_schema_privilege('public', 'public', 'CREATE') THEN
    gaps := gaps || 'CREATE on schema public'::text;
  END IF;
  PERFORM set_config('medora_harden.gaps', array_to_string(gaps, '; '), false);

  BEGIN
    IF to_regprocedure('app_rls_private.record_privileged_operation(text, jsonb)') IS NOT NULL THEN
      PERFORM app_rls_private.record_privileged_operation(
        CASE WHEN cardinality(gaps) = 0 THEN 'database.harden' ELSE 'database.harden.incomplete' END,
        jsonb_build_object('database', current_database(), 'still_public', to_jsonb(gaps)));
    END IF;
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE WARNING 'not recorded in app_rls_private.privileged_operations: %', SQLERRM;
  END;
END
$trail$;

DO $verdict$
DECLARE
  gaps text := current_setting('medora_harden.gaps');
BEGIN
  IF gaps <> '' THEN
    RAISE EXCEPTION 'database hardening INCOMPLETE on "%" as role "%": PUBLIC still holds %',
      current_database(), current_user, gaps
      USING HINT = 'Run it as a role that may revoke these (docs/multi-hospital/DATABASE_ROLES.md §7), or record the gap and its accepted effect.';
  END IF;
  RAISE NOTICE 'database hardening complete on "%"', current_database();
END
$verdict$;
