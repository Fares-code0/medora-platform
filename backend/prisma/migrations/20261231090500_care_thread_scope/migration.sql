-- migration-risk: reviewed
-- risk: no table, column, row, index or constraint is changed; two helper functions move out of the runtime role's reach, four function bodies are replaced with the same signatures, one policy is altered and three restrictive policies are added, all for conversations with a patient
-- lock-impact: short ACCESS EXCLUSIVE on conversations, messages and message_attachments for the policy changes, no scan; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback and re-apply, and the messaging e2e as the owner and as the restricted runtime role
--
-- #203, second part of 20261231060000: a conversation between a patient and a
-- care team member keeps these rules in the database too.
--
--   * It belongs to one hospital and one patient record: a party reads and
--     writes it only while acting for that hospital, or as that patient.
--   * A patient record that was removed has no care team.
--   * The text of a message is final once the conversation has closed.
--   * It carries no files.
--   * Platform administration reads no message in it, also with a content
--     grant (ADR-006), until the privacy owner and Security have decided.
--   * Who treats whom is answered inside the database only. The two functions
--     that take any account, patient and hospital move to `app_rls_private`,
--     which the runtime role cannot use; the two that take an account and a
--     conversation answer a party of that conversation only.
--
-- `system` scope is exempt, as in 20261231060000. Conversations between
-- colleagues are unchanged. No application version calls the moved functions.
--
-- Rollback: prisma/rollbacks/20261231090500_care_thread_scope.down.sql, before
-- the one of 20261231060000.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The care team rule of 20261231060000, and a patient record that still exists.
-- Called by the SECURITY DEFINER helpers below, so as the owner.
CREATE FUNCTION app_rls_private.care_team_member(p_user uuid, p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_patient IS NOT NULL AND p_hospital IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.patient_doctor_assignments a
      JOIN public.patients p ON p.id = a.patient_id
      JOIN public.doctors d ON d.id = a.doctor_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.roles r ON r.id = u.role_id
      JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
      JOIN public.hospitals h ON h.id = a.hospital_id
     WHERE a.patient_id = p_patient AND a.hospital_id = p_hospital AND a.revoked_at IS NULL
       AND p.deleted_at IS NULL
       AND d.user_id = p_user AND d.deleted_at IS NULL
       AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
       AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'doctor'
       AND e.ended_at IS NULL
       AND h.status = 'ACTIVE' AND h.deleted_at IS NULL)
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.care_team_member(uuid, uuid, uuid) FROM PUBLIC;

CREATE FUNCTION app_rls_private.care_thread_party(p_user uuid, p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.patients p
             WHERE p.id = p_patient AND p.user_id = p_user AND p.deleted_at IS NULL)
    OR app_rls_private.care_team_member(p_user, p_patient, p_hospital))
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.care_thread_party(uuid, uuid, uuid) FROM PUBLIC;

-- May the caller open a care thread about this patient at this hospital?
CREATE FUNCTION app_rls.may_open_care_thread(p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT app_rls_private.care_thread_party(app_rls.current_user_id(), p_patient, p_hospital)
$fn$;
REVOKE ALL ON FUNCTION app_rls.may_open_care_thread(uuid, uuid) FROM PUBLIC;

-- The grant rule of 20261231060000: every role that may write the messaging
-- tables evaluates these policies.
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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.may_open_care_thread(uuid, uuid) TO %s', r);
  END LOOP;
END
$grant$;

ALTER POLICY conversations_care_thread_insert ON public.conversations
  WITH CHECK (CASE
    WHEN (SELECT app_rls.scope()) = 'system' THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE app_rls.may_open_care_thread(patient_id, hospital_id)
  END);

-- As before, with the private party rule, and asked by a party of the thread.
CREATE OR REPLACE FUNCTION app_rls.care_thread_admits(p_conversation uuid, p_user uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE((
    SELECT NOT c.with_patient OR (
           (app_rls.scope() IS NOT DISTINCT FROM 'system'
            OR app_rls_private.care_thread_party(app_rls.current_user_id(), c.patient_id, c.hospital_id))
       AND app_rls_private.care_thread_party(p_user, c.patient_id, c.hospital_id)
       AND NOT EXISTS (
             SELECT 1 FROM public.conversation_participants cp
              WHERE cp.conversation_id = c.id AND cp.user_id <> p_user
                AND EXISTS (SELECT 1 FROM public.patients p WHERE p.id = c.patient_id AND p.user_id = cp.user_id)
                  = EXISTS (SELECT 1 FROM public.patients p WHERE p.id = c.patient_id AND p.user_id = p_user)))
      FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;

-- As before, with the private care team rule.
CREATE OR REPLACE FUNCTION app_rls.care_thread_open(p_conversation uuid)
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
                      AND app_rls_private.care_team_member(cp.user_id, c.patient_id, c.hospital_id)
                      AND app_rls.user_holds_permission(cp.user_id, 'messages.send')))
      FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;

-- In a care thread the participant is the caller, acting for its hospital or as
-- its patient. The signature is checked once, then the settings are read.
CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant_ctx(ctx_user uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversation_participants cp
      JOIN public.conversations c ON c.id = cp.conversation_id
     WHERE cp.conversation_id = p_conversation AND cp.user_id = ctx_user
       AND (NOT c.with_patient OR (
              app_rls.context_ok()
              AND ctx_user = app_rls.setting_uuid('app.user_id')
              AND CASE current_setting('app.scope', true)
                WHEN 'hospital' THEN c.hospital_id = app_rls.setting_uuid('app.hospital_id')
                WHEN 'patient'  THEN c.patient_id  = app_rls.setting_uuid('app.patient_id')
                ELSE false
              END
              AND app_rls_private.care_thread_party(ctx_user, c.patient_id, c.hospital_id))))
$fn$;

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

CREATE POLICY messages_care_thread_no_platform ON public.messages AS RESTRICTIVE
  FOR SELECT USING (
    (SELECT app_rls.scope()) IS DISTINCT FROM 'platform' OR NOT app_rls.is_care_thread(conversation_id));

-- The base policy already asks for a message the caller sees.
CREATE POLICY message_attachments_care_thread_insert ON public.message_attachments AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR EXISTS (SELECT 1 FROM public.messages m
                WHERE m.id = message_id AND NOT app_rls.is_care_thread(m.conversation_id)));

CREATE POLICY message_attachments_care_thread_update ON public.message_attachments AS RESTRICTIVE
  FOR UPDATE USING (true) WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR EXISTS (SELECT 1 FROM public.messages m
                WHERE m.id = message_id AND NOT app_rls.is_care_thread(m.conversation_id)));

COMMIT;
