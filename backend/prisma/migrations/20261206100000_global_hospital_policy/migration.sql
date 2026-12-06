-- Global Hospital Policy (owner decision D1, ADR-053).
--
-- One security baseline for every hospital. A hospital-specific
-- configuration may restrict, never widen. Three database rules, each the
-- database's copy of a rule the API already enforces
-- (src/shared/authz/authz-policy.ts, permission-catalogue.ts), so a bug in a
-- service, or SQL run directly as the runtime role, cannot get past it:
--
--  1. Category ceilings for custom roles. A custom role (roles.is_system =
--     false, always hospital-scoped through the API) may hold only
--     permissions inside the ceiling of the system role it derives from.
--     `app_rls.permission_ceiling(category)` is the database copy of
--     `CEILING` in authz-policy.ts; `authz-policy.ceiling-parity.spec.ts`
--     fails when the two drift. A custom role must derive from one of the
--     five staff/clinical categories (never `admin`, never `patient`, the
--     API's createRole rule) and its base cannot be changed afterwards.
--  2. Platform-only capabilities. No system role other than `admin` may
--     hold `roles.manage`, `settings.manageSystem` or `integrations.manage`
--     (the cells the matrix editor already refuses with 409).
--     The platform matrix (system roles) and user_permissions stay writable
--     only in system/platform scope (existing policies, unchanged); a
--     hospital scope can never reach them.
--  3. Clinical content needs a clinical actor (CLINICAL_EXPOSURE_MATRIX D1,
--     Q6). In `hospital` scope the database could not tell a doctor from a
--     receptionist or a Hospital Admin. The signed context's user id now
--     decides: when it belongs to an `admin` or `reception` account (or a
--     custom role derived from either), the clinical-content tables below
--     are invisible except through the existing controlled-access path
--     (exceptional access / approved information request, unchanged), and
--     never writable. When break-glass's category-aware controlled access
--     (20261206161000, ADR-059) is already applied, that path is category-
--     aware too (same result in either deploy order; see section 3). Platform scope already sees none of them. Doctors,
--     and the laboratory / pharmacy / nurse categories, are unchanged
--     (which clinical tables those may read is an owner decision, ADR-053).
--
-- Enforced only for roles that Row-Level Security binds (the runtime role):
-- the owner/migration role, which bypasses RLS altogether, is not checked
-- (seeds and fixtures), exactly as for every policy.
--
-- Every helper here reads tables only, never the tenant context; policies
-- pass the context in as InitPlans (`(SELECT app_rls.scope())`), so
-- 20261205192000's catalog asserts keep holding (re-asserted at the end).

BEGIN;

-- ── 1. The ceiling (mirror of authz-policy.ts CEILING) ─────────────────────
CREATE OR REPLACE FUNCTION app_rls.permission_ceiling(p_category text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $fn$
  SELECT CASE p_category
    WHEN 'admin' THEN ARRAY['patients.view', 'appointments.reassign', 'appointments.cancelAdministratively',
                            'messages.send', 'communications.viewMetadata', 'communications.resolveFlags',
                            'roles.manage', 'settings.manageSystem', 'integrations.manage', 'logs.view',
                            'logs.export', 'doctors.manage', 'doctors.verify', 'patients.manageAccounts']
    WHEN 'doctor' THEN ARRAY['patients.view', 'patients.revealIdentity', 'records.view', 'records.edit',
                             'prescriptions.create', 'labs.review', 'appointments.manageOwn', 'messages.send',
                             'communications.viewMetadata', 'ai.use']
    WHEN 'nurse' THEN ARRAY['patients.view', 'records.view', 'appointments.manageOwn', 'messages.send',
                            'communications.viewMetadata']
    WHEN 'reception' THEN ARRAY['patients.view', 'appointments.manageOwn', 'appointments.reassign',
                                'appointments.cancelAdministratively', 'messages.send',
                                'communications.viewMetadata']
    WHEN 'laboratory' THEN ARRAY['patients.view', 'records.view', 'labs.review', 'messages.send',
                                 'communications.viewMetadata']
    WHEN 'pharmacy' THEN ARRAY['patients.view', 'messages.send', 'communications.viewMetadata']
    ELSE ARRAY[]::text[]
  END
$fn$;
REVOKE ALL ON FUNCTION app_rls.permission_ceiling(text) FROM PUBLIC;

-- Capabilities only the platform `admin` role may ever hold.
CREATE OR REPLACE FUNCTION app_rls.platform_only_permissions() RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $fn$
  SELECT ARRAY['roles.manage', 'settings.manageSystem', 'integrations.manage']
$fn$;
REVOKE ALL ON FUNCTION app_rls.platform_only_permissions() FROM PUBLIC;

-- ── 2. Grant and role checks (definer: read roles/permissions unfiltered) ──
-- NULL when the grant is allowed, else the reason.
CREATE OR REPLACE FUNCTION app_rls.role_grant_violation(p_role uuid, p_permission uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_code text; v_system boolean; v_base_code text; v_base_system boolean; v_perm text;
BEGIN
  SELECT r.code, r.is_system, b.code, b.is_system INTO v_code, v_system, v_base_code, v_base_system
    FROM public.roles r LEFT JOIN public.roles b ON b.id = r.base_role_id
   WHERE r.id = p_role;
  SELECT p.code INTO v_perm FROM public.permissions p WHERE p.id = p_permission;
  IF v_code IS NULL OR v_perm IS NULL THEN
    RETURN NULL;  -- the foreign keys answer for a missing row
  END IF;
  IF v_system THEN
    IF v_code <> 'admin' AND v_perm = ANY (app_rls.platform_only_permissions()) THEN
      RETURN format('%s is a platform-only capability and cannot be granted to %s', v_perm, v_code);
    END IF;
    RETURN NULL;
  END IF;
  IF v_base_system IS NOT TRUE OR v_base_code NOT IN ('doctor', 'nurse', 'reception', 'laboratory', 'pharmacy') THEN
    RETURN format('custom role %s has no staff or clinical base role, so it may hold nothing', v_code);
  END IF;
  IF NOT (v_perm = ANY (app_rls.permission_ceiling(v_base_code))) THEN
    RETURN format('%s exceeds the %s ceiling that custom role %s derives from', v_perm, v_base_code, v_code);
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION app_rls.role_grant_violation(uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_rls.custom_role_base_violation(p_base uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT CASE
    WHEN p_base IS NULL THEN 'a custom role must derive from a staff or clinical role'
    WHEN NOT EXISTS (SELECT 1 FROM public.roles b WHERE b.id = p_base AND b.is_system
                        AND b.code IN ('doctor', 'nurse', 'reception', 'laboratory', 'pharmacy'))
      THEN 'a custom role must derive from a staff or clinical role (never admin or patient)'
  END
$fn$;
REVOKE ALL ON FUNCTION app_rls.custom_role_base_violation(uuid) FROM PUBLIC;

-- Invoker trigger functions: `row_security_active` is about the CALLER, so
-- they must not be SECURITY DEFINER themselves.
CREATE OR REPLACE FUNCTION public.role_permissions_within_global_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE v_reason text;
BEGIN
  IF row_security_active(TG_RELID) THEN
    v_reason := app_rls.role_grant_violation(NEW.role_id, NEW.permission_id);
    IF v_reason IS NOT NULL THEN
      RAISE EXCEPTION 'global hospital policy: %', v_reason USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.role_permissions_within_global_policy() FROM PUBLIC;

DROP TRIGGER IF EXISTS role_permissions_global_policy ON public.role_permissions;
CREATE TRIGGER role_permissions_global_policy BEFORE INSERT OR UPDATE ON public.role_permissions
  FOR EACH ROW EXECUTE FUNCTION public.role_permissions_within_global_policy();

CREATE OR REPLACE FUNCTION public.roles_within_global_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE v_reason text;
BEGIN
  IF row_security_active(TG_RELID) AND NOT NEW.is_system THEN
    IF TG_OP = 'UPDATE' AND NEW.base_role_id IS DISTINCT FROM OLD.base_role_id THEN
      RAISE EXCEPTION 'global hospital policy: a custom role''s base role cannot be changed' USING ERRCODE = '42501';
    END IF;
    v_reason := app_rls.custom_role_base_violation(NEW.base_role_id);
    IF v_reason IS NOT NULL THEN
      RAISE EXCEPTION 'global hospital policy: %', v_reason USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.roles_within_global_policy() FROM PUBLIC;

DROP TRIGGER IF EXISTS roles_global_policy ON public.roles;
CREATE TRIGGER roles_global_policy BEFORE INSERT OR UPDATE ON public.roles
  FOR EACH ROW EXECUTE FUNCTION public.roles_within_global_policy();

-- ── 3. Clinical content needs a clinical actor ─────────────────────────────
-- True when a `hospital`-scope statement acts for an administrator or a
-- receptionist (directly, or through a custom role derived from either).
-- Context arrives as arguments (InitPlans in the policies); nothing here
-- reads a setting.
CREATE OR REPLACE FUNCTION app_rls.non_clinical_actor_ctx(ctx_scope text, ctx_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_scope IS NOT DISTINCT FROM 'hospital' AND ctx_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.users u
      JOIN public.roles r ON r.id = u.role_id
      LEFT JOIN public.roles b ON b.id = r.base_role_id
     WHERE u.id = ctx_user
       AND (CASE WHEN r.is_system THEN r.code ELSE b.code END) IN ('admin', 'reception'))
$fn$;
REVOKE ALL ON FUNCTION app_rls.non_clinical_actor_ctx(text, uuid) FROM PUBLIC;

DO $clinical_actor$
DECLARE
  t text;
  denied constant text :=
    '(( SELECT app_rls.non_clinical_actor_ctx(( SELECT app_rls.scope()), ( SELECT app_rls.current_user_id()))) IS NOT TRUE)';
  roots constant text[] := ARRAY['medical_records', 'patient_allergies', 'patient_clinical_alerts',
    'patient_documents', 'patient_medical_history', 'patient_medications', 'patient_notes', 'patient_studies',
    'patient_vital_signs', 'hospital_medical_record_conditions', 'lab_orders', 'prescriptions'];
  children constant text[][] := ARRAY[
    ['record_allergies', 'medical_records', 'record_id'], ['record_attachments', 'medical_records', 'record_id'],
    ['record_diagnoses', 'medical_records', 'record_id'], ['record_medications', 'medical_records', 'record_id'],
    ['record_notes', 'medical_records', 'record_id'], ['record_timeline_events', 'medical_records', 'record_id'],
    ['record_treatment_plan_items', 'medical_records', 'record_id'], ['record_versions', 'medical_records', 'record_id'],
    ['lab_results', 'lab_orders', 'lab_order_id'], ['lab_specimens', 'lab_orders', 'lab_order_id'],
    ['lab_attachments', 'lab_orders', 'lab_order_id'], ['lab_timeline_events', 'lab_orders', 'lab_order_id'],
    ['prescription_history_entries', 'prescriptions', 'prescription_id'],
    ['prescription_notes', 'prescriptions', 'prescription_id'],
    ['prescription_safety_warnings', 'prescriptions', 'prescription_id'],
    ['prescription_timeline_events', 'prescriptions', 'prescription_id']];
  -- Data categories of controlled access (break-glass, ADR-059,
  -- 20261206161000). When that migration is already applied, the
  -- category-aware helper exists and the exceptional-access path is built
  -- with it — a table without a category gets none (deny by default) — so the
  -- policies are the same whichever of the two migrations is applied first.
  category_of constant jsonb :=
    '{"medical_records":"records","lab_orders":"labs","prescriptions":"prescriptions","patient_allergies":"allergies"}';
  categorised constant boolean :=
    to_regprocedure('app_rls.has_controlled_category_access_ctx(uuid, uuid, uuid, text)') IS NOT NULL;
  via_grant text;
  i int;
BEGIN
  FOREACH t IN ARRAY roots LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = format('public.%I', t)::regclass AND relrowsecurity) THEN
      RAISE EXCEPTION 'global_hospital_policy: % has no Row-Level Security', t;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_write', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_delete', t);
    -- Read: a non-clinical actor sees a row only through controlled access
    -- (the same helper and arguments the permissive read policy uses).
    via_grant := CASE
      WHEN NOT categorised THEN
        ' OR app_rls.has_controlled_access_ctx(( SELECT app_rls.current_user_id()), patient_id, hospital_id)'
      WHEN category_of ? t THEN
        format(' OR app_rls.has_controlled_category_access_ctx(( SELECT app_rls.current_user_id()), patient_id, hospital_id, %L::text)',
               category_of ->> t)
      ELSE ''
    END;
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR SELECT USING (%s%s)',
                   t || '_clinical_actor_read', t, denied, via_grant);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)',
                   t || '_clinical_actor_write', t, denied);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)',
                   t || '_clinical_actor_update', t, denied, denied);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (%s)',
                   t || '_clinical_actor_delete', t, denied);
  END LOOP;
  FOR i IN 1 .. array_length(children, 1) LOOP
    t := children[i][1];
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = format('public.%I', t)::regclass AND relrowsecurity) THEN
      RAISE EXCEPTION 'global_hospital_policy: % has no Row-Level Security', t;
    END IF;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_write', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_delete', t);
    -- Read: through the parent, whose own restrictive policy above applies
    -- to this sub-select (Row-Level Security binds it too).
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR SELECT USING (%s OR '
                   'EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I))',
                   t || '_clinical_actor_read', t, denied, children[i][2], t, children[i][3]);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)',
                   t || '_clinical_actor_write', t, denied);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)',
                   t || '_clinical_actor_update', t, denied, denied);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (%s)',
                   t || '_clinical_actor_delete', t, denied);
  END LOOP;
END
$clinical_actor$;

-- With the category-aware helper present, no policy of this migration may
-- use the uncategorised one (20261206161000's invariant).
DO $category_assert$
DECLARE bad text;
BEGIN
  IF to_regprocedure('app_rls.has_controlled_category_access_ctx(uuid, uuid, uuid, text)') IS NOT NULL THEN
    SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
     WHERE schemaname = 'public' AND policyname ~ '_clinical_actor_'
       AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'app_rls\.has_controlled_access';
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'global_hospital_policy: uncategorised controlled access in %', bad;
    END IF;
  END IF;
END
$category_assert$;

-- ── 4. EXECUTE for the roles that evaluate policies (20261205100000 pattern) ─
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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.permission_ceiling(text), app_rls.platform_only_permissions(), '
                   'app_rls.role_grant_violation(uuid, uuid), app_rls.custom_role_base_violation(uuid), '
                   'app_rls.non_clinical_actor_ctx(text, uuid) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

-- ── 5. 20261205192000's invariants still hold ─────────────────────────────
DO $assert$
DECLARE bad text;
BEGIN
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'current_setting\(''app\.';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'global_hospital_policy: policies read a setting directly: %', bad; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
         ~ '(?<!SELECT )app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'global_hospital_policy: policies call a context getter per row: %', bad; END IF;

  SELECT string_agg(DISTINCT pol.tablename || '.' || pol.policyname || ' → ' || p.proname, ', ') INTO bad
    FROM pg_policies pol
    JOIN pg_proc p ON p.pronamespace = 'app_rls'::regnamespace
     AND p.proname NOT IN ('scope', 'current_hospital_id', 'current_user_id', 'current_patient_id',
                           'registering_patient', 'context_ok')
     AND p.prosrc ~ 'app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id)\(\)|current_setting\(''app\.'
     AND (coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '')) ~ ('app_rls\.' || p.proname || '\(')
   WHERE pol.schemaname = 'public';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'global_hospital_policy: policies call helpers that read the context per row: %', bad; END IF;
END
$assert$;

COMMIT;
