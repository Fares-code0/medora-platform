-- migration-risk: reviewed
-- risk: adds a column with a constant default (no rewrite), one CHECK added NOT VALID, helper functions, four triggers and restrictive policies; replaces the bodies of app_rls.is_conversation_participant and its _ctx form
-- lock-impact: short ACCESS EXCLUSIVE on conversations, conversation_participants and messages for catalogue changes, no scan (the CHECK is validated by 20261231060100); lock_timeout 5s
-- rehearsal: disposable PostgreSQL on port 5433: fresh install, seed, rollback and re-apply, messaging and care-conversation e2e as the restricted runtime role
--
-- #203: conversations between a patient and their care team (ADR-061 item 39).
--
--   * conversations.with_patient marks a thread the patient takes part in.
--     patient_id alone does not say that: it is also the subject of a thread
--     between colleagues. Existing rows are all false, which is what they are.
--   * Care team: a doctor with a live row in patient_doctor_assignments for the
--     patient, made under an employment that is still active, at an active
--     hospital, verified and in practice, with an active account whose role is
--     `doctor`. Nothing else makes a care team member (ADR-054 O5: employment
--     alone does not).
--   * Such a thread has two parties: the patient whose record it is about and
--     one care team member. A party whose link or relationship ended is no
--     longer a participant as far as Row-Level Security is concerned.
--   * A message is added while both parties are there and the doctor holds
--     messages.send.
--   * A party changes only its own part: it writes as itself, edits the text
--     of its own messages and files its own copy of the thread. Of the other
--     side it writes only what delivery needs: the delivered and read marks,
--     and one more unread message. The members and the thread itself are fixed.
--     `system` scope (retention, unlinking, staffing) is not limited by this.
--
-- Threads with with_patient = false behave as before, with one narrowing: in
-- `patient` scope only the patient's own care threads are visible or writable.
--
-- Rollback: prisma/rollbacks/20261231060000_patient_care_conversations.down.sql
-- (refuses while a care thread exists).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.conversations ADD COLUMN with_patient boolean NOT NULL DEFAULT false;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_with_patient_scope_check
  CHECK (NOT with_patient
         OR (patient_id IS NOT NULL AND hospital_id IS NOT NULL AND kind = 'direct')) NOT VALID;

-- Who a thread is with never changes after it is created.
CREATE FUNCTION public.conversations_with_patient_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $fn$
BEGIN
  IF NEW.with_patient IS DISTINCT FROM OLD.with_patient THEN
    RAISE EXCEPTION 'conversations.with_patient cannot change after creation'
      USING ERRCODE = '23514', CONSTRAINT = 'conversations_with_patient_immutable';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.conversations_with_patient_immutable() FROM PUBLIC;

CREATE TRIGGER conversations_with_patient_immutable_trg
  BEFORE UPDATE OF with_patient ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversations_with_patient_immutable();

-- Is p_user a live care team member of p_patient at p_hospital?
-- CareTeamRepository.careTeam is the same rule in Prisma, and also asks for the
-- permission to use messaging; `care_thread_open` does that here. A test
-- compares them.
CREATE FUNCTION app_rls.care_team_member(p_user uuid, p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_patient IS NOT NULL AND p_hospital IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.patient_doctor_assignments a
      JOIN public.doctors d ON d.id = a.doctor_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.roles r ON r.id = u.role_id
      JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
      JOIN public.hospitals h ON h.id = a.hospital_id
     WHERE a.patient_id = p_patient AND a.hospital_id = p_hospital AND a.revoked_at IS NULL
       AND d.user_id = p_user AND d.deleted_at IS NULL
       AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
       AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'doctor'
       AND e.ended_at IS NULL
       AND h.status = 'ACTIVE' AND h.deleted_at IS NULL)
$fn$;
REVOKE ALL ON FUNCTION app_rls.care_team_member(uuid, uuid, uuid) FROM PUBLIC;

-- May p_user be a party to a care thread about p_patient at p_hospital?
CREATE FUNCTION app_rls.care_thread_party(p_user uuid, p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.patients p
             WHERE p.id = p_patient AND p.user_id = p_user AND p.deleted_at IS NULL)
    OR app_rls.care_team_member(p_user, p_patient, p_hospital))
$fn$;
REVOKE ALL ON FUNCTION app_rls.care_thread_party(uuid, uuid, uuid) FROM PUBLIC;

-- Is this a thread with a patient? An unknown id counts as one, so the stricter
-- rules apply to it.
CREATE FUNCTION app_rls.is_care_thread(p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE((SELECT c.with_patient FROM public.conversations c WHERE c.id = p_conversation), true)
$fn$;
REVOKE ALL ON FUNCTION app_rls.is_care_thread(uuid) FROM PUBLIC;

-- May p_user be added to this thread? A care thread has one patient and one
-- doctor. VOLATILE, so that it also sees the rows the same INSERT has added.
CREATE FUNCTION app_rls.care_thread_admits(p_conversation uuid, p_user uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE((
    SELECT NOT c.with_patient OR (
           app_rls.care_thread_party(p_user, c.patient_id, c.hospital_id)
       AND NOT EXISTS (
             SELECT 1 FROM public.conversation_participants cp
              WHERE cp.conversation_id = c.id AND cp.user_id <> p_user
                AND EXISTS (SELECT 1 FROM public.patients p WHERE p.id = c.patient_id AND p.user_id = cp.user_id)
                  = EXISTS (SELECT 1 FROM public.patients p WHERE p.id = c.patient_id AND p.user_id = p_user)))
      FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;
REVOKE ALL ON FUNCTION app_rls.care_thread_admits(uuid, uuid) FROM PUBLIC;

-- May a message be added? A care thread needs both of its parties still there,
-- and a doctor who may use messaging (the staff routes need messages.send).
CREATE FUNCTION app_rls.care_thread_open(p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE((
    SELECT NOT c.with_patient OR (
           EXISTS (SELECT 1 FROM public.conversation_participants cp
                     JOIN public.patients p ON p.user_id = cp.user_id
                     JOIN public.users u ON u.id = p.user_id
                    WHERE cp.conversation_id = c.id AND p.id = c.patient_id AND p.deleted_at IS NULL
                      AND u.status = 'active' AND u.deleted_at IS NULL)
       AND EXISTS (SELECT 1 FROM public.conversation_participants cp
                    WHERE cp.conversation_id = c.id
                      AND app_rls.care_team_member(cp.user_id, c.patient_id, c.hospital_id)
                      AND app_rls.user_holds_permission(cp.user_id, 'messages.send')))
      FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;
REVOKE ALL ON FUNCTION app_rls.care_thread_open(uuid) FROM PUBLIC;

-- Same grant rule as the earlier app_rls helpers: every role that may write
-- the messaging tables evaluates these policies.
DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT DISTINCT a.grantee::regrole
      FROM pg_class c,
           LATERAL aclexplode(c.relacl) a
     WHERE c.oid IN ('public.conversations'::regclass, 'public.messages'::regclass)
       AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE')
       AND a.grantee <> 0
       AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.care_team_member(uuid, uuid, uuid), '
      'app_rls.care_thread_party(uuid, uuid, uuid), app_rls.care_thread_admits(uuid, uuid), '
      'app_rls.care_thread_open(uuid), app_rls.is_care_thread(uuid) TO %s', r);
  END LOOP;
END
$grant$;

-- The participant test every messaging policy uses. In a care thread the
-- participant must also still be a party; other threads are unchanged.
CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant_ctx(ctx_user uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversation_participants cp
      JOIN public.conversations c ON c.id = cp.conversation_id
     WHERE cp.conversation_id = p_conversation AND cp.user_id = ctx_user
       AND (NOT c.with_patient OR app_rls.care_thread_party(ctx_user, c.patient_id, c.hospital_id)))
$fn$;

CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant(p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT app_rls.is_conversation_participant_ctx(app_rls.current_user_id(), p_conversation)
$fn$;

-- A hospital's other staff do not see that a care thread exists, and a
-- patient does not see threads about them that they are not in.
CREATE POLICY conversations_care_thread_read ON public.conversations AS RESTRICTIVE FOR SELECT
  USING (CASE
    WHEN (SELECT app_rls.scope()) IN ('system', 'platform') THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE app_rls.is_conversation_participant_ctx((SELECT app_rls.current_user_id()), id)
  END);

CREATE POLICY conversations_care_thread_insert ON public.conversations AS RESTRICTIVE FOR INSERT
  WITH CHECK (CASE
    WHEN (SELECT app_rls.scope()) = 'system' THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE app_rls.care_thread_party((SELECT app_rls.current_user_id()), patient_id, hospital_id)
  END);

CREATE POLICY conversation_participants_care_thread ON public.conversation_participants AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system' OR app_rls.care_thread_admits(conversation_id, user_id));

-- The members of a care thread leave it only with the thread or the account.
CREATE POLICY conversation_participants_care_thread_keep ON public.conversation_participants AS RESTRICTIVE
  FOR DELETE USING (
    (SELECT app_rls.scope()) = 'system' OR NOT app_rls.is_care_thread(conversation_id));

-- A party writes as itself.
CREATE POLICY messages_care_thread_open ON public.messages AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR (app_rls.care_thread_open(conversation_id)
        AND (NOT app_rls.is_care_thread(conversation_id)
             OR (author_id = (SELECT app_rls.current_user_id()) AND kind = 'text'))));

-- A policy cannot compare OLD and NEW, so the column limits of a care thread
-- are triggers. Like a policy they concern only a role that Row-Level Security
-- applies to, outside `system` scope; `row_security_active` is about the
-- caller, so they are SECURITY INVOKER. The names sort before
-- `*_set_updated_at`, which writes the one column ignored everywhere.
CREATE FUNCTION public.messages_care_thread_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  v_own boolean;
  v_columns text[];
  v_statuses text[];
BEGIN
  IF NOT row_security_active(TG_RELID) OR app_rls.scope() IS NOT DISTINCT FROM 'system'
     OR NOT (app_rls.is_care_thread(OLD.conversation_id) OR app_rls.is_care_thread(NEW.conversation_id)) THEN
    RETURN NEW;
  END IF;
  v_own := COALESCE(OLD.author_id = app_rls.current_user_id(), false);
  -- The author edits the text or records a failed send; the other side marks
  -- the message as delivered and read.
  IF v_own THEN
    v_columns := ARRAY['body', 'edited_at', 'status', 'updated_at'];
    v_statuses := ARRAY['failed'];
  ELSE
    v_columns := ARRAY['status', 'updated_at'];
    v_statuses := ARRAY['delivered', 'read'];
  END IF;
  IF (to_jsonb(NEW) - v_columns) IS DISTINCT FROM (to_jsonb(OLD) - v_columns)
     OR (NEW.status IS DISTINCT FROM OLD.status AND NEW.status::text <> ALL (v_statuses)) THEN
    RAISE EXCEPTION 'in a conversation with a patient a party changes only its own messages'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.messages_care_thread_guard() FROM PUBLIC;
CREATE TRIGGER messages_a_care_thread_guard BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.messages_care_thread_guard();

CREATE FUNCTION public.conversation_participants_care_thread_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NOT row_security_active(TG_RELID) OR app_rls.scope() IS NOT DISTINCT FROM 'system'
     OR NOT (app_rls.is_care_thread(OLD.conversation_id) OR app_rls.is_care_thread(NEW.conversation_id)) THEN
    RETURN NEW;
  END IF;
  IF COALESCE(OLD.user_id = app_rls.current_user_id(), false) THEN
    -- Its own copy: everything but who is in which thread, and since when.
    IF NEW.conversation_id = OLD.conversation_id AND NEW.user_id = OLD.user_id AND NEW.joined_at = OLD.joined_at THEN
      RETURN NEW;
    END IF;
  ELSIF (to_jsonb(NEW) - 'unread_count') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'unread_count')
        AND NEW.unread_count IN (OLD.unread_count, OLD.unread_count + 1) THEN
    -- The other side's: a message sent to it is one more unread message.
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'in a conversation with a patient a party changes only its own copy of the thread'
    USING ERRCODE = '42501';
END
$fn$;
REVOKE ALL ON FUNCTION public.conversation_participants_care_thread_guard() FROM PUBLIC;
CREATE TRIGGER conversation_participants_a_care_thread_guard BEFORE UPDATE ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.conversation_participants_care_thread_guard();

CREATE FUNCTION public.conversations_care_thread_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  -- Sending a message moves the clock.
  v_columns text[] := ARRAY['last_activity_at', 'updated_at'];
BEGIN
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system'
     AND (OLD.with_patient OR NEW.with_patient)
     AND (to_jsonb(NEW) - v_columns) IS DISTINCT FROM (to_jsonb(OLD) - v_columns) THEN
    RAISE EXCEPTION 'in a conversation with a patient a party changes only the time of the last activity'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.conversations_care_thread_guard() FROM PUBLIC;
CREATE TRIGGER conversations_a_care_thread_guard BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversations_care_thread_guard();

COMMIT;
