-- Rollback of migration 20261206101000_remaining_rls (D9, ADR-053).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Removes the policies the migration created (including the
-- `signed_tenant_context` policy `ensure_signed_context_policies()` added to
-- these eight tables), disables Row-Level Security on them again, and drops
-- `app_rls.own_doctor_ctx`. The application changes that shipped with the
-- migration (job stores and platform-settings readers under `runAsSystem`)
-- are correct with or without it and need no rollback.
--
-- WARNING: rolling back returns the eight tables to "no RLS": any SQL running
-- as the runtime role — any scope, or none — can read the encrypted
-- integration credentials and job records and rewrite doctors, staff,
-- platform settings, admin profiles and verification documents.

BEGIN;

DO $rollback$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.polname, c.relname FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname IN ('job_dead_letters', 'job_schedule_leases', 'platform_integrations', 'platform_settings',
                         'admin_profiles', 'doctor_verification_documents', 'doctors', 'staff_members')
       AND p.polname IN ('job_dead_letters_system', 'job_schedule_leases_system', 'platform_integrations_platform',
                         'platform_settings_read', 'platform_settings_insert', 'platform_settings_update',
                         'platform_settings_delete', 'admin_profiles_read', 'admin_profiles_insert',
                         'admin_profiles_update', 'admin_profiles_delete', 'doctor_verification_documents_access',
                         'doctors_read', 'doctors_insert', 'doctors_update', 'doctors_delete', 'staff_members_read',
                         'staff_members_insert', 'staff_members_update', 'staff_members_delete',
                         'signed_tenant_context')
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.polname, r.relname);
  END LOOP;
END
$rollback$;

-- The verification guards (review G-M1) and their context guards.
DROP TRIGGER IF EXISTS doctors_verification_guard ON public.doctors;
DROP TRIGGER IF EXISTS doctor_verification_documents_decision_guard ON public.doctor_verification_documents;
DROP TRIGGER IF EXISTS a0_require_verified_tenant_context ON public.doctors;
DROP TRIGGER IF EXISTS a0_require_verified_tenant_context ON public.doctor_verification_documents;
DROP FUNCTION IF EXISTS public.doctors_verification_guard();
DROP FUNCTION IF EXISTS public.doctor_verification_documents_decision_guard();

ALTER TABLE public.job_dead_letters DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_schedule_leases DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_integrations DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_profiles DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctor_verification_documents DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.doctors DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.staff_members DISABLE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_rls.own_doctor_ctx(uuid, uuid);

COMMIT;
