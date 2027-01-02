-- migration-risk: reviewed
-- risk: adds one column to conversations and fills it on evidence, narrows who reads and writes a conversation between colleagues; deletes no row. After it the application must be the version that sets the column
-- lock-impact: ACCESS EXCLUSIVE on conversations, conversation_participants, messages and files, for the catalogue change and one UPDATE of conversations (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback (clean and refused) and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- A conversation between colleagues belongs to one hospital, and only its
-- current staff take part (OD-12). Being listed as a participant was enough
-- before, and that list outlives the employment.
--
--  1. `conversations.staff_hospital_id`: the hospital whose staff the
--     conversation is between. Empty for a conversation with a patient, which
--     has its own rules (#203). A new conversation gets the caller's hospital;
--     it never changes afterwards.
--  2. Reading, writing, joining, attachments and flags of a conversation
--     between colleagues need a `hospital` context of that hospital AND a live
--     employment, affiliation or role there, looked up at that moment. An ended one closes everything at once; a new one at the
--     same hospital opens it again.
--  3. Existing rows: the hospital of the tagged patient's record; otherwise
--     the one where all participants worked when the conversation was opened, or
--     the one hospital that they have in common, unless one of them is known to
--     have worked at another hospital that day. Not where somebody who is no
--     longer listed wrote in it while working at another hospital only. A conversation with
--     no such answer stays without a hospital and nobody opens it:
--     docs/multi-hospital/DATA_MODEL_CHANGES.md says how to list and assign it.
--
-- Rollback: prisma/rollbacks/20261231100100_staff_conversation_hospital.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.conversations, public.conversation_participants, public.messages, public.files
  IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would fill only part of the rows.
SET LOCAL row_security = off;

-- ── 1. The hospital of a conversation between colleagues ─────────────────
ALTER TABLE public.conversations ADD COLUMN staff_hospital_id uuid;

-- Nothing happened in these conversations today: they keep their date.
ALTER TABLE public.conversations DISABLE TRIGGER conversations_set_updated_at;

WITH standing AS (
  SELECT d.user_id, e.hospital_id, e.started_at AS since, e.ended_at AS until
    FROM public.doctor_employments e JOIN public.doctors d ON d.id = e.doctor_id
  UNION ALL
  SELECT s.user_id, a.hospital_id, a.started_at, a.ended_at
    FROM public.hospital_staff_affiliations a JOIN public.staff_members s ON s.id = a.staff_id
  UNION ALL
  SELECT r.user_id, r.hospital_id, r.granted_at, r.revoked_at
    FROM public.hospital_role_assignments r
), shared AS (
  SELECT c.id, s.hospital_id,
         count(DISTINCT s.user_id) AS ever,
         count(DISTINCT s.user_id) FILTER (
           WHERE s.since <= c.created_at AND (s.until IS NULL OR s.until > c.created_at)) AS then_there,
         (SELECT count(*) FROM public.conversation_participants all_of WHERE all_of.conversation_id = c.id) AS people
    FROM public.conversations c
    JOIN public.conversation_participants cp ON cp.conversation_id = c.id
    JOIN standing s ON s.user_id = cp.user_id
   WHERE NOT c.with_patient AND c.patient_id IS NULL
   GROUP BY c.id, s.hospital_id
), answered AS (
  SELECT id,
         array_agg(hospital_id) FILTER (WHERE ever = people) AS common,
         COALESCE(array_agg(hospital_id) FILTER (WHERE then_there > 0), '{}') AS anyone_then,
         array_agg(hospital_id) FILTER (WHERE then_there = people) AS common_then
    FROM shared GROUP BY id
), found AS (
  SELECT id, hospital_id FROM public.conversations WHERE NOT with_patient AND hospital_id IS NOT NULL
  UNION ALL
  SELECT id, CASE WHEN cardinality(common_then) = 1 THEN common_then[1]
                  WHEN cardinality(common) = 1 AND common[1] = ALL (anyone_then) THEN common[1] END
    FROM answered
)
UPDATE public.conversations c SET staff_hospital_id = f.hospital_id
  FROM found f WHERE f.id = c.id AND f.hospital_id IS NOT NULL
   AND (c.hospital_id IS NOT NULL OR NOT EXISTS (
     SELECT 1 FROM public.messages m JOIN standing s ON s.user_id = m.author_id
      WHERE m.conversation_id = c.id
        AND NOT EXISTS (SELECT 1 FROM public.conversation_participants cp
                         WHERE cp.conversation_id = c.id AND cp.user_id = m.author_id)
        AND s.since <= m.sent_at AND (s.until IS NULL OR s.until > m.sent_at)
      GROUP BY m.id HAVING NOT bool_or(s.hospital_id = f.hospital_id)));
ALTER TABLE public.conversations ENABLE TRIGGER conversations_set_updated_at;

DO $report$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.conversations WHERE NOT with_patient AND staff_hospital_id IS NULL;
  IF n > 0 THEN
    RAISE WARNING '% conversation(s) between colleagues belong to no hospital on the evidence and are closed', n;
  END IF;
END
$report$;

ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_staff_hospital_id_fkey FOREIGN KEY (staff_hospital_id)
    REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT,
  ADD CONSTRAINT conversations_staff_hospital_check CHECK (
    staff_hospital_id IS NULL OR (NOT with_patient AND (hospital_id IS NULL OR hospital_id = staff_hospital_id)));
CREATE INDEX conversations_staff_hospital_idx ON public.conversations (staff_hospital_id)
  WHERE staff_hospital_id IS NOT NULL;
CREATE TRIGGER staffscope_conversations_trg BEFORE UPDATE OF staff_hospital_id ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('staff_hospital_id');

-- Nobody takes the seat of another: joining is an INSERT, with its own check.
CREATE TRIGGER partyscope_conversation_participants_trg
  BEFORE UPDATE OF conversation_id, user_id ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('conversation_id', 'user_id');

-- Whoever opens it, it has its hospital. The policies then check the value.
CREATE FUNCTION public.conversations_staff_hospital()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NOT NEW.with_patient AND NEW.staff_hospital_id IS NULL THEN
    NEW.staff_hospital_id := COALESCE(NEW.hospital_id,
      CASE WHEN app_rls.scope() = 'hospital' THEN app_rls.current_hospital_id() END);
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.conversations_staff_hospital() FROM PUBLIC;
CREATE TRIGGER conversations_a_staff_hospital BEFORE INSERT ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.conversations_staff_hospital();

-- ── 2. Who may open it ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app_rls.readable_threads_ctx(
  ctx_scope text, ctx_user uuid, ctx_hospital uuid, ctx_patient uuid, p_conversations uuid[])
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog ROWS 100 AS $fn$
DECLARE
  -- Looked up now, not taken from the context: the employment may have ended
  -- since the context was signed.
  v_staff boolean := COALESCE(ctx_scope = 'hospital'
    AND app_rls.current_staff_of_hospital_ctx(ctx_user, ctx_hospital), false);
BEGIN
  RETURN QUERY
    SELECT c.id
      FROM unnest(p_conversations) AS asked(id)
      JOIN public.conversations c ON c.id = asked.id
      JOIN public.conversation_participants cp ON cp.conversation_id = asked.id AND cp.user_id = ctx_user
     WHERE ((NOT c.with_patient AND v_staff AND c.staff_hospital_id = ctx_hospital)
         OR (c.with_patient AND ctx_scope = 'hospital' AND c.hospital_id = ctx_hospital
             AND c.patient_id IN (SELECT t.patient_id FROM app_rls_private.care_team t
                                   WHERE t.user_id = ctx_user AND t.hospital_id = ctx_hospital))
         OR (c.with_patient AND ctx_scope = 'patient' AND c.patient_id = ctx_patient
             AND EXISTS (SELECT 1 FROM public.patients p
                          WHERE p.id = ctx_patient AND p.user_id = ctx_user AND p.deleted_at IS NULL)));
END
$fn$;

-- Whether these are the caller's own values, as signed.
CREATE FUNCTION app_rls_private.context_is(ctx_scope text, ctx_user uuid, ctx_hospital uuid, ctx_patient uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT ctx_scope IS NOT NULL AND
    (ctx_scope, ctx_user, ctx_hospital, ctx_patient) IS NOT DISTINCT FROM
    (app_rls.scope(), app_rls.current_user_id(), app_rls.current_hospital_id(), app_rls.current_patient_id())
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.context_is(text, uuid, uuid, uuid) FROM PUBLIC;

-- All of the caller's own conversations that it may open. For the policy of
-- `conversation_participants`, which cannot read that table itself. It lists,
-- so it answers about the caller only, unlike the functions that are asked
-- about an id. A policy calls it once for a statement, not once for a row.
CREATE FUNCTION app_rls.my_threads_ctx(ctx_scope text, ctx_user uuid, ctx_hospital uuid, ctx_patient uuid)
RETURNS SETOF uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog ROWS 100 AS $fn$
BEGIN
  IF NOT app_rls_private.context_is(ctx_scope, ctx_user, ctx_hospital, ctx_patient) THEN RETURN; END IF;
  RETURN QUERY SELECT t.id FROM app_rls.readable_threads_ctx(ctx_scope, ctx_user, ctx_hospital, ctx_patient,
    ARRAY(SELECT cp.conversation_id FROM public.conversation_participants cp WHERE cp.user_id = ctx_user)) AS t(id);
END
$fn$;
REVOKE ALL ON FUNCTION app_rls.my_threads_ctx(text, uuid, uuid, uuid) FROM PUBLIC;

-- The caller's own participant row: false for a conversation between
-- colleagues of a hospital where the caller does not work now.
CREATE FUNCTION app_rls.staff_thread_here_ctx(ctx_scope text, ctx_user uuid, ctx_hospital uuid, p_conversation uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE((SELECT c.with_patient
                       OR (ctx_scope = 'hospital' AND c.staff_hospital_id = ctx_hospital
                           AND app_rls.current_staff_of_hospital_ctx(ctx_user, ctx_hospital))
                     FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;
REVOKE ALL ON FUNCTION app_rls.staff_thread_here_ctx(text, uuid, uuid, uuid) FROM PUBLIC;

-- Joining: both the one who adds and the one who is added work there now.
CREATE OR REPLACE FUNCTION app_rls.care_thread_admits(p_conversation uuid, p_user uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  c record;
BEGIN
  SELECT t.with_patient, t.patient_id, t.hospital_id, t.staff_hospital_id INTO c
    FROM public.conversations t WHERE t.id = p_conversation;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT c.with_patient THEN
    RETURN COALESCE(app_rls.scope() = 'system'
      OR (app_rls.scope() = 'hospital' AND c.staff_hospital_id = app_rls.current_hospital_id()
          AND app_rls.current_staff_of_hospital_ctx(app_rls.current_user_id(), c.staff_hospital_id)
          AND app_rls.current_staff_of_hospital_ctx(p_user, c.staff_hospital_id)), false);
  END IF;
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
    RAISE EXCEPTION 'only its own parties join a conversation: the patient and the care team, or current staff of its hospital'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;

-- A file sent in a conversation is read by those who may open the conversation.
CREATE FUNCTION app_rls.file_in_my_conversation_ctx(
  ctx_scope text, ctx_user uuid, ctx_hospital uuid, ctx_patient uuid, p_file uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM app_rls.readable_threads_ctx(ctx_scope, ctx_user, ctx_hospital, ctx_patient,
             ARRAY(SELECT m.conversation_id FROM public.message_attachments ma
                     JOIN public.messages m ON m.id = ma.message_id
                    WHERE ma.file_id = p_file)))
$fn$;
REVOKE ALL ON FUNCTION app_rls.file_in_my_conversation_ctx(text, uuid, uuid, uuid, uuid) FROM PUBLIC;
CREATE OR REPLACE FUNCTION app_rls.file_in_my_conversation(p_file uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT app_rls.file_in_my_conversation_ctx(app_rls.scope(), app_rls.current_user_id(),
    app_rls.current_hospital_id(), app_rls.current_patient_id(), p_file)
$fn$;

-- Not sent yet: its uploader's alone. Sent: the conversation decides, for the
-- uploader too.
CREATE FUNCTION app_rls.message_file_sent(p_file uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.message_attachments ma WHERE ma.file_id = p_file)
$fn$;
REVOKE ALL ON FUNCTION app_rls.message_file_sent(uuid) FROM PUBLIC;
CREATE FUNCTION app_rls.message_file_open_ctx(
  ctx_scope text, ctx_user uuid, ctx_hospital uuid, ctx_patient uuid, p_file uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT NOT app_rls.message_file_sent(p_file) OR
    app_rls.file_in_my_conversation_ctx(ctx_scope, ctx_user, ctx_hospital, ctx_patient, p_file)
$fn$;
REVOKE ALL ON FUNCTION app_rls.message_file_open_ctx(text, uuid, uuid, uuid, uuid) FROM PUBLIC;

DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT DISTINCT a.grantee::regrole
      FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.oid IN ('public.conversations'::regclass, 'public.messages'::regclass, 'public.files'::regclass)
       AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE')
       AND a.grantee <> 0 AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.my_threads_ctx(text, uuid, uuid, uuid), '
      'app_rls.staff_thread_here_ctx(text, uuid, uuid, uuid), '
      'app_rls.message_file_open_ctx(text, uuid, uuid, uuid, uuid), '
      'app_rls.file_in_my_conversation_ctx(text, uuid, uuid, uuid, uuid), app_rls.message_file_sent(uuid) TO %s', r);
  END LOOP;
END
$grant$;

-- ── 3. Policies ──────────────────────────────────────────────────────────
ALTER POLICY conversations_care_thread_read ON public.conversations
  USING (CASE
    WHEN (SELECT app_rls.scope()) IN ('system', 'platform') THEN true
    WHEN with_patient THEN id IN (
      SELECT t.id FROM app_rls.my_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id())) AS t(id))
    ELSE staff_hospital_id = (SELECT app_rls.current_hospital_id())
      AND (SELECT app_rls.scope()) = 'hospital'
      AND (SELECT app_rls.current_staff_of_hospital_ctx(
        (SELECT app_rls.current_user_id()), (SELECT app_rls.current_hospital_id())))
  END);
ALTER POLICY conversations_care_thread_insert ON public.conversations
  WITH CHECK (CASE
    WHEN (SELECT app_rls.scope()) = 'system' THEN true
    WHEN with_patient THEN (SELECT app_rls.scope()) IN ('hospital', 'patient')
    ELSE staff_hospital_id = (SELECT app_rls.current_hospital_id())
      AND (SELECT app_rls.scope()) = 'hospital'
      AND (SELECT app_rls.current_staff_of_hospital_ctx(
        (SELECT app_rls.current_user_id()), (SELECT app_rls.current_hospital_id())))
  END);
ALTER POLICY conversations_care_thread_update ON public.conversations
  USING ((SELECT app_rls.scope()) = 'system'
    OR EXISTS (
      SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()), ARRAY[id])));

ALTER POLICY conversation_participants_care_thread_read ON public.conversation_participants
  USING (CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'platform' THEN NOT app_rls.is_care_thread(conversation_id)
    ELSE conversation_id IN (
      SELECT t.id FROM app_rls.my_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id())) AS t(id))
      -- the first participant of a new conversation reads its own row back
      OR (user_id = (SELECT app_rls.current_user_id())
          AND app_rls.staff_thread_here_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                (SELECT app_rls.current_hospital_id()), conversation_id))
  END);
ALTER POLICY conversation_participants_care_thread_keep ON public.conversation_participants
  USING ((SELECT app_rls.scope()) = 'system'
    OR (NOT app_rls.is_care_thread(conversation_id) AND conversation_id IN (
      SELECT t.id FROM app_rls.my_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id())) AS t(id))));

-- `platform` reads the text of a conversation with a grant, never because the
-- account once took part in it.
ALTER POLICY messages_care_thread_read ON public.messages
  USING (CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'platform' THEN NOT app_rls.is_care_thread(conversation_id)
      AND app_rls.has_content_grant_ctx((SELECT app_rls.current_user_id()), conversation_id)
    ELSE conversation_id IN (
      SELECT t.id FROM app_rls.my_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id())) AS t(id))
  END);
ALTER POLICY messages_care_thread_open ON public.messages
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
    OR (app_rls.care_thread_open(conversation_id)
        AND (NOT app_rls.is_care_thread(conversation_id)
             OR (author_id = (SELECT app_rls.current_user_id()) AND kind = 'text'))
        AND EXISTS (
          SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
            (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()),
            ARRAY[conversation_id]))));

-- The same clause as before, with the whole context instead of the user alone.
DO $files$
DECLARE
  one constant text := 'app_rls.file_in_my_conversation_ctx(( SELECT app_rls.current_user_id() AS current_user_id), id)';
  all_of constant text := 'app_rls.file_in_my_conversation_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()), '
    '(SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()), id)';
  rule text;
BEGIN
  SELECT pg_get_expr(polqual, polrelid) INTO rule FROM pg_policy
   WHERE polrelid = 'public.files'::regclass AND polname = 'files_read';
  IF rule IS NULL OR position(one IN rule) = 0 THEN
    RAISE EXCEPTION 'files_read does not have the clause that this changes';
  END IF;
  EXECUTE format('ALTER POLICY files_read ON public.files USING (%s)', replace(rule, one, all_of));
END
$files$;
DROP FUNCTION app_rls.file_in_my_conversation_ctx(uuid, uuid);

CREATE POLICY files_message_attachment_read ON public.files AS RESTRICTIVE FOR SELECT USING (
  kind <> 'message_attachment' OR (SELECT app_rls.scope()) IN ('system', 'platform')
  OR app_rls.message_file_open_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
       (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()), id));
CREATE POLICY files_message_attachment_update ON public.files AS RESTRICTIVE FOR UPDATE USING (
  kind <> 'message_attachment' OR (SELECT app_rls.scope()) IN ('system', 'platform')
  OR app_rls.message_file_open_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
       (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()), id));
CREATE POLICY files_message_attachment_delete ON public.files AS RESTRICTIVE FOR DELETE USING (
  kind <> 'message_attachment' OR (SELECT app_rls.scope()) IN ('system', 'platform')
  OR app_rls.message_file_open_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
       (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id()), id));

-- A clinical file that a hospital holds is that hospital's (DR-03): who
-- uploaded it keeps it for as long as they work there.
CREATE POLICY files_clinical_own_hospital_read ON public.files AS RESTRICTIVE FOR SELECT USING (
  kind NOT IN ('patient_document', 'record_attachment', 'lab_attachment') OR hospital_id IS NULL
  OR (SELECT app_rls.scope()) IN ('system', 'platform') OR hospital_id = (SELECT app_rls.current_hospital_id()));
CREATE POLICY files_clinical_own_hospital_update ON public.files AS RESTRICTIVE FOR UPDATE USING (
  kind NOT IN ('patient_document', 'record_attachment', 'lab_attachment') OR hospital_id IS NULL
  OR (SELECT app_rls.scope()) IN ('system', 'platform') OR hospital_id = (SELECT app_rls.current_hospital_id()));
CREATE POLICY files_clinical_own_hospital_delete ON public.files AS RESTRICTIVE FOR DELETE USING (
  kind NOT IN ('patient_document', 'record_attachment', 'lab_attachment') OR hospital_id IS NULL
  OR (SELECT app_rls.scope()) IN ('system', 'platform') OR hospital_id = (SELECT app_rls.current_hospital_id()));

-- To send a file one must be able to read it: its id alone opens nothing.
CREATE POLICY message_attachments_own_file_insert ON public.message_attachments AS RESTRICTIVE FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM public.files f WHERE f.id = file_id));
CREATE POLICY message_attachments_own_file_update ON public.message_attachments AS RESTRICTIVE FOR UPDATE
  USING (true) WITH CHECK (EXISTS (SELECT 1 FROM public.files f WHERE f.id = file_id));

-- The names of the people in a conversation go with the conversation: the
-- exact clause of 20261231090500, changed for a conversation between colleagues.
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
    IF position(was IN def) = 0 THEN
      RAISE EXCEPTION '% does not have the clause that this changes', f.fn;
    END IF;
    EXECUTE replace(def, was, now);
  END LOOP;
END
$identity$;

-- Deployed by another role than the owner of the tables: the new functions are
-- the owner's all the same. Most of them run with the rights of their owner.
DO $owner$
DECLARE
  o regrole := (SELECT relowner::regrole FROM pg_class WHERE oid = 'public.conversations'::regclass);
  f text;
BEGIN
  IF o <> current_user::regrole THEN
    FOREACH f IN ARRAY ARRAY[
      'public.conversations_staff_hospital()',
      'app_rls_private.context_is(text, uuid, uuid, uuid)',
      'app_rls.my_threads_ctx(text, uuid, uuid, uuid)',
      'app_rls.staff_thread_here_ctx(text, uuid, uuid, uuid)',
      'app_rls.file_in_my_conversation_ctx(text, uuid, uuid, uuid, uuid)',
      'app_rls.message_file_sent(uuid)',
      'app_rls.message_file_open_ctx(text, uuid, uuid, uuid, uuid)']
    LOOP
      EXECUTE format('ALTER FUNCTION %s OWNER TO %s', f, o);
    END LOOP;
  END IF;
END
$owner$;

COMMIT;
