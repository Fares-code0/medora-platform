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
--   * The trigger runs as the invoker. hospitals_read is `app_rls.scope() IS
--     NOT NULL`, so every scoped writer (and the RLS-exempt owner) sees the
--     hospital row; no SECURITY DEFINER is needed. If the row is somehow not
--     visible the trigger RAISES (55000) rather than leave service_day NULL,
--     which would silently exempt the row from the unique key.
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

CREATE FUNCTION public.set_queue_entry_service_day()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $queue_day$
DECLARE tz text;
BEGIN
  IF NEW.hospital_id IS NULL THEN
    NEW.service_day := NULL;
    RETURN NEW;
  END IF;
  SELECT timezone INTO tz FROM public.hospitals WHERE id = NEW.hospital_id;
  IF tz IS NULL THEN
    RAISE EXCEPTION 'Queue entry hospital timezone is not readable'
      USING ERRCODE = '55000', CONSTRAINT = 'queue_entries_service_day_check';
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
-- stay NULL). The trigger fires on this UPDATE too and recomputes the same value.
UPDATE public.queue_entries q
   SET service_day = (q.enqueued_at AT TIME ZONE h.timezone)::date
  FROM public.hospitals h
 WHERE h.id = q.hospital_id;

DROP INDEX public.queue_entries_ticket_per_day;
CREATE UNIQUE INDEX queue_entries_ticket_per_day
  ON public.queue_entries (hospital_id, ticket, service_day)
  WHERE deleted_at IS NULL AND hospital_id IS NOT NULL;
CREATE UNIQUE INDEX queue_entries_ticket_per_day_legacy
  ON public.queue_entries (ticket, ((enqueued_at AT TIME ZONE 'UTC')::date))
  WHERE deleted_at IS NULL AND hospital_id IS NULL;

COMMIT;
