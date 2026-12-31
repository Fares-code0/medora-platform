-- migration-risk: reviewed
-- risk: no table, column, row, index or constraint is changed; two helper functions are dropped, six function bodies are replaced with the same signatures, three functions, a view the runtime role cannot use and two insert triggers are added, one policy is dropped, three are altered and nine restrictive policies are added, all for conversations with a patient
-- lock-impact: short ACCESS EXCLUSIVE on conversations, conversation_participants, conversation_shared_links, messages, message_attachments and message_flags for the policy and trigger changes, no scan; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback and re-apply, and the messaging e2e as the owner and as the restricted runtime role
--
-- #203, second part of 20261231060000: a conversation between a patient and a
-- care team member keeps these rules in the database too.
--
--   * It belongs to one hospital and one patient record: a party reads and
--     writes it only while acting for that hospital, or as that patient.
--   * A patient record that was removed has no care team.
--   * The text of a message is final once the conversation has closed.
--   * It carries no files and no links, in any scope.
--   * Platform administration reads no message or flag in it, also with a content
--     grant (ADR-006), until the privacy owner and Security have decided. It
--     does not read who takes part either. The oversight list needs the row in
--     `conversations`, so that one stays visible to it.
--   * An account is not shown to the other party's account for having such a
--     conversation, except in the conversation's own hospital or record.
--   * Who treats whom is a view in `app_rls_private`, which the runtime role
--     cannot use. The helpers below answer about conversations or a patient
--     the caller names; none lists them.
--
-- As 20261205192000 asks, a policy passes the context in from sub-selects, once
-- per statement, and no helper a policy calls reads it. `is_conversation_participant_ctx`
-- is again the plain membership test it was before 20261231060000. Restrictive
-- policies add the rule of a care thread. Where a statement reads many rows
-- (messages, conversations) they decide the caller's threads once, in a hashed
-- sub-select; elsewhere they ask about the one thread of the row. Who may open
-- a care thread, and who is added to it, is asked about the caller in a trigger.
--
-- Otherwise `system` scope is exempt, as in 20261231060000. Conversations between
-- colleagues are unchanged. No application version calls the dropped functions.
--
-- Rollback: prisma/rollbacks/20261231090500_care_thread_scope.down.sql, before
-- the one of 20261231060000.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The care team rule of 20261231060000, and a patient record that still exists.
-- A view, so that the functions below share the one rule.
CREATE VIEW app_rls_private.care_team AS
  SELECT d.user_id, a.patient_id, a.hospital_id
    FROM public.patient_doctor_assignments a
    JOIN public.patients p ON p.id = a.patient_id
    JOIN public.doctors d ON d.id = a.doctor_id
    JOIN public.users u ON u.id = d.user_id
    JOIN public.roles r ON r.id = u.role_id
    JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
    JOIN public.hospitals h ON h.id = a.hospital_id
   WHERE a.revoked_at IS NULL AND p.deleted_at IS NULL
     AND d.deleted_at IS NULL
     AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
     AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'doctor'
     AND e.ended_at IS NULL
     AND h.status = 'ACTIVE' AND h.deleted_at IS NULL;
REVOKE ALL ON app_rls_private.care_team FROM PUBLIC;

-- Policies: which of these conversations may this account read, in this context?
-- Those between colleagues that it takes part in, and the care threads it is a
-- party of. It names no conversation that was not passed in, and says the same
-- about one that does not exist and one the account has no part in.
CREATE FUNCTION app_rls.readable_threads_ctx(
  ctx_scope text, ctx_user uuid, ctx_hospital uuid, ctx_patient uuid, p_conversations uuid[])
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog ROWS 100 AS $fn$
BEGIN
  RETURN QUERY
    SELECT c.id
      FROM unnest(p_conversations) AS asked(id)
      JOIN public.conversations c ON c.id = asked.id
      JOIN public.conversation_participants cp ON cp.conversation_id = asked.id AND cp.user_id = ctx_user
     WHERE (NOT c.with_patient
         OR (ctx_scope = 'hospital' AND c.hospital_id = ctx_hospital
             AND c.patient_id IN (SELECT t.patient_id FROM app_rls_private.care_team t
                                   WHERE t.user_id = ctx_user AND t.hospital_id = ctx_hospital))
         OR (ctx_scope = 'patient' AND c.patient_id = ctx_patient
             AND EXISTS (SELECT 1 FROM public.patients p
                          WHERE p.id = ctx_patient AND p.user_id = ctx_user AND p.deleted_at IS NULL)));
END
$fn$;
REVOKE ALL ON FUNCTION app_rls.readable_threads_ctx(text, uuid, uuid, uuid, uuid[]) FROM PUBLIC;

-- Triggers: may the caller open a care thread about this patient at this
-- hospital? Not for a policy: it reads the (verified) context itself.
CREATE FUNCTION app_rls.may_open_care_thread(p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE(CASE app_rls.scope()
    WHEN 'hospital' THEN p_hospital = app_rls.current_hospital_id()
     AND EXISTS (SELECT 1 FROM app_rls_private.care_team t
                  WHERE t.user_id = app_rls.current_user_id() AND t.patient_id = p_patient AND t.hospital_id = p_hospital)
    WHEN 'patient' THEN p_patient = app_rls.current_patient_id()
     AND EXISTS (SELECT 1 FROM public.patients p
                  WHERE p.id = p_patient AND p.user_id = app_rls.current_user_id() AND p.deleted_at IS NULL)
  END, false)
$fn$;
REVOKE ALL ON FUNCTION app_rls.may_open_care_thread(uuid, uuid) FROM PUBLIC;

-- The text it had before 20261231060000.
CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant_ctx(ctx_user uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversation_participants cp
     WHERE cp.conversation_id = p_conversation AND cp.user_id = ctx_user)
$fn$;

-- As before, with the care team view, and asked by somebody who may open the
-- thread. The trigger below calls it; no policy does. This one and the next are
-- plpgsql, so that a conversation between colleagues is answered first and the
-- care team is not planned for it.
CREATE OR REPLACE FUNCTION app_rls.care_thread_admits(p_conversation uuid, p_user uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  c record;
BEGIN
  SELECT t.with_patient, t.patient_id, t.hospital_id INTO c FROM public.conversations t WHERE t.id = p_conversation;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT c.with_patient THEN RETURN true; END IF;
  -- One at a time: two callers at once must not each miss the other's row.
  PERFORM 1 FROM public.conversations t WHERE t.id = p_conversation FOR NO KEY UPDATE;
  RETURN COALESCE(
        (app_rls.scope() IS NOT DISTINCT FROM 'system' OR app_rls.may_open_care_thread(c.patient_id, c.hospital_id))
    AND (EXISTS (SELECT 1 FROM public.patients p
                  WHERE p.id = c.patient_id AND p.user_id = p_user AND p.deleted_at IS NULL)
         OR EXISTS (SELECT 1 FROM app_rls_private.care_team t
                     WHERE t.user_id = p_user AND t.patient_id = c.patient_id AND t.hospital_id = c.hospital_id))
    AND NOT EXISTS (
          SELECT 1 FROM public.conversation_participants cp
           WHERE cp.conversation_id = p_conversation AND cp.user_id <> p_user
             AND EXISTS (SELECT 1 FROM public.patients p WHERE p.id = c.patient_id AND p.user_id = cp.user_id)
               = EXISTS (SELECT 1 FROM public.patients p WHERE p.id = c.patient_id AND p.user_id = p_user)), false);
END
$fn$;

-- As before, with the care team view.
CREATE OR REPLACE FUNCTION app_rls.care_thread_open(p_conversation uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  c record;
BEGIN
  SELECT t.with_patient, t.patient_id, t.hospital_id INTO c FROM public.conversations t WHERE t.id = p_conversation;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT c.with_patient THEN RETURN true; END IF;
  RETURN EXISTS (SELECT 1 FROM public.conversation_participants cp
                   JOIN public.patients p ON p.user_id = cp.user_id
                   JOIN public.users u ON u.id = p.user_id
                  WHERE cp.conversation_id = p_conversation AND p.id = c.patient_id AND p.deleted_at IS NULL
                    AND u.status = 'active' AND u.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM public.conversation_participants cp
                   JOIN app_rls_private.care_team t ON t.user_id = cp.user_id
                  WHERE cp.conversation_id = p_conversation AND t.patient_id = c.patient_id AND t.hospital_id = c.hospital_id
                    AND app_rls.user_holds_permission(cp.user_id, 'messages.send'));
END
$fn$;

-- Does this message belong to a conversation with a patient? For the flags.
CREATE FUNCTION app_rls.message_in_care_thread(p_message uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.messages m
      JOIN public.conversations c ON c.id = m.conversation_id
     WHERE m.id = p_message AND c.with_patient)
$fn$;
REVOKE ALL ON FUNCTION app_rls.message_in_care_thread(uuid) FROM PUBLIC;

-- The grant rule of 20261231060000: every role that may write the messaging
-- tables evaluates these policies and triggers.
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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.readable_threads_ctx(text, uuid, uuid, uuid, uuid[]), '
      'app_rls.may_open_care_thread(uuid, uuid), app_rls.message_in_care_thread(uuid) TO %s', r);
  END LOOP;
END
$grant$;

-- conversations. The insert policy keeps the scope; the trigger asks for a party.
ALTER POLICY conversations_care_thread_read ON public.conversations
  USING (CASE
    WHEN (SELECT app_rls.scope()) IN ('system', 'platform') THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE id IN (
      SELECT t.id FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
        ARRAY(SELECT cp.conversation_id FROM public.conversation_participants cp
               WHERE cp.user_id = (SELECT app_rls.current_user_id()))) AS t(id))
  END);

ALTER POLICY conversations_care_thread_insert ON public.conversations
  WITH CHECK (CASE
    WHEN (SELECT app_rls.scope()) = 'system' THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE (SELECT app_rls.scope()) IN ('hospital', 'patient')
  END);

CREATE POLICY conversations_care_thread_update ON public.conversations AS RESTRICTIVE
  FOR UPDATE USING (
    (SELECT app_rls.scope()) = 'system' OR NOT with_patient
    OR EXISTS (
      SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
        ARRAY[id])));

-- SECURITY INVOKER, like the guards of 20261231060000: `row_security_active` is
-- about the caller. A changed context is not verified, so it opens nothing.
CREATE FUNCTION public.conversations_care_thread_opened()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NEW.with_patient AND row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system'
     AND NOT app_rls.may_open_care_thread(NEW.patient_id, NEW.hospital_id) THEN
    RAISE EXCEPTION 'a conversation with a patient is opened by the patient or their care team'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.conversations_care_thread_opened() FROM PUBLIC;
CREATE TRIGGER conversations_a_care_thread_opened BEFORE INSERT ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversations_care_thread_opened();

-- conversation_participants. The trigger takes the place of the insert policy.
DROP POLICY conversation_participants_care_thread ON public.conversation_participants;

CREATE FUNCTION public.conversation_participants_care_thread_joined()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system'
     AND NOT app_rls.care_thread_admits(NEW.conversation_id, NEW.user_id) THEN
    RAISE EXCEPTION 'a conversation with a patient has the patient and one member of the care team'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.conversation_participants_care_thread_joined() FROM PUBLIC;
CREATE TRIGGER conversation_participants_a_care_thread_joined BEFORE INSERT ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.conversation_participants_care_thread_joined();

-- Asked per row: a sub-select on this table in its own policy would recurse.
CREATE POLICY conversation_participants_care_thread_read ON public.conversation_participants AS RESTRICTIVE
  FOR SELECT USING (
    (SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id())
    OR CASE WHEN (SELECT app_rls.scope()) = 'platform' THEN NOT app_rls.is_care_thread(conversation_id)
            ELSE EXISTS (
              SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
                ARRAY[conversation_id])) END);

CREATE POLICY conversation_participants_care_thread_update ON public.conversation_participants AS RESTRICTIVE
  FOR UPDATE USING (
    (SELECT app_rls.scope()) = 'system'
    OR EXISTS (
      SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
        ARRAY[conversation_id])));

-- messages. A platform administrator with a grant reads those between colleagues.
CREATE POLICY messages_care_thread_read ON public.messages AS RESTRICTIVE
  FOR SELECT USING (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN NOT app_rls.is_care_thread(conversation_id)
      ELSE conversation_id IN (
        SELECT t.id FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
          (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
          ARRAY(SELECT cp.conversation_id FROM public.conversation_participants cp
                 WHERE cp.user_id = (SELECT app_rls.current_user_id()))) AS t(id))
    END);

CREATE POLICY messages_care_thread_update ON public.messages AS RESTRICTIVE
  FOR UPDATE USING (
    (SELECT app_rls.scope()) = 'system'
    OR conversation_id IN (
      SELECT t.id FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
        ARRAY(SELECT cp.conversation_id FROM public.conversation_participants cp
               WHERE cp.user_id = (SELECT app_rls.current_user_id()))) AS t(id)));

-- As before, and the author is a party in this context.
ALTER POLICY messages_care_thread_open ON public.messages
  WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR (app_rls.care_thread_open(conversation_id)
        AND (NOT app_rls.is_care_thread(conversation_id)
             OR (author_id = (SELECT app_rls.current_user_id()) AND kind = 'text'
                 AND EXISTS (
                   SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                     (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
                     ARRAY[conversation_id]))))));

-- A flag carries an excerpt, so it is seen with its message. Platform
-- administration works the flags of conversations between colleagues.
CREATE POLICY message_flags_care_thread ON public.message_flags AS RESTRICTIVE
  FOR ALL USING (
    (SELECT app_rls.scope()) = 'system'
    OR CASE WHEN (SELECT app_rls.scope()) = 'platform' THEN NOT app_rls.message_in_care_thread(message_id)
            ELSE EXISTS (SELECT 1 FROM public.messages m WHERE m.id = message_id) END);

-- Accounts (`users_read`): "takes part in a conversation with me" counts a care
-- thread only in its own hospital or patient record. As in 20261206164000 the one
-- clause is changed in place, in the function the policy calls and in its twin.
-- A scalar sub-select, looked up by key: an EXISTS here reads every thread of the caller.
DO $identity$
DECLARE
  f record;
  shared text;
  def text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('app_rls.identity_user_visible(uuid)'::regprocedure,
       'app_rls.scope()', 'app_rls.current_hospital_id()', 'app_rls.current_user_id()', 'app_rls.current_patient_id()'),
      ('app_rls.identity_user_visible_ctx(text, uuid, uuid, uuid, uuid)'::regprocedure,
       'ctx_scope', 'ctx_hospital', 'ctx_user', 'ctx_patient')) AS v(fn, scope, hospital, account, patient)
  LOOP
    shared := format('WHERE mine.user_id = %s AND theirs.user_id = p_user', f.account);
    def := pg_get_functiondef(f.fn);
    IF (length(def) - length(replace(def, shared, ''))) <> length(shared) THEN
      RAISE EXCEPTION '% does not have the expected conversation clause', f.fn;
    END IF;
    -- CREATE OR REPLACE keeps the owner and the grants.
    EXECUTE replace(def, shared, shared || format($clause$
                    AND (SELECT NOT c.with_patient
                             OR (%1$s = 'hospital' AND c.hospital_id = %2$s)
                             OR (%1$s = 'patient' AND c.patient_id = %3$s)
                           FROM public.conversations c WHERE c.id = theirs.conversation_id)$clause$,
      f.scope, f.hospital, f.patient));
  END LOOP;
END
$identity$;

DROP FUNCTION app_rls.care_thread_party(uuid, uuid, uuid);
DROP FUNCTION app_rls.care_team_member(uuid, uuid, uuid);

-- As before, and the text changes only while the conversation is open.
CREATE OR REPLACE FUNCTION public.messages_care_thread_guard()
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
  IF NEW.body IS DISTINCT FROM OLD.body AND NOT app_rls.care_thread_open(OLD.conversation_id) THEN
    RAISE EXCEPTION 'the text of a message is final once the conversation with the patient has closed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;

-- No files and no links. The base policies already ask for a message or a
-- conversation the caller sees.
CREATE POLICY message_attachments_care_thread_insert ON public.message_attachments AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    EXISTS (SELECT 1 FROM public.messages m
             WHERE m.id = message_id AND NOT app_rls.is_care_thread(m.conversation_id)));

CREATE POLICY message_attachments_care_thread_update ON public.message_attachments AS RESTRICTIVE
  FOR UPDATE USING (true) WITH CHECK (
    EXISTS (SELECT 1 FROM public.messages m
             WHERE m.id = message_id AND NOT app_rls.is_care_thread(m.conversation_id)));

CREATE POLICY conversation_shared_links_care_thread ON public.conversation_shared_links AS RESTRICTIVE
  FOR ALL USING (NOT app_rls.is_care_thread(conversation_id));

COMMIT;
