-- Patient cancel: bind the CANCEL event and the proposal expiry to the
-- patient's own cancellation (#169 review findings L-a and L-b; #69).
--
-- 20261204130000_rls_clinical_write_policies left two patient-scope branches
-- looser than the only flow that uses them, `patient-booking.repository.ts`
-- cancel(). That flow, in one transaction and in this order, updates the
-- appointment to `cancelled` with `updated_by` = the patient's user id, inserts
-- ONE CANCEL event with `actor_id` = that id and `detail.by` = 'patient', then
-- expires the appointment's pending proposal.
--
-- L-a. The CANCEL event INSERT admitted `actor_id` NULL whenever the
--      appointment's `updated_by` was NULL too, any `detail`, and any number of
--      events. A patient-scope SQL bug could then add events reading as the
--      clinic's (actor NULL, actor_name 'Dr X', detail {"by":"clinic"}) on an
--      appointment cancelled with no updater (seeded or system rows). Now the
--      actor and the appointment's updater must both BE the current user (an
--      equality, so NULL is refused), `detail.by` must be 'patient', and the
--      appointment may carry no CANCEL event yet: one per cancellation. The
--      cancel UPDATE itself (`appointments_update`) must name the patient as
--      `updated_by`; it admitted NULL, an unattributed cancellation.
-- L-b. A patient could expire a pending proposal on an appointment that was not
--      cancelled. Now the parent must be cancelled, by this user.
--
-- Why requiring a non-NULL user id cannot break the real flow: scope `patient`
-- exists only for a `patients` row whose `user_id` (uuid, FK to users.id) is
-- the requester (tenant-context.resolver.ts), so `app.user_id` is always a
-- uuid there and cancel() always writes `updated_by` and `actor_id` (its
-- UUID.test guard is for non-patient callers). If that ever stopped holding,
-- the cancel would be refused (42501): the failure mode is closed (L-d).
--
-- Explicit BEGIN/COMMIT: Prisma does not wrap a PostgreSQL migration in a
-- transaction (see 20261127120000_r02_patient_clinical_files_deny).
--
-- Staff (hospital / system) terms are unchanged, verbatim. Rollback:
-- prisma/rollbacks/20261204140000_rls_patient_cancel_attribution.down.sql.

BEGIN;

-- A policy on appointment_events cannot query appointment_events: PostgreSQL
-- refuses it as infinite recursion (42P17). The "no CANCEL event yet" probe is
-- therefore this SECURITY DEFINER helper (the R-02 pattern). It answers only
-- for the caller's OWN appointment (false for any other, where the policy
-- refuses through its other terms anyway), so it is no oracle about other
-- patients' appointments. EXECUTE is revoked from PUBLIC and granted to exactly
-- the roles that may INSERT into appointment_events, the ones that evaluate
-- the policy; a runtime role provisioned later gets it from
-- provision-runtime-role.sql (`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls`).
-- Two concurrent patient inserts could both see "none yet"; cancel() cannot
-- produce that, as its conditional UPDATE lets only one of two racing cancels
-- through, and the event follows that UPDATE in the same transaction.
CREATE FUNCTION app_rls.own_appointment_has_cancel_event(p_appointment uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (
    SELECT 1 FROM public.appointment_events e
      JOIN public.appointments p ON p.id = e.appointment_id
     WHERE e.appointment_id = p_appointment
       AND e.action = 'cancel'
       AND p.patient_id = app_rls.current_patient_id())
$fn$;

REVOKE ALL ON FUNCTION app_rls.own_appointment_has_cancel_event(uuid) FROM PUBLIC;

DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT DISTINCT a.grantee::regrole
      FROM pg_class c,
           LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.appointment_events'::regclass
       AND a.privilege_type = 'INSERT'
       AND a.grantee <> 0
       AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.own_appointment_has_cancel_event(uuid) TO %s', r);
  END LOOP;
END
$grant$;

DROP POLICY appointments_update ON public.appointments;
CREATE POLICY appointments_update ON public.appointments FOR UPDATE
  USING (app_rls.clinical_staff_writable(hospital_id, patient_id)
         OR (app_rls.scope() = 'patient' AND patient_id = app_rls.current_patient_id()))
  WITH CHECK (app_rls.clinical_staff_writable(hospital_id, patient_id)
         OR (app_rls.scope() = 'patient' AND patient_id = app_rls.current_patient_id()
             AND status = 'cancelled'
             -- The cancellation is the patient's own: `updated_by` IS the current user (cancel() writes it;
             -- NULL is refused), and the nested canceller UPDATE stamps `cancelled_by` the same or leaves it NULL.
             AND updated_by = app_rls.current_user_id()
             AND (cancelled_by IS NULL OR cancelled_by = app_rls.current_user_id())));

DROP POLICY appointment_events_insert ON public.appointment_events;
CREATE POLICY appointment_events_insert ON public.appointment_events FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
            AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))
  OR (app_rls.scope() = 'patient'
      AND action = 'cancel'
      AND to_status = 'cancelled'
      AND actor_id = app_rls.current_user_id()
      AND detail ->> 'by' = 'patient'
      AND EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
                    AND p.patient_id = app_rls.current_patient_id() AND p.status = 'cancelled'
                    AND p.updated_by = app_rls.current_user_id())
      -- One CANCEL event per cancellation (`cancelled` is terminal).
      AND NOT app_rls.own_appointment_has_cancel_event(appointment_events.appointment_id)));

DROP POLICY appointment_reschedule_proposals_update ON public.appointment_reschedule_proposals;
CREATE POLICY appointment_reschedule_proposals_update ON public.appointment_reschedule_proposals FOR UPDATE
  USING (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                   AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))
         OR (app_rls.scope() = 'patient' AND status = 'pending'
             AND EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                           AND p.patient_id = app_rls.current_patient_id()
                           AND p.status = 'cancelled' AND p.updated_by = app_rls.current_user_id())))
  WITH CHECK (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                        AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))
         OR (app_rls.scope() = 'patient' AND status = 'expired'
             AND EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_reschedule_proposals.appointment_id
                           AND p.patient_id = app_rls.current_patient_id()
                           AND p.status = 'cancelled' AND p.updated_by = app_rls.current_user_id())));

COMMIT;
