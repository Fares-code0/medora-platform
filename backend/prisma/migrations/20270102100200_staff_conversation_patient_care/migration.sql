-- migration-risk: reviewed
-- risk: changes one function and one policy; no row changes. A conversation between colleagues about a patient closes to a doctor whose care of that patient has ended, and to everybody in it while none of them treats the patient. No message is deleted
-- lock-impact: ACCESS EXCLUSIVE on conversations for a catalogue change (lock_timeout 5s); nothing is scanned
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback and re-apply (test/post-563-migrations.e2e-spec.ts)
--
-- Who may open a conversation between colleagues about a patient.
--
-- Working at its hospital was enough. Now somebody in it has to treat the
-- patient there today (`app_rls_private.care_team`, the rule of the
-- conversations with patients), and the reader is either
--   * a doctor who treats the patient, or
--   * a colleague who was asked in, such as a nurse or a consultant: somebody
--     whose own care of the patient did not end since they joined.
-- A doctor whose assignment ends leaves the second group as well as the first.
-- One who is asked in after their care has ended is a consultant like any other,
-- and so is one with an older assignment that names no hospital: it treats nobody.
--
-- Reading, writing, files, unread counts and the list all ask this function.
-- A conversation about no patient is as before.
--
-- Rollback: prisma/rollbacks/20270102100200_staff_conversation_patient_care.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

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
     WHERE ((NOT c.with_patient AND v_staff AND c.staff_hospital_id = ctx_hospital
             AND (c.patient_id IS NULL
                  OR c.patient_id IN (SELECT t.patient_id FROM app_rls_private.care_team t
                                       WHERE t.user_id = ctx_user AND t.hospital_id = ctx_hospital)
                  OR (EXISTS (SELECT 1 FROM public.conversation_participants other
                                JOIN app_rls_private.care_team t ON t.user_id = other.user_id
                               WHERE other.conversation_id = c.id
                                 AND t.patient_id = c.patient_id AND t.hospital_id = ctx_hospital)
                      AND NOT EXISTS (SELECT 1 FROM public.patient_doctor_assignments a
                                        JOIN public.doctors d ON d.id = a.doctor_id
                                       WHERE d.user_id = ctx_user AND a.patient_id = c.patient_id
                                         AND (a.hospital_id = ctx_hospital AND a.revoked_at IS NULL
                                              OR (a.hospital_id = ctx_hospital OR a.hospital_id IS NULL)
                                                 AND a.revoked_at >= cp.joined_at)))))
         OR (c.with_patient AND ctx_scope = 'hospital' AND c.hospital_id = ctx_hospital
             AND c.patient_id IN (SELECT t.patient_id FROM app_rls_private.care_team t
                                   WHERE t.user_id = ctx_user AND t.hospital_id = ctx_hospital))
         OR (c.with_patient AND ctx_scope = 'patient' AND c.patient_id = ctx_patient
             AND EXISTS (SELECT 1 FROM public.patients p
                          WHERE p.id = ctx_patient AND p.user_id = ctx_user AND p.deleted_at IS NULL)));
END
$fn$;

-- The conversation's own row names the patient and the topic.
ALTER POLICY conversations_care_thread_read ON public.conversations
  USING (CASE
    WHEN (SELECT app_rls.scope()) IN ('system', 'platform') THEN true
    WHEN with_patient OR patient_id IS NOT NULL THEN id IN (
      SELECT t.id FROM app_rls.my_threads_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
        (SELECT app_rls.current_hospital_id()), (SELECT app_rls.current_patient_id())) AS t(id))
    ELSE staff_hospital_id = (SELECT app_rls.current_hospital_id())
      AND (SELECT app_rls.scope()) = 'hospital'
      AND (SELECT app_rls.current_staff_of_hospital_ctx(
        (SELECT app_rls.current_user_id()), (SELECT app_rls.current_hospital_id())))
  END);

COMMIT;
