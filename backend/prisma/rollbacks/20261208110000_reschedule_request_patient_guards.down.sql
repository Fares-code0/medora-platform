-- Rollback of migration 20261208110000_reschedule_request_patient_guards (#86).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores `appointment_reschedule_requests_insert` to its InitPlan form from
-- 20261205191000 (no patient-scope term) and drops both guard triggers and
-- their functions (the PUBLIC revokes go with them). It reopens the looser patient INSERT / UPDATE and the
-- unguarded terminal-state updates.

BEGIN;

DROP TRIGGER appointment_reschedule_requests_b_transition_guard ON public.appointment_reschedule_requests;
DROP FUNCTION app_rls.appointment_reschedule_requests_transition_guard();
DROP TRIGGER appointment_reschedule_requests_a_patient_guard ON public.appointment_reschedule_requests;
DROP FUNCTION app_rls.appointment_reschedule_requests_patient_guard();

ALTER POLICY appointment_reschedule_requests_insert ON public.appointment_reschedule_requests
  WITH CHECK (EXISTS (SELECT 1
                        FROM public.appointments a
                       WHERE a.id = appointment_reschedule_requests.appointment_id
                         AND a.hospital_id = appointment_reschedule_requests.hospital_id
                         AND CASE (SELECT app_rls.scope())
                               WHEN 'system'::text THEN true
                               WHEN 'hospital'::text THEN a.hospital_id = (SELECT app_rls.current_hospital_id())
                               WHEN 'patient'::text THEN a.patient_id = (SELECT app_rls.current_patient_id())
                               ELSE false
                             END));

COMMIT;
