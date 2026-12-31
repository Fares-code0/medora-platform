-- Rollback of 20261231090000_lab_order_isolation (#236).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the previous view, policies and functions exactly, and with them the
-- wider reads they allowed. The view keeps SELECT as its only grant on purpose:
-- which write privileges a role held before depended on when it was provisioned,
-- and none of them was ever usable on a view over a join.
-- The application version that came with the migration works with both.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS lab_orders_staff_category ON public.lab_orders;
DROP POLICY IF EXISTS files_lab_attachment_category ON public.files;
DROP FUNCTION IF EXISTS app_rls.lab_actor_ctx(text, uuid);

CREATE OR REPLACE VIEW public.patient_lab_order_status WITH (security_barrier = true) AS
  SELECT o.id, o.public_id, o.patient_id, o.hospital_id, o.status,
         o.requested_at, o.collected_at, o.completed_at,
         t.name AS test_name, t.category AS test_category, t.specimen_type
    FROM public.lab_orders o
    JOIN public.lab_test_catalogue t ON t.id = o.test_id
   WHERE o.deleted_at IS NULL
     AND o.hospital_id IS NOT NULL
     AND (NOT row_security_active('public.lab_orders')
          OR ((SELECT app_rls.context_ok())
              AND (SELECT app_rls.scope()) = 'patient'
              AND o.patient_id = (SELECT app_rls.current_patient_id())));

COMMIT;
