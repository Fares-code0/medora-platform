-- migration-risk: reviewed
-- risk: adds one read-only function; no table, policy or row changes
-- lock-impact: none on tables (catalogue only)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback and re-apply; same answers as the query it replaces (test/rls-hospital-isolation.e2e-spec.ts)
--
-- The two numbers of the foreground poll (API §10.4, #576): the caller's unread
-- notices and unread messages.
--
-- The same rows as before, decided once per statement instead of once per
-- policy and row. It takes nothing from the application on trust:
--
--  1. It runs as its owner, so no policy filters what it reads, and it applies
--     the rules itself: a notice without a hospital, or of the hospital of the
--     context where the caller works now, or the patient's own; a message of a
--     conversation that `app_rls.readable_threads_ctx` lets the caller open.
--  2. Who asks, for which hospital, comes from the signed context. The argument
--     is only compared with it: for anybody else there is no answer.
--  3. The employment is looked up now, not taken from the context.
--
-- No row back (no context, `system`, `platform`, somebody else) means: count
-- under the policies, as before.
--
-- Rollback: prisma/rollbacks/20261231110000_badge_counts_signed.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION app_rls.my_badge_counts(p_user uuid)
RETURNS TABLE (notifications integer, messages integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog ROWS 1 AS $fn$
DECLARE
  v_scope text;
  v_user uuid;
  v_hospital uuid;
  v_patient uuid;
  -- Hospital context: works there now. Patient context: the record is theirs.
  v_in_force boolean;
BEGIN
  -- One check of the signature, not one for each of the four values.
  IF NOT COALESCE(app_rls.context_ok(), false) THEN RETURN; END IF;
  v_scope := current_setting('app.scope', true);
  v_user := app_rls.setting_uuid('app.user_id');
  IF v_user IS NULL OR p_user IS DISTINCT FROM v_user THEN RETURN; END IF;

  IF v_scope = 'hospital' THEN
    v_hospital := app_rls.setting_uuid('app.hospital_id');
    v_in_force := app_rls.current_staff_of_hospital_ctx(v_user, v_hospital);
  ELSIF v_scope = 'patient' THEN
    v_patient := app_rls.setting_uuid('app.patient_id');
    v_in_force := EXISTS (SELECT 1 FROM public.patients p WHERE p.id = v_patient AND p.user_id = v_user);
  ELSE
    RETURN;
  END IF;

  RETURN QUERY SELECT
    (SELECT count(*) FROM public.notifications n
      WHERE n.recipient_id = v_user AND n.read_at IS NULL AND NOT n.archived
        AND (n.hospital_id IS NULL
             OR (v_in_force AND (n.hospital_id = v_hospital OR n.patient_id = v_patient))
             -- Left the hospital, and is its patient.
             OR (n.hospital_id = v_hospital AND n.patient_id IN (
                   SELECT p.id FROM public.patients p WHERE p.user_id = v_user))))::integer,
    (SELECT COALESCE(sum(cp.unread_count), 0) FROM public.conversation_participants cp
      WHERE cp.user_id = v_user AND NOT cp.archived AND cp.unread_count > 0
        AND cp.conversation_id IN (
              SELECT t.id FROM app_rls.readable_threads_ctx(v_scope, v_user, v_hospital, v_patient,
                ARRAY(SELECT mine.conversation_id FROM public.conversation_participants mine
                       WHERE mine.user_id = v_user AND NOT mine.archived AND mine.unread_count > 0)) AS t(id)))::integer;
END
$fn$;
REVOKE ALL ON FUNCTION app_rls.my_badge_counts(uuid) FROM PUBLIC;

-- Those who read both tables today; a role created later gets it from
-- prisma/roles/provision-runtime-role.sql.
DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT a.grantee::regrole
      FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.oid IN ('public.notifications'::regclass, 'public.conversation_participants'::regclass)
       AND a.privilege_type = 'SELECT' AND a.grantee <> 0 AND a.grantee <> c.relowner
     GROUP BY a.grantee HAVING count(DISTINCT c.oid) = 2
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.my_badge_counts(uuid) TO %s', r);
  END LOOP;
END
$grant$;

COMMIT;
