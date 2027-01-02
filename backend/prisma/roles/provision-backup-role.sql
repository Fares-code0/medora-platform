-- ════════════════════════════════════════════════════════════════════════
-- Backup role — provisioning TEMPLATE (not a migration).
-- ════════════════════════════════════════════════════════════════════════
--
-- The identity `pg_dump` logs in as (#111, #112), so that a scheduled backup
-- needs neither the owner's password nor a superuser. It reads everything and
-- can change nothing.
--
-- Run as a SUPERUSER, AFTER `npm run db:deploy`: only a superuser, or a role
-- that itself has BYPASSRLS and CREATEROLE, may create a role with BYPASSRLS.
-- Replace the token first, e.g.:
--
--   sed -e 's/__BACKUP_ROLE__/medora_backup/g' provision-backup-role.sql \
--     | psql "<administrator connection to the database>" -X -v ON_ERROR_STOP=1
--
-- then `ALTER ROLE medora_backup LOGIN PASSWORD ...` through the approved
-- secret channel. Give the password to the backup job only, never to the
-- application. Idempotent: safe to re-run on the role it made.
--
-- One transaction. It makes a new role, or renews the one it made. It stops with
-- an error and changes nothing when the name belongs to any other role: one that
-- does not have both backup rights yet (BYPASSRLS and pg_read_all_data), has
-- REPLICATION, is a superuser, owns anything, may write anything or is a member of another role.
-- Choose another name then; do not change that role only to pass, because
-- somebody uses it.
--
-- Why BYPASSRLS: pg_dump turns `row_security` off, and PostgreSQL then refuses
-- to read a table with policies for any other role than its owner. It is the
-- only role besides a superuser that may have it, so whoever holds this
-- password reads every hospital's data and the context signing key, exactly as
-- whoever holds an unencrypted dump does. Protect both in the same way.

BEGIN;

DO $create_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__BACKUP_ROLE__') THEN
    CREATE ROLE __BACKUP_ROLE__ NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT;
    -- SELECT on every table and sequence, and USAGE on every schema, present and
    -- future. Nothing to maintain when a migration adds a table.
    GRANT pg_read_all_data TO __BACKUP_ROLE__;
  END IF;
END
$create_role$;

-- Before an existing role is changed: is it the backup role?
DO $check$
DECLARE
  v_role    oid := (SELECT oid FROM pg_roles WHERE rolname = '__BACKUP_ROLE__');
  v_here    oid := (SELECT oid FROM pg_database WHERE datname = current_database());
  -- MAINTAIN exists from PostgreSQL 17 on.
  v_table   text := 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
                    || CASE WHEN current_setting('server_version_num')::int >= 170000 THEN ', MAINTAIN' ELSE '' END;
  v_n       bigint;
  v_list    text[];
  v_problem text[] := ARRAY[]::text[];
BEGIN
  IF (SELECT rolsuper FROM pg_roles WHERE oid = v_role) THEN
    RAISE EXCEPTION 'the role __BACKUP_ROLE__ is a superuser, so it cannot be the backup role. Nothing was changed';
  END IF;

  -- An ordinary login must not get to read every hospital because of its name.
  IF NOT (SELECT rolbypassrls FROM pg_roles WHERE oid = v_role)
     OR NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = v_role AND m.roleid = 'pg_read_all_data'::regrole) THEN
    v_problem := v_problem || 'it exists already and was not made by this script'::text;
  END IF;
  -- Another tool's login: a replica or a base backup may depend on it.
  IF (SELECT rolreplication FROM pg_roles WHERE oid = v_role) THEN
    v_problem := v_problem || 'it has REPLICATION, so something else uses it'::text;
  END IF;

  -- In every database of the server.
  SELECT count(*) INTO v_n FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = v_role AND deptype = 'o';
  IF v_n > 0 THEN
    v_problem := v_problem || format('it owns %s object(s)', v_n);
  END IF;

  -- Directly, through a role or through PUBLIC. CONNECT and SELECT are fine.
  SELECT array_agg(what ORDER BY what) INTO v_list FROM (
    SELECT 'table ' || c.oid::regclass::text AS what
      FROM pg_class c
     WHERE CASE WHEN c.relkind IN ('r', 'p', 'v', 'm', 'f')
                THEN has_table_privilege(v_role, c.oid, v_table) OR has_any_column_privilege(v_role, c.oid, 'INSERT, UPDATE, REFERENCES') END
       -- PostgreSQL lets everybody "update" this view: it is SET for one session.
       AND c.oid <> 'pg_catalog.pg_settings'::regclass
    UNION ALL
    SELECT 'sequence ' || c.oid::regclass::text FROM pg_class c
     WHERE CASE WHEN c.relkind = 'S' THEN has_sequence_privilege(v_role, c.oid, 'USAGE, UPDATE') END
    UNION ALL
    SELECT 'function ' || p.oid::regprocedure::text FROM pg_proc p, aclexplode(p.proacl) g
     WHERE p.prosecdef AND g.grantee = v_role
    UNION ALL
    SELECT 'schema ' || quote_ident(n.nspname) FROM pg_namespace n WHERE has_schema_privilege(v_role, n.oid, 'CREATE')
    UNION ALL
    SELECT 'database ' || quote_ident(d.datname) FROM pg_database d WHERE has_database_privilege(v_role, d.oid, 'CREATE')
    UNION ALL
    SELECT 'default privileges of ' || quote_ident(pg_get_userbyid(d.defaclrole)) FROM pg_default_acl d, aclexplode(d.defaclacl) g
     WHERE g.grantee = v_role AND g.privilege_type <> 'SELECT'
  ) w;
  IF v_list IS NOT NULL THEN
    v_problem := v_problem || (format('it may write: %s', array_to_string(v_list[1:5], ', '))
      || CASE WHEN cardinality(v_list) > 5 THEN format(' and %s more', cardinality(v_list) - 5) ELSE '' END);
  END IF;

  -- Which rights those are can only be read from inside that database.
  SELECT array_agg(DISTINCT d.datname::text) INTO v_list
    FROM pg_shdepend s JOIN pg_database d ON d.oid = s.dbid
   WHERE s.refclassid = 'pg_authid'::regclass AND s.refobjid = v_role AND s.deptype = 'a' AND s.dbid <> v_here;
  IF v_list IS NOT NULL THEN
    v_problem := v_problem || format('it holds grants in another database: %s', array_to_string(v_list, ', '));
  END IF;

  SELECT array_agg(g.rolname::text ORDER BY g.rolname) INTO v_list
    FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
   WHERE m.member = v_role AND g.rolname <> 'pg_read_all_data';
  IF v_list IS NOT NULL THEN
    v_problem := v_problem || format('it is a member of: %s', array_to_string(v_list, ', '));
  END IF;

  IF cardinality(v_problem) > 0 THEN
    RAISE EXCEPTION 'the role __BACKUP_ROLE__ cannot be the backup role: %. Nothing was changed', array_to_string(v_problem, '; ');
  END IF;
END
$check$;

-- Asserted on every run, so that attributes that were widened by hand are narrowed again.
ALTER ROLE __BACKUP_ROLE__ NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT;

-- Not granted, on purpose: any write, EXECUTE on the application's functions,
-- pg_read_server_files, pg_monitor, or membership of another Medora role.
-- Read-only is also the session default. The role can turn that off, so it only
-- guards against a mistake; the missing privileges are the barrier.
ALTER ROLE __BACKUP_ROLE__ SET default_transaction_read_only TO on;
ALTER ROLE __BACKUP_ROLE__ SET timezone TO 'UTC';

-- D-01: provisioning is a privileged operation and leaves a trail.
DO $trail$
BEGIN
  IF to_regprocedure('app_rls_private.record_privileged_operation(text, jsonb)') IS NOT NULL THEN
    PERFORM app_rls_private.record_privileged_operation('role.provision.backup', jsonb_build_object('role', '__BACKUP_ROLE__'));
  END IF;
END
$trail$;

COMMIT;
