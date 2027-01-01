-- Rollback of 20261231100100_staff_conversation_hospital (OD-12).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Roll back the application first, and run this BEFORE the rollback of
-- 20261231100000. Afterwards being a participant opens a conversation between
-- colleagues again, whoever the account works for. So it REFUSES while a
-- participant does not work at the hospital of the conversation now, or the
-- conversation has no hospital. Note those conversations down and decide with
-- the privacy owner before you go on. No message is ever deleted; the hospital
-- of a conversation is lost, and applying the migration again works it out from
-- the evidence that is left.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check, so that nothing changes after it.
LOCK TABLE public.conversations, public.conversation_participants, public.messages, public.files
  IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(DISTINCT c.id) INTO n
    FROM public.conversations c
    LEFT JOIN public.conversation_participants cp ON cp.conversation_id = c.id
   WHERE NOT c.with_patient
     AND (c.staff_hospital_id IS NULL
          OR (cp.user_id IS NOT NULL
              AND NOT app_rls.current_staff_of_hospital_ctx(cp.user_id, c.staff_hospital_id)));
  IF n > 0 THEN
    RAISE EXCEPTION '% conversation(s) between colleagues would open again to an account that does not work there', n
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY IF EXISTS message_attachments_own_file_update ON public.message_attachments;
DROP POLICY IF EXISTS message_attachments_own_file_insert ON public.message_attachments;
DROP POLICY IF EXISTS files_clinical_own_hospital_delete ON public.files;
DROP POLICY IF EXISTS files_clinical_own_hospital_update ON public.files;
DROP POLICY IF EXISTS files_clinical_own_hospital_read ON public.files;
DROP POLICY IF EXISTS files_message_attachment_delete ON public.files;
DROP POLICY IF EXISTS files_message_attachment_update ON public.files;
DROP POLICY IF EXISTS files_message_attachment_read ON public.files;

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

ALTER POLICY conversations_care_thread_update ON public.conversations
  USING (
    (SELECT app_rls.scope()) = 'system' OR NOT with_patient
    OR EXISTS (
      SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
        ARRAY[id])));

ALTER POLICY conversation_participants_care_thread_read ON public.conversation_participants
  USING (
    (SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id())
    OR CASE WHEN (SELECT app_rls.scope()) = 'platform' THEN NOT app_rls.is_care_thread(conversation_id)
            ELSE EXISTS (
              SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
                ARRAY[conversation_id])) END);

ALTER POLICY conversation_participants_care_thread_keep ON public.conversation_participants
  USING ((SELECT app_rls.scope()) = 'system' OR NOT app_rls.is_care_thread(conversation_id));

ALTER POLICY messages_care_thread_read ON public.messages
  USING (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN NOT app_rls.is_care_thread(conversation_id)
      ELSE conversation_id IN (
        SELECT t.id FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
          (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
          ARRAY(SELECT cp.conversation_id FROM public.conversation_participants cp
                 WHERE cp.user_id = (SELECT app_rls.current_user_id()))) AS t(id))
    END);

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

CREATE OR REPLACE FUNCTION app_rls.readable_threads_ctx(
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

CREATE OR REPLACE FUNCTION public.conversation_participants_care_thread_joined()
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

CREATE OR REPLACE FUNCTION app_rls.file_in_my_conversation(p_file uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT app_rls.current_user_id() IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.message_attachments ma
      JOIN public.messages m ON m.id = ma.message_id
      JOIN public.conversation_participants cp ON cp.conversation_id = m.conversation_id
     WHERE ma.file_id = p_file AND cp.user_id = app_rls.current_user_id())
$fn$;

CREATE FUNCTION app_rls.file_in_my_conversation_ctx(ctx_user uuid, p_file uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.message_attachments ma
      JOIN public.messages m ON m.id = ma.message_id
      JOIN public.conversation_participants cp ON cp.conversation_id = m.conversation_id
     WHERE ma.file_id = p_file AND cp.user_id = ctx_user)
$fn$;
REVOKE ALL ON FUNCTION app_rls.file_in_my_conversation_ctx(uuid, uuid) FROM PUBLIC;
DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT DISTINCT a.grantee::regrole FROM pg_proc p, LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.file_in_my_conversation(uuid)'::regprocedure
       AND a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.file_in_my_conversation_ctx(uuid, uuid) TO %s', r);
  END LOOP;
END
$grant$;
DO $files$
DECLARE
  one constant text := 'app_rls.file_in_my_conversation_ctx(( SELECT app_rls.current_user_id() AS current_user_id), id)';
  all_of constant text := 'app_rls.file_in_my_conversation_ctx(( SELECT app_rls.scope() AS scope), ( SELECT app_rls.current_user_id() AS current_user_id), '
    '( SELECT app_rls.current_hospital_id() AS current_hospital_id), ( SELECT app_rls.current_patient_id() AS current_patient_id), id)';
  rule text;
BEGIN
  SELECT pg_get_expr(polqual, polrelid) INTO rule FROM pg_policy
   WHERE polrelid = 'public.files'::regclass AND polname = 'files_read';
  IF rule IS NULL OR position(all_of IN rule) = 0 THEN
    RAISE EXCEPTION 'files_read does not have the clause that this changes';
  END IF;
  EXECUTE format('ALTER POLICY files_read ON public.files USING (%s)', replace(rule, all_of, one));
END
$files$;

-- The clause of 20261231090500 again.
DO $identity$
DECLARE
  f record;
  was text;
  now text;
  def text;
BEGIN
  FOR f IN
    SELECT * FROM (VALUES
      ('app_rls.identity_user_visible(uuid)'::regprocedure, 'app_rls.scope()', 'app_rls.current_hospital_id()'),
      ('app_rls.identity_user_visible_ctx(text, uuid, uuid, uuid, uuid)'::regprocedure, 'ctx_scope', 'ctx_hospital')
    ) AS v(fn, scope, hospital)
  LOOP
    was := format($clause$(SELECT NOT c.with_patient
                             OR (%1$s = 'hospital' AND c.hospital_id = %2$s)$clause$, f.scope, f.hospital);
    now := format($clause$(SELECT (%1$s = 'hospital' AND %2$s =
                                 CASE WHEN c.with_patient THEN c.hospital_id ELSE c.staff_hospital_id END)$clause$,
      f.scope, f.hospital);
    def := pg_get_functiondef(f.fn);
    IF position(now IN def) = 0 THEN
      RAISE EXCEPTION '% does not have the clause that this changes', f.fn;
    END IF;
    EXECUTE replace(def, now, was);
  END LOOP;
END
$identity$;

DROP FUNCTION IF EXISTS app_rls.message_file_open_ctx(text, uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.file_in_my_conversation_ctx(text, uuid, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.message_file_sent(uuid);
DROP FUNCTION IF EXISTS app_rls.staff_thread_here_ctx(text, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.my_threads_ctx(text, uuid, uuid, uuid);
DROP FUNCTION IF EXISTS app_rls_private.context_is(text, uuid, uuid, uuid);
DROP TRIGGER IF EXISTS partyscope_conversation_participants_trg ON public.conversation_participants;
DROP TRIGGER IF EXISTS conversations_a_staff_hospital ON public.conversations;
DROP FUNCTION IF EXISTS public.conversations_staff_hospital();
DROP TRIGGER IF EXISTS staffscope_conversations_trg ON public.conversations;
ALTER TABLE public.conversations DROP COLUMN IF EXISTS staff_hospital_id;

-- Run by another role than the owner of the tables: the old function is the
-- owner's all the same.
DO $owner$
DECLARE
  o regrole := (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.conversations'::regclass);
BEGIN
  IF o <> current_user::regrole THEN
    EXECUTE format('ALTER FUNCTION app_rls.file_in_my_conversation_ctx(uuid, uuid) OWNER TO %s', o);
  END IF;
END
$owner$;

COMMIT;
