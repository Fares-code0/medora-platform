-- Rollback of 20261231030200_patient_lab_order_status_view (#236).
-- Scope `patient` can read whole rows of its own lab_orders again; the
-- application still selects the status columns only. Roll the application back
-- first: the newer version reads the view.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY IF EXISTS lab_orders_deny_patient_scope ON public.lab_orders;

ALTER POLICY lab_orders_read ON public.lab_orders USING (
  CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'hospital' THEN
      hospital_id = (SELECT app_rls.current_hospital_id())
      OR app_rls.has_controlled_category_access_ctx((SELECT app_rls.current_user_id()), patient_id, hospital_id, 'labs')
    WHEN 'patient' THEN
      patient_id = (SELECT app_rls.current_patient_id()) AND hospital_id IS NOT NULL
    ELSE false
  END);

DROP VIEW IF EXISTS public.patient_lab_order_status;

COMMIT;
