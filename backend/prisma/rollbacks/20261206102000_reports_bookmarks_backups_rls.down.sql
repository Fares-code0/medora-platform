-- Rollback of migration 20261206102000_reports_bookmarks_backups_rls (ADR-053).
--
-- NOT a migration: Prisma never reads this folder. To roll back, copy this
-- file into a NEW migration (a later timestamp) or run it as the owner with
-- `psql -v ON_ERROR_STOP=1` (docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Removes the policies, disables Row-Level Security on the five tables this
-- migration enabled it on (report_exports keeps its own, older RLS), and drops
-- the six helpers.
--
-- WARNING: afterwards any SQL running as the runtime role, in any scope or
-- none, can read and rewrite saved/scheduled reports, incident bookmarks
-- (lists of audit event ids) and the backup catalogue.

BEGIN;

DROP POLICY IF EXISTS report_exports_owner_boundary ON public.report_exports;
DROP POLICY IF EXISTS saved_reports_owner ON public.saved_reports;
DROP POLICY IF EXISTS scheduled_reports_owner ON public.scheduled_reports;
DROP POLICY IF EXISTS scheduled_report_runs_read ON public.scheduled_report_runs;
DROP POLICY IF EXISTS scheduled_report_runs_write ON public.scheduled_report_runs;
DROP POLICY IF EXISTS scheduled_report_runs_update ON public.scheduled_report_runs;
DROP POLICY IF EXISTS scheduled_report_runs_delete ON public.scheduled_report_runs;
DROP POLICY IF EXISTS incident_bookmarks_owner ON public.incident_bookmarks;
DROP POLICY IF EXISTS backups_platform_operations ON public.backups;

DROP POLICY IF EXISTS signed_tenant_context ON public.saved_reports;
DROP POLICY IF EXISTS signed_tenant_context ON public.scheduled_reports;
DROP POLICY IF EXISTS signed_tenant_context ON public.scheduled_report_runs;
DROP POLICY IF EXISTS signed_tenant_context ON public.incident_bookmarks;
DROP POLICY IF EXISTS signed_tenant_context ON public.backups;

ALTER TABLE public.saved_reports DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_reports DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_report_runs DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_bookmarks DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.backups DISABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_rls.platform_operator_ctx(text, uuid);
DROP FUNCTION IF EXISTS app_rls.scheduled_report_owner(uuid);
DROP FUNCTION IF EXISTS app_rls.owner_actor_ctx(text, uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS app_rls.holds_permission_ctx(uuid, uuid, text);
DROP FUNCTION IF EXISTS app_rls.platform_admin_ctx(uuid);
DROP FUNCTION IF EXISTS app_rls.current_staff_of_hospital_ctx(uuid, uuid);

COMMIT;
