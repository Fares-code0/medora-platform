-- Rollback of 20261231060000_patient_care_conversations (#203).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- 20261231060100 only validates a constraint dropped here; it needs no file.
--
-- Roll back the application first: it reads and writes with_patient. This
-- REFUSES while a care thread exists. Without the column a patient's messages
-- would look like a thread between colleagues, and with_patient never changes.
-- Once such a thread exists, roll forward instead: fix the problem in a new
-- migration. Do not delete patient messages to get past this check.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check: a thread opened by an instance still running could
-- otherwise be committed between the check and DROP COLUMN.
-- In the order in which sending a message takes them. If this reports a
-- deadlock, nothing was changed: stop every instance and run the file again.
LOCK TABLE public.messages, public.conversation_participants, public.conversations IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.conversations WHERE with_patient) THEN
    RAISE EXCEPTION 'conversations with a patient exist: roll forward instead; do not delete patient messages to get past this check'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP TRIGGER IF EXISTS conversations_a_care_thread_guard ON public.conversations;
DROP TRIGGER IF EXISTS conversation_participants_a_care_thread_guard ON public.conversation_participants;
DROP TRIGGER IF EXISTS messages_a_care_thread_guard ON public.messages;
DROP FUNCTION IF EXISTS public.conversations_care_thread_guard();
DROP FUNCTION IF EXISTS public.conversation_participants_care_thread_guard();
DROP FUNCTION IF EXISTS public.messages_care_thread_guard();
DROP POLICY IF EXISTS messages_care_thread_open ON public.messages;
DROP POLICY IF EXISTS conversation_participants_care_thread_keep ON public.conversation_participants;
DROP POLICY IF EXISTS conversation_participants_care_thread ON public.conversation_participants;
DROP POLICY IF EXISTS conversations_care_thread_insert ON public.conversations;
DROP POLICY IF EXISTS conversations_care_thread_read ON public.conversations;

CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant_ctx(ctx_user uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversation_participants cp
     WHERE cp.conversation_id = p_conversation AND cp.user_id = ctx_user)
$fn$;

CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant(p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT app_rls.current_user_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversation_participants cp
     WHERE cp.conversation_id = p_conversation AND cp.user_id = app_rls.current_user_id())
$fn$;

DROP FUNCTION IF EXISTS app_rls.care_thread_open(uuid);
DROP FUNCTION IF EXISTS app_rls.care_thread_admits(uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.is_care_thread(uuid);
DROP FUNCTION IF EXISTS app_rls.care_thread_party(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.care_team_member(uuid, uuid, uuid);
DROP TRIGGER IF EXISTS conversations_with_patient_immutable_trg ON public.conversations;
DROP FUNCTION IF EXISTS public.conversations_with_patient_immutable();
ALTER TABLE public.conversations DROP CONSTRAINT IF EXISTS conversations_with_patient_scope_check;
ALTER TABLE public.conversations DROP COLUMN IF EXISTS with_patient;

COMMIT;
