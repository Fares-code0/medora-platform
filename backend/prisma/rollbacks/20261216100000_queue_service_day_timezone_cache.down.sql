-- Rollback of 20261216100000_queue_service_day_timezone_cache (G-1).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the 20261212110000 trigger body (one pg_timezone_names scan per
-- row) and drops the cache and its function. Safe at any time: no row data is
-- involved, and the validation rule is the same before and after.
BEGIN;
SET LOCAL lock_timeout = '5s';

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
  -- would store a wrong day. Only a name in pg_timezone_names is trusted.
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = tz) THEN
    RAISE EXCEPTION 'hospital % timezone % is not a recognised IANA zone', NEW.hospital_id, tz
      USING ERRCODE = '22023', CONSTRAINT = 'queue_entries_service_day_check';
  END IF;
  NEW.service_day := (NEW.enqueued_at AT TIME ZONE tz)::date;
  RETURN NEW;
END
$queue_day$;
REVOKE ALL ON FUNCTION public.set_queue_entry_service_day() FROM PUBLIC;

DROP FUNCTION app_rls.is_iana_timezone(text);
DROP TABLE app_rls_private.iana_timezone_cache;

COMMIT;
