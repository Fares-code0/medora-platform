-- migration-risk: reviewed
-- risk: adds two nullable columns with no default, so no row is rewritten; a unique index on notifications whose predicate matches no existing row (the column is new, so every row is NULL and there is nothing to be duplicated); a plain partial index on the pending rows of domain_events; and one foreign key, validated over a column that is all NULL
-- lock-impact: ACCESS EXCLUSIVE on notifications and domain_events for the catalogue changes, held while the two indexes are built (one scan of each table; the unique index is empty, the other holds the pending events only): reads and writes of notifications wait for that scan; lock_timeout 5s, so it fails instead of queueing; deploy in a quiet window
-- rehearsal: disposable PostgreSQL 19 and 16, 300k synthetic notifications and 100k events (1,000 pending): 270 ms and 228 ms, no table rewrite; rollback 155 ms and 101 ms, then re-applied
--
-- #335 (decision D-A2 of #270): two things the notification outbox did in code
-- are now held by the database.
--
--  1. notifications.source_event_id: the event a notification was made from,
--     with one notification per (event, recipient). Until now that rested on
--     the event's row lock and the single commit, so putting a `delivered`
--     event back to `pending` notified everybody again. Existing rows stay
--     NULL and outside the rule: nothing says which event they came from, and
--     nothing is guessed. ON DELETE SET NULL: a notification outlives its event.
--  2. domain_events.next_attempt_at: the earliest time of the next attempt.
--     NULL (every existing row) means "now". The waiting time itself is the
--     application's (`OUTBOX_RETRY_DELAY_SECONDS`).
--  3. domain_events_pending_claim_idx: the claim takes the first pending row by
--     (attempts, created_at); it no longer sorts the whole backlog each time.
--
-- Only the relay may name a source event. `notifications_insert` lets any
-- signed-in user insert a notification, so without the rule below another scope
-- could take an (event, recipient) pair first, and the event's own notification
-- would then be skipped as a duplicate. The RESTRICTIVE policy refuses that on
-- insert; the trigger keeps the value fixed afterwards (NULL is allowed: that is
-- what the foreign key writes when the event is deleted).
--
-- Rollback: prisma/rollbacks/20261231030000_outbox_source_event_next_attempt.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.domain_events, public.notifications IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.domain_events ADD COLUMN next_attempt_at timestamptz(3);
CREATE INDEX domain_events_pending_claim_idx ON public.domain_events (attempts, created_at)
  WHERE status = 'pending';

ALTER TABLE public.notifications ADD COLUMN source_event_id uuid;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_source_event_id_fkey
  FOREIGN KEY (source_event_id) REFERENCES public.domain_events (id) ON UPDATE CASCADE ON DELETE SET NULL;
CREATE UNIQUE INDEX notifications_source_event_recipient_key
  ON public.notifications (source_event_id, recipient_id) WHERE source_event_id IS NOT NULL;

CREATE POLICY notifications_source_event_relay_only ON public.notifications AS RESTRICTIVE FOR INSERT
  WITH CHECK (source_event_id IS NULL OR (SELECT app_rls.scope()) = 'system');

CREATE FUNCTION public.notifications_keep_source_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF NEW.source_event_id IS NOT NULL AND NEW.source_event_id IS DISTINCT FROM OLD.source_event_id THEN
    RAISE EXCEPTION 'notifications.source_event_id cannot be changed after insert' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.notifications_keep_source_event() FROM PUBLIC;
CREATE TRIGGER notifications_keep_source_event_trg BEFORE UPDATE OF source_event_id ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notifications_keep_source_event();

COMMIT;
