-- #275: queue ticket uniqueness is per hospital and per hospital-local day.
--
-- Replaces queue_entries_ticket_per_day, UNIQUE (ticket, (enqueued_at AT TIME
-- ZONE 'UTC')::date) WHERE deleted_at IS NULL, which was global (two hospitals
-- could not both issue A-001 on one day) and cut the day at UTC midnight.
--
-- Design (database-enforced, so any writer is covered and none has to agree
-- with the database on what "today" is):
--   * queue_entries.service_day date: the calendar day of enqueued_at in the
--     OWNING HOSPITAL'S timezone (hospitals.timezone, IANA name).
--   * BEFORE INSERT / UPDATE OF enqueued_at, hospital_id trigger sets it as
--     (NEW.enqueued_at AT TIME ZONE hospitals.timezone)::date. It always
--     OVERWRITES whatever the writer supplied, so the stored value can never
--     disagree with the key columns. It is RECOMPUTED (not frozen) when
--     enqueued_at changes, so the key stays truthful; hospital_id is already
--     immutable once assigned (hospitalscope_queue_entries_trg), but a legacy
--     NULL row may be given a hospital, and then gets its day.
--   * A later change of hospitals.timezone does NOT re-day existing rows: the
--     day a ticket was issued on is history, and re-keying could collide.
--   * Fail closed on the zone: hospitals_timezone_iana_trg (20261122160000)
--     already refuses non-IANA names on hospitals, but AT TIME ZONE reads
--     POSIX offsets with the sign flipped ('+03:00' is UTC-3), so the trigger
--     re-validates against pg_timezone_names and raises 22023 rather than ever
--     store a wrong day (defence in depth, e.g. if that trigger is bypassed).
--   * The hospital's timezone is read through app_rls.hospital_timezone(uuid),
--     a minimal SECURITY DEFINER helper (search_path pinned, PUBLIC revoked,
--     EXECUTE granted to the roles that write queue_entries and by
--     provision-runtime-role.sql). It returns NULL only when NO such hospital
--     exists; it does not depend on RLS visibility. For a missing hospital the
--     trigger leaves service_day NULL and the foreign key raises its normal
--     23503 at statement end (main's contract: tested by
--     multi-hospital-data-model), so a row with a hospital and no day can
--     never be committed.
--   * Legacy rows (hospital_id NULL) get service_day NULL and are EXCLUDED
--     from the new index: no hospital is ever inferred (#17). They keep
--     EXACTLY the old rule (global ticket per UTC day) under a second partial
--     index, queue_entries_ticket_per_day_legacy, so nothing is loosened for
--     them. No writer for them exists (#201 check-in will always supply a
--     hospital).
--   * service_day stays nullable for that reason.
--
-- Pre-apply check: prisma/roles/queue-ticket-hospital-day-preapply-check.sql.
-- Rollback: prisma/rollbacks/20261212110000_queue_ticket_per_hospital_day.down.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.queue_entries IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.queue_entries ADD COLUMN service_day date;

CREATE FUNCTION app_rls.hospital_timezone(p_hospital uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $fn$
  SELECT h.timezone FROM public.hospitals h WHERE h.id = p_hospital
$fn$;
REVOKE ALL ON FUNCTION app_rls.hospital_timezone(uuid) FROM PUBLIC;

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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.hospital_timezone(uuid) TO %s', r);
  END LOOP;
END
$grant$;

CREATE FUNCTION public.set_queue_entry_service_day()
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

CREATE TRIGGER queue_entries_service_day_trg
  BEFORE INSERT OR UPDATE OF enqueued_at, hospital_id, service_day ON public.queue_entries
  FOR EACH ROW EXECUTE FUNCTION public.set_queue_entry_service_day();

-- Deterministic backfill from each row's own hospital (rows with no hospital
-- stay NULL), with the same zone validation as the trigger: a hospital that
-- owns queue rows and has an unrecognised timezone aborts the migration (the
-- pre-apply check reports these first). The set_updated_at trigger is disabled
-- around the backfill so it does not bump updated_at on every owned row; the
-- service_day trigger still fires and recomputes the same value.
DO $queue_day_zone$
DECLARE bad text;
BEGIN
  SELECT string_agg(DISTINCT h.id || ' (' || h.timezone || ')', ', ') INTO bad
    FROM public.queue_entries q
    JOIN public.hospitals h ON h.id = q.hospital_id
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names n WHERE n.name = h.timezone);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'hospitals owning queue rows have an unrecognised timezone: %', bad
      USING ERRCODE = '22023';
  END IF;
END
$queue_day_zone$;

ALTER TABLE public.queue_entries DISABLE TRIGGER queue_entries_set_updated_at;
UPDATE public.queue_entries q
   SET service_day = (q.enqueued_at AT TIME ZONE h.timezone)::date
  FROM public.hospitals h
 WHERE h.id = q.hospital_id;
ALTER TABLE public.queue_entries ENABLE TRIGGER queue_entries_set_updated_at;

DROP INDEX public.queue_entries_ticket_per_day;
CREATE UNIQUE INDEX queue_entries_ticket_per_day
  ON public.queue_entries (hospital_id, ticket, service_day)
  WHERE deleted_at IS NULL AND hospital_id IS NOT NULL;
CREATE UNIQUE INDEX queue_entries_ticket_per_day_legacy
  ON public.queue_entries (ticket, ((enqueued_at AT TIME ZONE 'UTC')::date))
  WHERE deleted_at IS NULL AND hospital_id IS NULL;

COMMIT;
