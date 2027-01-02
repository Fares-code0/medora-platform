-- Rollback of 20270102100200_staff_conversation_patient_care.
--
-- NOT a migration: Prisma never reads this folder (see
-- docs/multi-hospital/DATABASE_ROLES.md §5). Roll back the application first.
--
-- No row is lost. Afterwards working at the hospital opens a conversation about
-- a patient again, also to a doctor whose care of that patient has ended: the
-- privacy owner has to agree before this runs.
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
     WHERE ((NOT c.with_patient AND v_staff AND c.staff_hospital_id = ctx_hospital)
         OR (c.with_patient AND ctx_scope = 'hospital' AND c.hospital_id = ctx_hospital
             AND c.patient_id IN (SELECT t.patient_id FROM app_rls_private.care_team t
                                   WHERE t.user_id = ctx_user AND t.hospital_id = ctx_hospital))
         OR (c.with_patient AND ctx_scope = 'patient' AND c.patient_id = ctx_patient
             AND EXISTS (SELECT 1 FROM public.patients p
                          WHERE p.id = ctx_patient AND p.user_id = ctx_user AND p.deleted_at IS NULL)));
END
$fn$;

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

COMMIT;
