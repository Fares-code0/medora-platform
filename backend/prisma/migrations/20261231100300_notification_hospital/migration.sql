-- migration-risk: reviewed
-- risk: adds two restrictive policies and two partial indexes; changes no row. Notices of a hospital stop being shown to accounts that no longer work there
-- lock-impact: SHARE on lab_orders and notifications from the index builds to the commit: writes wait for one scan of each table. Then ACCESS EXCLUSIVE on notifications and notification_deliveries for the policies, which are catalogue changes (lock_timeout 5 s). Traffic and jobs are stopped for the release (docs/PRODUCTION_SETUP.md); with jobs running it could deadlock with one
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- A hospital's notice stays with that hospital (ADR-065).
--
-- A notice about an order or an appointment carries that row's hospital. Its
-- recipient could read it for as long as the account existed. Now a colleague
-- reads it while they work at that hospital, and a patient when it is about
-- them. A notice of no hospital is as before. The delivery rows follow their
-- notice.
--
-- The indexes answer "who was told about this order" and "which orders have a
-- critical result", which decide whether an alert has to be raised again.
--
-- Rollback: prisma/rollbacks/20261231100300_notification_hospital.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- First, so that nobody waits to read while they are built.
CREATE INDEX lab_orders_critical_idx ON public.lab_orders (id) WHERE has_critical_result;
CREATE INDEX notifications_lab_order_idx ON public.notifications (lab_order_id) WHERE lab_order_id IS NOT NULL;

-- In `hospital` scope the caller's hospital is the one they work at. An account
-- without one, or a Platform Admin, is asked per notice.
CREATE POLICY notifications_own_hospital ON public.notifications AS RESTRICTIVE
  USING (hospital_id IS NULL OR CASE (SELECT app_rls.scope())
           WHEN 'system' THEN true
           WHEN 'patient' THEN patient_id = (SELECT app_rls.current_patient_id())
           WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
           ELSE app_rls.current_staff_of_hospital_ctx((SELECT app_rls.current_user_id()), hospital_id)
         END)
  WITH CHECK (hospital_id IS NULL OR CASE (SELECT app_rls.scope())
           WHEN 'system' THEN true
           WHEN 'patient' THEN patient_id = (SELECT app_rls.current_patient_id())
           WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
           ELSE app_rls.current_staff_of_hospital_ctx((SELECT app_rls.current_user_id()), hospital_id)
         END);

-- The application writes these rows from its jobs (`system`). The older policies
-- ask a function that does not see the policy above.
CREATE POLICY notification_deliveries_own_hospital ON public.notification_deliveries AS RESTRICTIVE
  USING ((SELECT app_rls.scope()) = 'system'
         OR EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = notification_id))
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
         OR EXISTS (SELECT 1 FROM public.notifications n WHERE n.id = notification_id));

COMMIT;
