-- #410 (OD-001): `patients.insurance.view_full` in the doctor ceiling.
--
-- `app_rls.permission_ceiling` is the database copy of `CEILING` in
-- authz-policy.ts, and this redefines it with one more entry. A ceiling grants
-- nothing: no role is seeded with the permission, so nobody holds it until an
-- administrator grants it. No table or row changes; the function keeps its
-- owner and grants. The permission row itself comes from the reference seed,
-- like every other.
--
-- Rollback: prisma/rollbacks/20261231061000_insurance_view_full_ceiling.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION app_rls.permission_ceiling(p_category text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog AS $fn$
  SELECT CASE p_category
    WHEN 'admin' THEN ARRAY['patients.view', 'appointments.reassign', 'appointments.cancelAdministratively',
                            'messages.send', 'communications.viewMetadata', 'communications.resolveFlags',
                            'roles.manage', 'settings.manageSystem', 'integrations.manage', 'logs.view',
                            'logs.export', 'doctors.manage', 'doctors.verify', 'patients.manageAccounts']
    WHEN 'doctor' THEN ARRAY['patients.view', 'patients.revealIdentity', 'patients.insurance.view_full',
                             'records.view', 'records.edit', 'prescriptions.create', 'labs.review', 'appointments.manageOwn', 'messages.send',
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
