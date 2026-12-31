-- migration-risk: reviewed
-- risk: adds a column with a constant default (no rewrite), one CHECK added NOT VALID and then validated, four functions, one trigger and restrictive policies; replaces the bodies of app_rls.is_conversation_participant and its _ctx form
-- lock-impact: short ACCESS EXCLUSIVE on conversations, conversation_participants and messages for the catalog changes; VALIDATE takes SHARE UPDATE EXCLUSIVE on conversations; lock_timeout 5s
-- rehearsal: disposable PostgreSQL on port 5433: fresh install, seed, rollback and re-apply, messaging and care-conversation e2e as the restricted runtime role
--
-- #203: conversations between a patient and their care team (ADR-061 item 39).
--
--   * conversations.with_patient marks a thread the patient takes part in.
--     patient_id alone does not say that: it is also the subject of a thread
--     between colleagues. Existing rows are all false, which is what they are.
--   * Care team: a doctor with a live row in patient_doctor_assignments for the
--     patient, made under an employment that is still active, at an active
--     hospital, verified and in practice, with an active account. Nothing else
--     makes a care team member (ADR-054 O5: employment alone does not).
--   * Such a thread has two parties: the patient whose record it is about and
--     the care team member. A party whose link or relationship ended is no
--     longer a participant as far as Row-Level Security is concerned.
--   * No message is added once either side has gone.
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
ALTER TABLE public.conversations VALIDATE CONSTRAINT conversations_with_patient_scope_check;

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
-- ConversationRepository.careTeam is the same rule in Prisma; a test compares them.
CREATE FUNCTION app_rls.care_team_member(p_user uuid, p_patient uuid, p_hospital uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_patient IS NOT NULL AND p_hospital IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.patient_doctor_assignments a
      JOIN public.doctors d ON d.id = a.doctor_id
      JOIN public.users u ON u.id = d.user_id
      JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
      JOIN public.hospitals h ON h.id = a.hospital_id
     WHERE a.patient_id = p_patient AND a.hospital_id = p_hospital AND a.revoked_at IS NULL
       AND d.user_id = p_user AND d.deleted_at IS NULL
       AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
       AND u.status = 'active' AND u.deleted_at IS NULL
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

-- May p_user be added to this thread?
CREATE FUNCTION app_rls.care_thread_admits(p_conversation uuid, p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT COALESCE((
    SELECT NOT c.with_patient OR app_rls.care_thread_party(p_user, c.patient_id, c.hospital_id)
      FROM public.conversations c WHERE c.id = p_conversation), false)
$fn$;
REVOKE ALL ON FUNCTION app_rls.care_thread_admits(uuid, uuid) FROM PUBLIC;

-- May a message be added? A care thread needs both of its parties still there.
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
                      AND app_rls.care_team_member(cp.user_id, c.patient_id, c.hospital_id)))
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
      'app_rls.care_thread_open(uuid) TO %s', r);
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

CREATE POLICY messages_care_thread_open ON public.messages AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system' OR app_rls.care_thread_open(conversation_id));

COMMIT;
