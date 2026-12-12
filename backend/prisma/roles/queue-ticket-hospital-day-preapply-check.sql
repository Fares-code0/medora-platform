-- Pre-apply check for migration 20261212110000_queue_ticket_per_hospital_day (#275).
--
-- Read-only. Run as the owner/migration role BEFORE the migration:
--   psql "<owner connection>" -v ON_ERROR_STOP=1 \
--     -f prisma/roles/queue-ticket-hospital-day-preapply-check.sql
--
-- Raises if a precondition fails or if two live hospital-owned rows would
-- collide on the new key (hospital, ticket, hospital-local day). It also
-- reports how many legacy rows (hospital_id NULL) keep the old global UTC-day rule.

DO $queue_day_check$
DECLARE
  n bigint;
  bad record;
BEGIN
  IF to_regclass('public.queue_entries') IS NULL THEN
    RAISE EXCEPTION 'queue_entries does not exist' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'queue_entries' AND column_name = 'service_day') THEN
    RAISE EXCEPTION 'queue_entries.service_day already exists' USING ERRCODE = '55000';
  END IF;

  -- Hospitals whose timezone is not an IANA name known to the server.
  FOR bad IN
    SELECT h.id, h.timezone, EXISTS (SELECT 1 FROM public.queue_entries q WHERE q.hospital_id = h.id) AS owns
      FROM public.hospitals h
     WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = h.timezone)
  LOOP
    IF bad.owns THEN
      RAISE EXCEPTION 'hospital % owns queue rows but its timezone % is not a recognised IANA zone', bad.id, bad.timezone
        USING ERRCODE = '22023';
    END IF;
    RAISE WARNING 'hospital % timezone % is not a recognised IANA zone (no queue rows yet; queue inserts will be refused until fixed)', bad.id, bad.timezone;
  END LOOP;

  SELECT count(*) INTO n FROM (
    SELECT 1
      FROM public.queue_entries q
      JOIN public.hospitals h ON h.id = q.hospital_id
     WHERE q.deleted_at IS NULL
     GROUP BY q.hospital_id, q.ticket, (q.enqueued_at AT TIME ZONE h.timezone)::date
    HAVING count(*) > 1) c;
  IF n > 0 THEN
    RAISE EXCEPTION '% (hospital, ticket, local day) groups would violate the new unique key', n
      USING ERRCODE = '23505';
  END IF;

  SELECT count(*) INTO n FROM public.queue_entries WHERE hospital_id IS NULL AND deleted_at IS NULL;
  RAISE NOTICE 'ok: % live legacy queue rows (hospital_id NULL) keep the old global UTC-day ticket rule', n;
END
$queue_day_check$;
