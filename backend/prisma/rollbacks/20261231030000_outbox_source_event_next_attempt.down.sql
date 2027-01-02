-- Rollback of 20261231030000_outbox_source_event_next_attempt (#335).
-- Deploy an application build that does not use the two columns first: the
-- drain names both. What is lost: which event a notification came from, and any
-- wait in progress. No notification and no event is deleted.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.domain_events, public.notifications IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER IF EXISTS notifications_keep_source_event_trg ON public.notifications;
DROP FUNCTION IF EXISTS public.notifications_keep_source_event();
DROP POLICY IF EXISTS notifications_source_event_relay_only ON public.notifications;
DROP INDEX IF EXISTS public.notifications_source_event_recipient_key;
ALTER TABLE public.notifications DROP COLUMN IF EXISTS source_event_id;
DROP INDEX IF EXISTS public.domain_events_pending_claim_idx;
ALTER TABLE public.domain_events DROP COLUMN IF EXISTS next_attempt_at;
COMMIT;
