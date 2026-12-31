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
-- application. Idempotent: safe to re-run.
--
-- Why BYPASSRLS: pg_dump turns `row_security` off, and PostgreSQL then refuses
-- to read a table with policies for any other role than its owner. It is the
-- only role besides a superuser that may have it, so whoever holds this
-- password reads every hospital's data and the context signing key, exactly as
-- whoever holds an unencrypted dump does. Protect both in the same way.

DO $create_role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '__BACKUP_ROLE__') THEN
    CREATE ROLE __BACKUP_ROLE__ NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT;
  END IF;
END
$create_role$;

-- Asserted on every run, so that a role that was widened by hand is narrowed again.
ALTER ROLE __BACKUP_ROLE__ NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS INHERIT;

-- SELECT on every table and sequence, and USAGE on every schema, present and
-- future. Nothing to maintain when a migration adds a table.
GRANT pg_read_all_data TO __BACKUP_ROLE__;

-- Not granted, on purpose: any write, EXECUTE on the application's functions,
-- pg_read_server_files, pg_monitor, or membership of another Medora role.
-- Read-only is also the session default, as a second barrier.
ALTER ROLE __BACKUP_ROLE__ SET default_transaction_read_only TO on;
ALTER ROLE __BACKUP_ROLE__ SET timezone TO 'UTC';

DO $check$
DECLARE
  v_extra text;
BEGIN
  SELECT string_agg(g.rolname, ', ' ORDER BY g.rolname) INTO v_extra
    FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles r ON r.oid = m.member
   WHERE r.rolname = '__BACKUP_ROLE__' AND g.rolname <> 'pg_read_all_data';
  IF v_extra IS NOT NULL THEN
    RAISE EXCEPTION 'the backup role __BACKUP_ROLE__ is also a member of: % (revoke it first)', v_extra;
  END IF;
  -- D-01: provisioning is a privileged operation and leaves a trail.
  IF to_regprocedure('app_rls_private.record_privileged_operation(text, jsonb)') IS NOT NULL THEN
    PERFORM app_rls_private.record_privileged_operation('role.provision.backup', jsonb_build_object('role', '__BACKUP_ROLE__'));
  END IF;
END
$check$;
