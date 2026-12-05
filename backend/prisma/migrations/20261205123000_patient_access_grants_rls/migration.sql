-- patient_access_grants: kept (owner decision D-08) and secured at the
-- database layer.
--
-- ADR-010 group 2 keeps the table for API §4.11 "access-grant
-- list/revoke/approve" on admin patient governance. No backend code reads or
-- writes it today (controlled-access.module.ts says so; only
-- test/schema-adr010.e2e-spec.ts touches it, as the owner) — the backend gap
-- is reported, no workflow is invented here. Until now any context, or none,
-- could read every grant (patient id + free-text reason) and write one.
--
-- The table has no hospital_id: a grant is about a patient. Its hospital
-- reach is therefore the patient's — the hospitals where the patient holds a
-- Hospital Medical Record, the same rule `app_rls.patient_writable` (lead,
-- 20261205100000) applies to the other patient-level tables.
--
--   read    system; a hospital that holds a record for the patient; the
--           grantee user (their own grants). Not platform (no PHI by
--           default), not the patient (no patient route — not invented here).
--   insert  system; a hospital holding the patient's record, recording ITSELF
--           as `granted_by`, live (not revoked), and never to the granter
--           (no self-grant — the exceptional-access rule
--           `approver_user_id <> requester_user_id`, mirrored).
--   update  system; a hospital holding the patient's record, and then only
--           to revoke: `revoked_at` / `revoked_by` (= the caller) may be set,
--           once; nothing else changes and a revocation is never undone.
--   delete  system only: a revoked grant is history (ADR-010 test "keeps a
--           revoked grant, because a past access needs explaining").
-- Expiry is already checked (`expires_after_granted`), as is revoker ⇔
-- revoked_at and the closed scope vocabulary. The extra rules bind the
-- RLS-bound runtime role only; the owner (migrations, fixtures) is exempt.
--
-- Rollback: DROP POLICY patient_access_grants_*; DISABLE ROW LEVEL SECURITY;
-- DROP TRIGGER patient_access_grants_revoke_only.

BEGIN;

ALTER TABLE public.patient_access_grants ENABLE ROW LEVEL SECURITY;

CREATE POLICY patient_access_grants_read ON public.patient_access_grants FOR SELECT USING (
     (SELECT app_rls.scope()) = 'system'
  OR ((SELECT app_rls.scope()) = 'hospital' AND app_rls.patient_writable(patient_id))
  OR grantee_user_id = (SELECT app_rls.current_user_id()));

CREATE POLICY patient_access_grants_insert ON public.patient_access_grants FOR INSERT WITH CHECK (
     (SELECT app_rls.scope()) = 'system'
  OR ((SELECT app_rls.scope()) = 'hospital'
      AND app_rls.patient_writable(patient_id)
      AND granted_by = (SELECT app_rls.current_user_id())
      AND grantee_user_id IS DISTINCT FROM granted_by
      AND revoked_at IS NULL AND revoked_by IS NULL));

CREATE POLICY patient_access_grants_update ON public.patient_access_grants FOR UPDATE
  USING (
       (SELECT app_rls.scope()) = 'system'
    OR ((SELECT app_rls.scope()) = 'hospital' AND app_rls.patient_writable(patient_id)))
  WITH CHECK (
       (SELECT app_rls.scope()) = 'system'
    OR ((SELECT app_rls.scope()) = 'hospital' AND app_rls.patient_writable(patient_id)
        AND revoked_by = (SELECT app_rls.current_user_id())));

CREATE POLICY patient_access_grants_delete ON public.patient_access_grants FOR DELETE
  USING ((SELECT app_rls.scope()) = 'system');

CREATE OR REPLACE FUNCTION public.patient_access_grants_revoke_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NOT row_security_active('public.patient_access_grants'::regclass)
     OR app_rls.scope() IS NOT DISTINCT FROM 'system' THEN
    RETURN NEW;
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'patient_access_grants: a revoked grant is final' USING ERRCODE = '42501';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.grantee_user_id IS DISTINCT FROM OLD.grantee_user_id
     OR NEW.grantee_role_id IS DISTINCT FROM OLD.grantee_role_id
     OR NEW.scope IS DISTINCT FROM OLD.scope OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.granted_by IS DISTINCT FROM OLD.granted_by OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'patient_access_grants: only a revocation may change a grant' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.patient_access_grants_revoke_only() FROM PUBLIC;

DROP TRIGGER IF EXISTS patient_access_grants_revoke_only ON public.patient_access_grants;
CREATE TRIGGER patient_access_grants_revoke_only
  BEFORE UPDATE ON public.patient_access_grants
  FOR EACH ROW EXECUTE FUNCTION public.patient_access_grants_revoke_only();

COMMIT;
