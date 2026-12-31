-- Rollback of 20261231090500_care_thread_scope (#203).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- It puts back the functions and the policies of 20261231060000 and changes no
-- row. Run it BEFORE the rollback of 20261231060000. The application keeps the
-- rules of this migration on its own; the database then no longer does.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS conversation_shared_links_care_thread ON public.conversation_shared_links;
DROP POLICY IF EXISTS message_attachments_care_thread_update ON public.message_attachments;
DROP POLICY IF EXISTS message_attachments_care_thread_insert ON public.message_attachments;
DROP POLICY IF EXISTS message_flags_care_thread ON public.message_flags;
DROP POLICY IF EXISTS messages_care_thread_update ON public.messages;
DROP POLICY IF EXISTS messages_care_thread_read ON public.messages;
DROP POLICY IF EXISTS conversation_participants_care_thread_update ON public.conversation_participants;
DROP POLICY IF EXISTS conversation_participants_care_thread_read ON public.conversation_participants;
DROP POLICY IF EXISTS conversations_care_thread_update ON public.conversations;
DROP TRIGGER IF EXISTS conversation_participants_a_care_thread_joined ON public.conversation_participants;
DROP TRIGGER IF EXISTS conversations_a_care_thread_opened ON public.conversations;
DROP FUNCTION IF EXISTS public.conversation_participants_care_thread_joined();
DROP FUNCTION IF EXISTS public.conversations_care_thread_opened();

CREATE OR REPLACE FUNCTION app_rls.care_team_member(p_user uuid, p_patient uuid, p_hospital uuid)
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

CREATE OR REPLACE FUNCTION app_rls.care_thread_party(p_user uuid, p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.patients p
             WHERE p.id = p_patient AND p.user_id = p_user AND p.deleted_at IS NULL)
    OR app_rls.care_team_member(p_user, p_patient, p_hospital))
$fn$;
REVOKE ALL ON FUNCTION app_rls.care_thread_party(uuid, uuid, uuid) FROM PUBLIC;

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
      'app_rls.care_thread_party(uuid, uuid, uuid) TO %s', r);
  END LOOP;
END
$grant$;

ALTER POLICY conversations_care_thread_read ON public.conversations
  USING (CASE
    WHEN (SELECT app_rls.scope()) IN ('system', 'platform') THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE app_rls.is_conversation_participant_ctx((SELECT app_rls.current_user_id()), id)
  END);

ALTER POLICY conversations_care_thread_insert ON public.conversations
  WITH CHECK (CASE
    WHEN (SELECT app_rls.scope()) = 'system' THEN true
    WHEN NOT with_patient THEN (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    ELSE app_rls.care_thread_party((SELECT app_rls.current_user_id()), patient_id, hospital_id)
  END);

CREATE OR REPLACE FUNCTION app_rls.care_thread_admits(p_conversation uuid, p_user uuid)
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
                      AND app_rls.care_team_member(cp.user_id, c.patient_id, c.hospital_id)
                      AND app_rls.user_holds_permission(cp.user_id, 'messages.send')))
      FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;

CREATE OR REPLACE FUNCTION app_rls.is_conversation_participant_ctx(ctx_user uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.conversation_participants cp
      JOIN public.conversations c ON c.id = cp.conversation_id
     WHERE cp.conversation_id = p_conversation AND cp.user_id = ctx_user
       AND (NOT c.with_patient OR app_rls.care_thread_party(ctx_user, c.patient_id, c.hospital_id)))
$fn$;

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
  RETURN NEW;
END
$fn$;

ALTER POLICY messages_care_thread_open ON public.messages
  WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR (app_rls.care_thread_open(conversation_id)
        AND (NOT app_rls.is_care_thread(conversation_id)
             OR (author_id = (SELECT app_rls.current_user_id()) AND kind = 'text'))));

CREATE POLICY conversation_participants_care_thread ON public.conversation_participants AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system' OR app_rls.care_thread_admits(conversation_id, user_id));

-- The exact clause of the migration, taken out again.
DO $identity$
DECLARE
  f record;
  added text;
  def text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('app_rls.identity_user_visible(uuid)'::regprocedure,
       'app_rls.scope()', 'app_rls.current_hospital_id()', 'app_rls.current_patient_id()'),
      ('app_rls.identity_user_visible_ctx(text, uuid, uuid, uuid, uuid)'::regprocedure,
       'ctx_scope', 'ctx_hospital', 'ctx_patient')) AS v(fn, scope, hospital, patient)
  LOOP
    added := format($clause$
                    AND EXISTS (SELECT 1 FROM public.conversations c
                                 WHERE c.id = mine.conversation_id
                                   AND (NOT c.with_patient
                                     OR (%1$s = 'hospital' AND c.hospital_id = %2$s)
                                     OR (%1$s = 'patient' AND c.patient_id = %3$s)))$clause$,
      f.scope, f.hospital, f.patient);
    def := pg_get_functiondef(f.fn);
    IF position(added IN def) = 0 THEN
      RAISE EXCEPTION '% does not have the clause of 20261231090500', f.fn;
    END IF;
    EXECUTE replace(def, added, '');
  END LOOP;
END
$identity$;

DROP FUNCTION IF EXISTS app_rls.message_in_care_thread(uuid);
DROP FUNCTION IF EXISTS app_rls.may_open_care_thread(uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.readable_threads_ctx(text, uuid, uuid, uuid, uuid[]);
DROP VIEW IF EXISTS app_rls_private.care_team;

COMMIT;
