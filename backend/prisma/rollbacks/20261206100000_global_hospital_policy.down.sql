-- Rollback of migration 20261206100000_global_hospital_policy (D1, ADR-053).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5). Roll back
-- 20261206101000_remaining_rls first if it is applied (it does not depend on
-- this one, but the order keeps the register readable).
--
-- Removes exactly what the migration added: the `*_clinical_actor_*`
-- restrictive policies on the 28 clinical-content tables, the two triggers on
-- roles / role_permissions, and the five helpers. No pre-existing policy,
-- trigger or function was modified by the migration, so nothing is restored.
--
-- WARNING: rolling back lets a receptionist's or Hospital Admin's hospital
-- scope read and write every own-hospital clinical row again at the database
-- (API-only separation, CLINICAL_EXPOSURE_MATRIX D1), and lets a custom role
-- hold grants beyond its category ceiling at the database (the API resolver
-- still caps them).

BEGIN;

DO $rollback$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['medical_records', 'patient_allergies', 'patient_clinical_alerts', 'patient_documents',
    'patient_medical_history', 'patient_medications', 'patient_notes', 'patient_studies', 'patient_vital_signs',
    'hospital_medical_record_conditions', 'lab_orders', 'prescriptions', 'record_allergies', 'record_attachments',
    'record_diagnoses', 'record_medications', 'record_notes', 'record_timeline_events', 'record_treatment_plan_items',
    'record_versions', 'lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events',
    'prescription_history_entries', 'prescription_notes', 'prescription_safety_warnings',
    'prescription_timeline_events'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_read', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_write', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_update', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_clinical_actor_delete', t);
  END LOOP;
END
$rollback$;

DROP TRIGGER IF EXISTS role_permissions_global_policy ON public.role_permissions;
DROP TRIGGER IF EXISTS roles_global_policy ON public.roles;
DROP FUNCTION IF EXISTS public.role_permissions_within_global_policy();
DROP FUNCTION IF EXISTS public.roles_within_global_policy();
DROP FUNCTION IF EXISTS app_rls.non_clinical_actor_ctx(text, uuid);
DROP FUNCTION IF EXISTS app_rls.role_grant_violation(uuid, uuid);
DROP FUNCTION IF EXISTS app_rls.custom_role_base_violation(uuid);
DROP FUNCTION IF EXISTS app_rls.platform_only_permissions();
DROP FUNCTION IF EXISTS app_rls.permission_ceiling(text);

COMMIT;
