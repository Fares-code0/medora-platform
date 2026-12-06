-- Remaining Row-Level Security (owner decision D9, ADR-053).
--
-- Eight tables that hold tenant, identity or platform-operations data had no
-- RLS (PR #181 gap list; RLS_DESIGN.md Appendix A). Each gets the narrowest
-- policy its existing callers need — verified against every call site —
-- plus the `signed_tenant_context` restrictive policy every RLS table
-- carries (app_rls_private.ensure_signed_context_policies()).
--
-- | Table | Read | Write |
-- |---|---|---|
-- | job_dead_letters, job_schedule_leases | system | system |
-- | platform_integrations (encrypted credentials) | system, platform | system, platform |
-- | platform_settings | any established context | system, platform |
-- | admin_profiles | system, platform, own row | system, platform |
-- | doctor_verification_documents | system, platform, the doctor's own | system, platform, the doctor's own |
-- | doctors | any established context | INSERT/DELETE system, platform; UPDATE also own row (see below) |
-- | staff_members | any established context | system, platform |
--
-- "Any established context" = a verified scope or a verified user id
-- (`(SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id())
-- IS NOT NULL`), the rule `roles_read` / `permissions_read` already use:
-- doctors and staff are a cross-hospital directory (a patient books any
-- hospital's doctor; a Hospital Admin affiliates a staff member from the
-- shared pool), so a hospital filter on READ needs an owner decision
-- (ADR-053, Blocked); writes are confined now. No context, or a forged one
-- (every getter is NULL unless the signature verifies), sees nothing.
--
-- Background work: the job stores and the platform-settings readers that run
-- outside a request now use an explicit, signed `system` scope
-- (`runAsSystem`), never "no context".

BEGIN;

-- The doctor a row belongs to is the caller's own (definer: reads doctors
-- unfiltered; context arrives as an argument).
CREATE OR REPLACE FUNCTION app_rls.own_doctor_ctx(ctx_user uuid, p_doctor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND p_doctor IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.doctors d WHERE d.id = p_doctor AND d.user_id = ctx_user)
$fn$;
REVOKE ALL ON FUNCTION app_rls.own_doctor_ctx(uuid, uuid) FROM PUBLIC;

DO $grant_existing$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> 0
       AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.own_doctor_ctx(uuid, uuid) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

ALTER TABLE public.job_dead_letters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_schedule_leases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_integrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_verification_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_members ENABLE ROW LEVEL SECURITY;

-- ── Platform operations: system only ─────────────────────────────────────
DROP POLICY IF EXISTS job_dead_letters_system ON public.job_dead_letters;
CREATE POLICY job_dead_letters_system ON public.job_dead_letters FOR ALL
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');
DROP POLICY IF EXISTS job_schedule_leases_system ON public.job_schedule_leases;
CREATE POLICY job_schedule_leases_system ON public.job_schedule_leases FOR ALL
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');

-- ── Platform configuration ───────────────────────────────────────────────
DROP POLICY IF EXISTS platform_integrations_platform ON public.platform_integrations;
CREATE POLICY platform_integrations_platform ON public.platform_integrations FOR ALL
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));

DROP POLICY IF EXISTS platform_settings_read ON public.platform_settings;
CREATE POLICY platform_settings_read ON public.platform_settings FOR SELECT
  USING ((SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
DROP POLICY IF EXISTS platform_settings_insert ON public.platform_settings;
CREATE POLICY platform_settings_insert ON public.platform_settings FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
DROP POLICY IF EXISTS platform_settings_update ON public.platform_settings;
CREATE POLICY platform_settings_update ON public.platform_settings FOR UPDATE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
DROP POLICY IF EXISTS platform_settings_delete ON public.platform_settings;
CREATE POLICY platform_settings_delete ON public.platform_settings FOR DELETE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'));

-- ── Identity profiles ────────────────────────────────────────────────────
DROP POLICY IF EXISTS admin_profiles_read ON public.admin_profiles;
CREATE POLICY admin_profiles_read ON public.admin_profiles FOR SELECT
  USING ((SELECT app_rls.scope()) IN ('system', 'platform') OR user_id = (SELECT app_rls.current_user_id()));
DROP POLICY IF EXISTS admin_profiles_insert ON public.admin_profiles;
CREATE POLICY admin_profiles_insert ON public.admin_profiles FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
DROP POLICY IF EXISTS admin_profiles_update ON public.admin_profiles;
CREATE POLICY admin_profiles_update ON public.admin_profiles FOR UPDATE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
DROP POLICY IF EXISTS admin_profiles_delete ON public.admin_profiles;
CREATE POLICY admin_profiles_delete ON public.admin_profiles FOR DELETE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'));

DROP POLICY IF EXISTS doctor_verification_documents_access ON public.doctor_verification_documents;
CREATE POLICY doctor_verification_documents_access ON public.doctor_verification_documents FOR ALL
  USING ((SELECT app_rls.scope()) IN ('system', 'platform')
         OR app_rls.own_doctor_ctx((SELECT app_rls.current_user_id()), doctor_id))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform')
              OR app_rls.own_doctor_ctx((SELECT app_rls.current_user_id()), doctor_id));

DROP POLICY IF EXISTS doctors_read ON public.doctors;
CREATE POLICY doctors_read ON public.doctors FOR SELECT
  USING ((SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
DROP POLICY IF EXISTS doctors_insert ON public.doctors;
CREATE POLICY doctors_insert ON public.doctors FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
-- UPDATE's USING is the read rule on purpose: `SELECT … FROM doctors …
-- FOR NO KEY UPDATE` (the schedule lock taken by booking, reassignment and
-- time-off in any scope) needs a row to pass the UPDATE policy's USING, and
-- a narrower one would make that lock silently skip the row. What may be
-- WRITTEN is the WITH CHECK: system/platform, or the caller's own row — the
-- row as it was (own_doctor_ctx reads the statement's snapshot, i.e. before
-- this update) and as it will be, so `user_id` cannot be re-pointed.
DROP POLICY IF EXISTS doctors_update ON public.doctors;
CREATE POLICY doctors_update ON public.doctors FOR UPDATE
  USING ((SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL)
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform')
              OR (user_id = (SELECT app_rls.current_user_id())
                  AND app_rls.own_doctor_ctx((SELECT app_rls.current_user_id()), id)));
DROP POLICY IF EXISTS doctors_delete ON public.doctors;
CREATE POLICY doctors_delete ON public.doctors FOR DELETE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'));

DROP POLICY IF EXISTS staff_members_read ON public.staff_members;
CREATE POLICY staff_members_read ON public.staff_members FOR SELECT
  USING ((SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
DROP POLICY IF EXISTS staff_members_insert ON public.staff_members;
CREATE POLICY staff_members_insert ON public.staff_members FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
DROP POLICY IF EXISTS staff_members_update ON public.staff_members;
CREATE POLICY staff_members_update ON public.staff_members FOR UPDATE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
DROP POLICY IF EXISTS staff_members_delete ON public.staff_members;
CREATE POLICY staff_members_delete ON public.staff_members FOR DELETE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'));

-- ── Verification is decided by the platform, never by the doctor ─────────
-- (independent review G-M1.) The own-row UPDATE above lets a doctor edit
-- their profile; it must not let them verify, un-suspend or decide
-- themselves. For a role RLS binds, outside `system` / `platform` scope:
--  * doctors: `verified_by` and `practice_status` never change;
--    `verification_status` may only become `pending` and `verified_at` only
--    NULL (the self-service re-verification after a licence edit,
--    self-profile.repository `reopenVerification`) — a step down, never up;
--  * doctor_verification_documents: a new document is filed undecided
--    (`decision` pending, no decider, no reject reason, no checks), and
--    `decision`, `decided_by`, `decided_at`, `reject_reason` and the three
--    checks never change.
-- These triggers read the tenant context, so each table also gets the
-- 20261205194000 guard (`a0_require_verified_tenant_context`, fires first):
-- a flipped or unsigned context is refused before they run, and the scope
-- they read is verified at that moment (`app_rls.scope()` is NULL otherwise,
-- which takes the strict path).
CREATE OR REPLACE FUNCTION public.doctors_verification_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system'
     AND app_rls.scope() IS DISTINCT FROM 'platform' THEN
    IF NEW.verified_by IS DISTINCT FROM OLD.verified_by
       OR NEW.practice_status IS DISTINCT FROM OLD.practice_status
       OR (NEW.verification_status IS DISTINCT FROM OLD.verification_status AND NEW.verification_status <> 'pending')
       OR (NEW.verified_at IS DISTINCT FROM OLD.verified_at AND NEW.verified_at IS NOT NULL) THEN
      RAISE EXCEPTION 'doctors: verification and practice status are decided by the platform' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.doctors_verification_guard() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.doctor_verification_documents_decision_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system'
     AND app_rls.scope() IS DISTINCT FROM 'platform' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.decision IS DISTINCT FROM 'pending' OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL
         OR NEW.reject_reason IS NOT NULL OR NEW.check_authentic OR NEW.check_current OR NEW.check_identity_match THEN
        RAISE EXCEPTION 'doctor_verification_documents: a document is filed undecided' USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.decision IS DISTINCT FROM OLD.decision OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at OR NEW.reject_reason IS DISTINCT FROM OLD.reject_reason
       OR NEW.check_authentic IS DISTINCT FROM OLD.check_authentic OR NEW.check_current IS DISTINCT FROM OLD.check_current
       OR NEW.check_identity_match IS DISTINCT FROM OLD.check_identity_match THEN
      RAISE EXCEPTION 'doctor_verification_documents: decisions are made by the platform' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.doctor_verification_documents_decision_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS doctors_verification_guard ON public.doctors;
CREATE TRIGGER doctors_verification_guard BEFORE UPDATE ON public.doctors
  FOR EACH ROW EXECUTE FUNCTION public.doctors_verification_guard();
DROP TRIGGER IF EXISTS doctor_verification_documents_decision_guard ON public.doctor_verification_documents;
CREATE TRIGGER doctor_verification_documents_decision_guard BEFORE INSERT OR UPDATE ON public.doctor_verification_documents
  FOR EACH ROW EXECUTE FUNCTION public.doctor_verification_documents_decision_guard();

DO $verified_context$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doctors', 'doctor_verification_documents'] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS a0_require_verified_tenant_context ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.require_verified_tenant_context()', t);
  END LOOP;
END
$verified_context$;

-- Every RLS table also requires a verified signed context.
SELECT app_rls_private.ensure_signed_context_policies();

DO $assert$
DECLARE bad text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO bad FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('job_dead_letters', 'job_schedule_leases', 'platform_integrations', 'platform_settings',
                       'admin_profiles', 'doctor_verification_documents', 'doctors', 'staff_members')
     AND NOT (c.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'signed_tenant_context'));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'remaining_rls: not covered: %', bad; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
         ~ '(?<!SELECT )app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'remaining_rls: policies call a context getter per row: %', bad; END IF;
END
$assert$;

COMMIT;
