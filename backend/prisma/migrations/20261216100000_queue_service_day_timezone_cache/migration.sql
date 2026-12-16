-- G-1 (database readiness audit, 2026-12-16): queue-entry inserts paid one full
-- scan of pg_catalog.pg_timezone_names per row.
--
-- set_queue_entry_service_day() (20261212110000) re-validates the owning
-- hospital's zone on every INSERT / UPDATE OF enqueued_at, hospital_id,
-- service_day with
--   EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = tz)
-- pg_timezone_names has no index: it enumerates every zone file of the server's
-- tz database on each call (~330 ms measured on PostgreSQL 19; a 20-row insert
-- took 7.6 s, and the 20261212110000 backfill 241 s for 600 rows).
--
-- The rule itself is right and stays EXACTLY as it is: only a name that appears
-- in pg_timezone_names is trusted, because AT TIME ZONE also accepts POSIX
-- offsets with the sign flipped ('+03:00' is UTC-3) and would store a wrong day.
-- What changes is how often the expensive check runs:
--
--   * app_rls.is_iana_timezone(text) answers with that same predicate, and
--     remembers a name it has PROVED valid in app_rls_private.iana_timezone_cache.
--     The next call for that name is one primary-key lookup.
--   * Only names that passed the pg_timezone_names check are ever stored, and
--     only by this SECURITY DEFINER function (owner-only table, PUBLIC and the
--     runtime role hold no privilege on it), so the cache cannot be seeded with
--     a name the check would refuse. Invalid names are never cached: they are
--     re-checked (and refused) on every call, as before.
--   * A zone removed from the server's tz database by a later PostgreSQL /
--     tzdata upgrade still fails closed: AT TIME ZONE raises 22023 for an
--     unknown name, so a stale cache entry can never produce a wrong day.
--   * The error for a refused zone is unchanged: 22023, constraint
--     queue_entries_service_day_check, same message.
--
-- Purely a function replacement plus one owner-only table: no row is read or
-- rewritten, no lock beyond the catalog changes. Rollback:
-- prisma/rollbacks/20261216100000_queue_service_day_timezone_cache.down.sql.

BEGIN;

CREATE TABLE app_rls_private.iana_timezone_cache (
  name        text PRIMARY KEY,
  verified_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
REVOKE ALL ON TABLE app_rls_private.iana_timezone_cache FROM PUBLIC;

CREATE FUNCTION app_rls.is_iana_timezone(p_name text)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
BEGIN
  IF p_name IS NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM app_rls_private.iana_timezone_cache c WHERE c.name = p_name) THEN
    RETURN true;
  END IF;
  -- The original rule, unchanged: membership of pg_timezone_names, exact name.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = p_name) THEN
    RETURN false;
  END IF;
  INSERT INTO app_rls_private.iana_timezone_cache (name) VALUES (p_name)
  ON CONFLICT (name) DO NOTHING;
  RETURN true;
END
$fn$;

REVOKE ALL ON FUNCTION app_rls.is_iana_timezone(text) FROM PUBLIC;

-- Same grant rule as app_rls.hospital_timezone(uuid) in 20261212110000: every
-- role that may write queue_entries may call it (the trigger runs as the
-- writer). provision-runtime-role.sql grants every app_rls function to the
-- runtime role as well.
DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT DISTINCT a.grantee::regrole
      FROM pg_class c,
           LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.queue_entries'::regclass
       AND a.privilege_type IN ('INSERT', 'UPDATE')
       AND a.grantee <> 0
       AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.is_iana_timezone(text) TO %s', r);
  END LOOP;
END
$grant$;

CREATE OR REPLACE FUNCTION public.set_queue_entry_service_day()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $queue_day$
DECLARE tz text;
BEGIN
  IF NEW.hospital_id IS NULL THEN
    NEW.service_day := NULL;
    RETURN NEW;
  END IF;
  tz := app_rls.hospital_timezone(NEW.hospital_id);
  IF tz IS NULL THEN
    -- No such hospital: leave the day NULL; the foreign key refuses the row (23503).
    NEW.service_day := NULL;
    RETURN NEW;
  END IF;
  -- Fail closed. hospitals.timezone has no CHECK, and PostgreSQL's AT TIME ZONE
  -- also accepts POSIX offsets with the SIGN FLIPPED ('+03:00' is UTC-3), which
  -- would store a wrong day. Only a name in pg_timezone_names is trusted
  -- (checked once per name by app_rls.is_iana_timezone, G-1).
  IF NOT app_rls.is_iana_timezone(tz) THEN
    RAISE EXCEPTION 'hospital % timezone % is not a recognised IANA zone', NEW.hospital_id, tz
      USING ERRCODE = '22023', CONSTRAINT = 'queue_entries_service_day_check';
  END IF;
  NEW.service_day := (NEW.enqueued_at AT TIME ZONE tz)::date;
  RETURN NEW;
END
$queue_day$;

REVOKE ALL ON FUNCTION public.set_queue_entry_service_day() FROM PUBLIC;

COMMIT;
