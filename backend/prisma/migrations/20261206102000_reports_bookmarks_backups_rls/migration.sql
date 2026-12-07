-- Reports, incident bookmarks and backups under Row-Level Security
-- (owner decisions of 2026-12-06, ADR-053; extends D9 `remaining_rls`).
--
-- | Table | Rule |
-- |---|---|
-- | saved_reports, scheduled_reports | the owner only, in the hospital they act for, holding `appointments.manageOwn` (the permission the API demands); `system` for background jobs |
-- | scheduled_report_runs | read: the parent report's owner (same rule); write: `system` only (no application path writes them yet) |
-- | report_exports | added RESTRICTIVE owner boundary on top of the existing `via files` hospital policy |
-- | incident_bookmarks | the owner only, in the hospital they act for, holding `logs.view`; `system` |
-- | backups | `system`, or `platform` scope for an active Platform Administrator (`platform_admin_ctx`); never a hospital scope |
--
-- "The hospital they act for": these tables have no hospital column. In
-- `hospital` scope the owner must be CURRENT staff of the context hospital
-- (`app_rls.current_staff_of_hospital_ctx`: open doctor employment, open staff
-- affiliation or unrevoked hospital-admin assignment, active account); in
-- `platform` scope the owner must be an active Platform Administrator
-- (`app_rls.platform_admin_ctx`: active account, system admin role, unrevoked
-- grant) — the same definition `backups` uses. Patient, self and unscoped
-- contexts see nothing.
--
-- INCIDENT PARTICIPANTS: the owner asked for "the owner and explicitly
-- authorized incident participants". The schema has no incident-participant
-- model (a bookmark carries only `owner_id` and a free-text `incident_ref`),
-- so none is invented: access is owner-only. Open owner decision (ADR-053).
--
-- Permissions are role-based: `app_rls.holds_permission_ctx` is the database
-- copy of "role grants + user overrides" (role_permissions, user_permissions),
-- with a hospital-bound custom role (roles.hospital_id) counting only at its
-- own hospital.
-- The API additionally applies locks, ceilings and standing, which only
-- narrow; the database check is therefore never wider than the API's.
--
-- Not touched: the break-glass helper `app_rls.has_controlled_category_access_ctx`
-- is irrelevant to these tables, so this migration is the same whether or not
-- that helper exists.

BEGIN;

-- Staff/permission lookups read tables the caller may not see; context
-- arrives as arguments (policies pass InitPlans), nothing reads a setting.

-- CURRENT staff of a hospital: an active account with an open employment, an
-- open staff affiliation or an unrevoked hospital-admin assignment there.
-- (`identity_staff_of_hospital` counts ended and revoked ones too, for
-- attribution; other policies rely on that, so it is left alone.)
CREATE OR REPLACE FUNCTION app_rls.current_staff_of_hospital_ctx(p_user uuid, p_hospital uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_hospital IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND u.status = 'active' AND u.deleted_at IS NULL)
     AND (
       EXISTS (SELECT 1 FROM public.doctors d
                 JOIN public.doctor_employments e ON e.doctor_id = d.id
                WHERE d.user_id = p_user AND d.deleted_at IS NULL
                  AND e.hospital_id = p_hospital AND e.ended_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.staff_members sm
                 JOIN public.hospital_staff_affiliations a ON a.staff_id = sm.id
                WHERE sm.user_id = p_user AND sm.deleted_at IS NULL
                  AND a.hospital_id = p_hospital AND a.ended_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.hospital_role_assignments r
                WHERE r.user_id = p_user AND r.hospital_id = p_hospital AND r.revoked_at IS NULL))
$fn$;
REVOKE ALL ON FUNCTION app_rls.current_staff_of_hospital_ctx(uuid, uuid) FROM PUBLIC;

-- An active Platform Administrator: an active, non-deleted account whose role
-- is the system `admin` role, holding an unrevoked platform_admin_grants row.
CREATE OR REPLACE FUNCTION app_rls.platform_admin_ctx(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.users u
      JOIN public.roles r ON r.id = u.role_id
     WHERE u.id = p_user AND u.status = 'active' AND u.deleted_at IS NULL
       AND r.code = 'admin' AND r.is_system
       AND EXISTS (SELECT 1 FROM public.platform_admin_grants g WHERE g.user_id = u.id AND g.revoked_at IS NULL))
$fn$;
REVOKE ALL ON FUNCTION app_rls.platform_admin_ctx(uuid) FROM PUBLIC;

-- The caller's role grants plus user overrides, as the API resolves them. A
-- hospital-bound custom role (roles.hospital_id) counts only at its own
-- hospital; outside a hospital context it counts nowhere.
CREATE OR REPLACE FUNCTION app_rls.holds_permission_ctx(ctx_user uuid, ctx_hospital uuid, p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.user_permissions up JOIN public.permissions p ON p.id = up.permission_id
             WHERE up.user_id = ctx_user AND p.code = p_code AND up.allowed)
    OR (NOT EXISTS (SELECT 1 FROM public.user_permissions up JOIN public.permissions p ON p.id = up.permission_id
                     WHERE up.user_id = ctx_user AND p.code = p_code AND NOT up.allowed)
        AND EXISTS (SELECT 1 FROM public.users u
                      JOIN public.roles r ON r.id = u.role_id
                      JOIN public.role_permissions rp ON rp.role_id = r.id
                      JOIN public.permissions p ON p.id = rp.permission_id
                     WHERE u.id = ctx_user AND p.code = p_code
                       AND (r.hospital_id IS NULL OR r.hospital_id = ctx_hospital))))
$fn$;
REVOKE ALL ON FUNCTION app_rls.holds_permission_ctx(uuid, uuid, text) FROM PUBLIC;

-- The owner of a row, acting in a verified hospital or platform scope.
CREATE OR REPLACE FUNCTION app_rls.owner_actor_ctx(ctx_scope text, ctx_user uuid, ctx_hospital uuid,
                                                   p_owner uuid, p_permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND p_owner IS NOT NULL AND p_owner = ctx_user
     AND ((ctx_scope = 'platform' AND app_rls.platform_admin_ctx(ctx_user))
          OR (ctx_scope = 'hospital' AND ctx_hospital IS NOT NULL
              AND app_rls.current_staff_of_hospital_ctx(ctx_user, ctx_hospital)))
     AND app_rls.holds_permission_ctx(ctx_user, ctx_hospital, p_permission)
$fn$;
REVOKE ALL ON FUNCTION app_rls.owner_actor_ctx(text, uuid, uuid, uuid, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_rls.scheduled_report_owner(p_report uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT s.owner_id FROM public.scheduled_reports s WHERE s.id = p_report
$fn$;
REVOKE ALL ON FUNCTION app_rls.scheduled_report_owner(uuid) FROM PUBLIC;

-- Platform operations personnel: the system scope, or an active Platform
-- Administrator in platform scope.
CREATE OR REPLACE FUNCTION app_rls.platform_operator_ctx(ctx_scope text, ctx_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_scope IS NOT DISTINCT FROM 'system'
      OR (ctx_scope IS NOT DISTINCT FROM 'platform' AND app_rls.platform_admin_ctx(ctx_user))
$fn$;
REVOKE ALL ON FUNCTION app_rls.platform_operator_ctx(text, uuid) FROM PUBLIC;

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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.holds_permission_ctx(uuid, uuid, text), '
                   'app_rls.current_staff_of_hospital_ctx(uuid, uuid), app_rls.platform_admin_ctx(uuid), '
                   'app_rls.owner_actor_ctx(text, uuid, uuid, uuid, text), '
                   'app_rls.scheduled_report_owner(uuid), app_rls.platform_operator_ctx(text, uuid) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

ALTER TABLE public.saved_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_report_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.backups ENABLE ROW LEVEL SECURITY;
-- report_exports already has RLS (20261124130000).

-- ── Reports ──────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS saved_reports_owner ON public.saved_reports;
CREATE POLICY saved_reports_owner ON public.saved_reports FOR ALL
  USING ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), owner_id, 'appointments.manageOwn'))
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), owner_id, 'appointments.manageOwn'));

DROP POLICY IF EXISTS scheduled_reports_owner ON public.scheduled_reports;
CREATE POLICY scheduled_reports_owner ON public.scheduled_reports FOR ALL
  USING ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), owner_id, 'appointments.manageOwn'))
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), owner_id, 'appointments.manageOwn'));

DROP POLICY IF EXISTS scheduled_report_runs_read ON public.scheduled_report_runs;
CREATE POLICY scheduled_report_runs_read ON public.scheduled_report_runs FOR SELECT
  USING ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()),
                                    app_rls.scheduled_report_owner(scheduled_report_id), 'appointments.manageOwn'));
DROP POLICY IF EXISTS scheduled_report_runs_write ON public.scheduled_report_runs;
CREATE POLICY scheduled_report_runs_write ON public.scheduled_report_runs FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) = 'system');
DROP POLICY IF EXISTS scheduled_report_runs_update ON public.scheduled_report_runs;
CREATE POLICY scheduled_report_runs_update ON public.scheduled_report_runs FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');
DROP POLICY IF EXISTS scheduled_report_runs_delete ON public.scheduled_report_runs;
CREATE POLICY scheduled_report_runs_delete ON public.scheduled_report_runs FOR DELETE
  USING ((SELECT app_rls.scope()) = 'system');

-- The existing permissive `report_exports_via_files` policy gives hospital
-- isolation; this restrictive one adds ownership and role.
DROP POLICY IF EXISTS report_exports_owner_boundary ON public.report_exports;
CREATE POLICY report_exports_owner_boundary ON public.report_exports AS RESTRICTIVE FOR ALL
  USING ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), requested_by, 'appointments.manageOwn'))
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), requested_by, 'appointments.manageOwn'));

-- ── Incident bookmarks: the owner only (no participant model exists) ─────
DROP POLICY IF EXISTS incident_bookmarks_owner ON public.incident_bookmarks;
CREATE POLICY incident_bookmarks_owner ON public.incident_bookmarks FOR ALL
  USING ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), owner_id, 'logs.view'))
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
         OR app_rls.owner_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()),
                                    (SELECT app_rls.current_hospital_id()), owner_id, 'logs.view'));

-- ── Backups: platform operations only ────────────────────────────────────
DROP POLICY IF EXISTS backups_platform_operations ON public.backups;
CREATE POLICY backups_platform_operations ON public.backups FOR ALL
  USING (app_rls.platform_operator_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id())))
  WITH CHECK (app_rls.platform_operator_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id())));

-- Every RLS table also requires a verified signed context.
SELECT app_rls_private.ensure_signed_context_policies();

DO $assert$
DECLARE bad text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO bad FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace
     AND c.relname IN ('saved_reports', 'scheduled_reports', 'scheduled_report_runs', 'report_exports',
                       'incident_bookmarks', 'backups')
     AND NOT (c.relrowsecurity AND EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'signed_tenant_context'));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'reports_bookmarks_backups_rls: not covered: %', bad; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
         ~ '(?<!SELECT )app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'reports_bookmarks_backups_rls: policies call a context getter per row: %', bad; END IF;
END
$assert$;

COMMIT;
