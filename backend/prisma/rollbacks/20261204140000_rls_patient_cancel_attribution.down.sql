-- Rollback of migration 20261204140000_rls_patient_cancel_attribution (#169 L-a, L-b).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores exactly the three policies of
-- 20261204130000_rls_clinical_write_policies/migration.sql (:94-103, :201-213
-- and :225-235, repeated verbatim). It reopens the looser patient branches: a
-- cancel with no updater, a CANCEL event with no actor, and a proposal expiry
-- on a live appointment. It also drops the helper
-- `app_rls.own_appointment_has_cancel_event`.

BEGIN;

DROP POLICY appointments_update ON public.appointments;
CREATE POLICY appointments_update ON public.appointments FOR UPDATE
  USING (app_rls.clinical_staff_writable(hospital_id, patient_id)
         OR (app_rls.scope() = 'patient' AND patient_id = app_rls.current_patient_id()))
  WITH CHECK (app_rls.clinical_staff_writable(hospital_id, patient_id)
         OR (app_rls.scope() = 'patient' AND patient_id = app_rls.current_patient_id()
             AND status = 'cancelled'
             -- Attribution: the real cancel writes `updated_by` = the patient's own user id (a uuid, the
             -- request's `app.user_id`), and the nested canceller UPDATE writes `cancelled_by` the same.
             AND (updated_by IS NULL OR updated_by = app_rls.current_user_id())
             AND (cancelled_by IS NULL OR cancelled_by = app_rls.current_user_id())));

DROP POLICY appointment_events_insert ON public.appointment_events;
CREATE POLICY appointment_events_insert ON public.appointment_events FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
            AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))
  OR (app_rls.scope() = 'patient'
      AND action = 'cancel'
      AND to_status = 'cancelled'
      AND (actor_id IS NULL OR actor_id = app_rls.current_user_id())
      -- cancel() updates the appointment (status, and `updated_by` = the patient's user id) before it writes
      -- the event, so the event must follow that cancellation: a staff cancellation (another `updated_by`)
      -- takes no patient CANCEL event.
      AND EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
                    AND p.patient_id = app_rls.current_patient_id() AND p.status = 'cancelled'
                    AND p.updated_by IS NOT DISTINCT FROM appointment_events.actor_id)));

DROP POLICY appointment_reschedule_proposals_update ON public.appointment_reschedule_proposals;
CREATE POLICY appointment_reschedule_proposals_update ON public.appointment_reschedule_proposals FOR UPDATE
  USING (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                   AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))
         OR (app_rls.scope() = 'patient' AND status = 'pending'
             AND EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                           AND p.patient_id = app_rls.current_patient_id())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                        AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))
         OR (app_rls.scope() = 'patient' AND status = 'expired'
             AND EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                           AND p.patient_id = app_rls.current_patient_id())));

DROP FUNCTION app_rls.own_appointment_has_cancel_event(uuid);

COMMIT;
