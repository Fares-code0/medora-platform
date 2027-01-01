-- Rollback of 20261231061000_insurance_view_full_ceiling (#410).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Roll back the application first. REFUSES while a role or an account holds the
-- permission: it would then hold more than its ceiling. REFUSES also while an
-- account is denied it: the denial would be lost, and rolling forward again
-- would not bring it back. Note such rows down, then remove them.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check, so that nobody is given the permission after it.
LOCK TABLE public.permissions, public.role_permissions, public.user_permissions IN SHARE ROW EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.role_permissions rp
               JOIN public.permissions p ON p.id = rp.permission_id
              WHERE p.code = 'patients.insurance.view_full')
     OR EXISTS (SELECT 1 FROM public.user_permissions up
                  JOIN public.permissions p ON p.id = up.permission_id
                 WHERE p.code = 'patients.insurance.view_full') THEN
    RAISE EXCEPTION 'a role or an account still has a setting for patients.insurance.view_full; note it down and remove it before rolling back'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

-- The seed of this version adds the permission; the seed of the version before
-- stops at a code it does not know. Rolling forward again needs that seed too.
DELETE FROM public.permissions WHERE code = 'patients.insurance.view_full';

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

COMMIT;
