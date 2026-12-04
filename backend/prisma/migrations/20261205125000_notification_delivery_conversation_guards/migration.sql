-- Two low findings of the 2026-11-28 database security audit.
--
-- F-09 `notification_deliveries_insert` admitted any notification that
--      exists (`app_rls.notification_exists`, SECURITY DEFINER) — with no
--      context at all. Delivery rows are written only by the dispatch job
--      (NotificationDispatchService.drain, `system` scope). The rule is now:
--      system, or the notification's own recipient. The policy no longer
--      uses `notification_exists`; the function is left in place (WS-A owns
--      the existing app_rls helpers) and is now referenced by no policy.
--      PUBLIC was already revoked; a follow-up may REVOKE it from the runtime
--      role or drop it (see the WS-B report).
-- F-10 `conversation_participants` admitted ANY user as a first participant
--      of a conversation that had none, so a caller could add someone else
--      to an empty thread, or join one. The first participant of a
--      participant-less conversation must now be the caller itself; further
--      participants need the caller to be a participant already
--      (`is_conversation_participant`). ConversationRepository.create inserts
--      the author's own row first, then the others (same transaction).
--
-- Both are RESTRICTIVE additions: no existing policy is dropped except the
-- delivery insert policy, which is replaced.
--
-- Rollback: DROP POLICY conversation_participants_first_is_self; recreate
-- notification_deliveries_insert with app_rls.notification_exists.

BEGIN;

DROP POLICY notification_deliveries_insert ON public.notification_deliveries;
CREATE POLICY notification_deliveries_insert ON public.notification_deliveries FOR INSERT WITH CHECK (
  (SELECT app_rls.scope()) = 'system' OR app_rls.is_notification_recipient(notification_id));

CREATE POLICY conversation_participants_first_is_self ON public.conversation_participants AS RESTRICTIVE
  FOR INSERT WITH CHECK (
       (SELECT app_rls.scope()) = 'system'
    OR app_rls.is_conversation_participant(conversation_id)
    OR user_id = (SELECT app_rls.current_user_id()));

COMMIT;
