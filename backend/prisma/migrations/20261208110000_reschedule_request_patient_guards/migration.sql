-- #86: appointment_reschedule_requests — what a patient-scoped statement may
-- insert, and which transitions any scope may make.
--
-- Before: `_insert` / `_update` admitted any row whose parent appointment is the
-- caller's (the patient branch of the policies' inlined clinical_writable), so a
-- patient-scoped statement could insert an already-decided request, set
-- `decided_by` / `decision_reason`, re-point `appointment_id` or
-- `requested_slot_id`, or move a terminal row. The API only ever does
-- pending -> withdrawn / superseded as the patient (patient-booking.repository.ts:
-- createRequest, supersedeStale / expireIfLapsed, withdraw, cancel), and
-- pending -> approved / rejected / superseded as staff, so this is defence in
-- depth: a false request state, not a booking change.
--
-- 1. `_insert` WITH CHECK gains a patient-scope term: status 'pending',
--    decided_at / decided_by / decision_reason NULL, requested_by NULL or the
--    caller's own user id. Other scopes: unchanged. (ALTER POLICY: catalog only.)
-- 2. BEFORE UPDATE trigger `appointment_reschedule_requests_a_patient_guard`,
--    active only under scope 'patient': the old row must be pending, the new
--    status withdrawn or superseded, decided_at set (the decision CHECK already
--    couples it), decided_by NULL, decision_reason NULL — or exactly 'expired'
--    on a superseded row, which is the reason the lazy expiry writes as the
--    patient (RESCHEDULE_REQUEST_EXPIRED_REASON in src/modules/appointments/services/patient-appointment.policy.ts, pinned to 'expired' by test/rls-reschedule-request-guards.e2e-spec.ts;
--    the issue's text says "NULL", but the application's expiry path under
--    patient scope sets this fixed value). Every other column — appointment_id,
--    requested_slot_id, requested_by, note, ... — must be unchanged, except
--    updated_at.
-- 3. BEFORE UPDATE trigger `appointment_reschedule_requests_b_transition_guard`
--    for EVERY scope (the issue's "general status-transition trigger"): a
--    terminal row (approved, rejected, withdrawn, superseded) never changes
--    again, except `updated_at` and the ON DELETE SET NULL referential action
--    clearing requested_by / decided_by. Every current application path updates
--    only `WHERE status = 'pending'` or after a FOR UPDATE status check, so none
--    is affected. Pending rows may move to any status here (staff approve /
--    reject / supersede, system sweep); the CHECK constraints keep the rest.
--
-- Hospital-scope approve / reject and system writes behave as before.
-- Trigger order: the two guards are named `_a_` / `_b_` so they run in that
-- order and before any later trigger that rewrites NEW; failure mode is closed.
--
-- Pending owner confirmation (restrictive defaults): the patient may write the
-- 'expired' decision_reason only; the transition guard applies to the system
-- scope as well, so a data repair of a terminal row needs the guard disabled
-- explicitly by the owner.
-- Rollback: prisma/rollbacks/20261208110000_reschedule_request_patient_guards.down.sql
BEGIN;

ALTER POLICY appointment_reschedule_requests_insert ON public.appointment_reschedule_requests
  WITH CHECK (
    (EXISTS (SELECT 1
               FROM public.appointments a
              WHERE a.id = appointment_reschedule_requests.appointment_id
                AND a.hospital_id = appointment_reschedule_requests.hospital_id
                AND CASE (SELECT app_rls.scope())
                      WHEN 'system'::text THEN true
                      WHEN 'hospital'::text THEN a.hospital_id = (SELECT app_rls.current_hospital_id())
                      WHEN 'patient'::text THEN a.patient_id = (SELECT app_rls.current_patient_id())
                      ELSE false
                    END))
    AND ((SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
         OR (status = 'pending'
             AND decided_at IS NULL
             AND decided_by IS NULL
             AND decision_reason IS NULL
             AND (requested_by IS NULL OR requested_by = (SELECT app_rls.current_user_id())))));

CREATE FUNCTION app_rls.appointment_reschedule_requests_patient_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF app_rls.scope() IS NOT DISTINCT FROM 'patient' THEN
    -- The ON DELETE SET NULL action of a deleted user (requested_by / decided_by only, to NULL) runs nested
    -- inside the referential trigger (pg_trigger_depth() > 1); a direct patient statement never reaches it.
    IF pg_trigger_depth() > 1
       AND (to_jsonb(NEW) - ARRAY['updated_at', 'requested_by', 'decided_by'])
           IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at', 'requested_by', 'decided_by'])
       AND (NEW.requested_by IS NULL OR NEW.requested_by IS NOT DISTINCT FROM OLD.requested_by)
       AND (NEW.decided_by IS NULL OR NEW.decided_by IS NOT DISTINCT FROM OLD.decided_by) THEN
      RETURN NEW;
    END IF;
    IF OLD.status IS DISTINCT FROM 'pending'
       OR NEW.status NOT IN ('withdrawn', 'superseded')
       OR NEW.decided_at IS NULL
       OR NEW.decided_by IS NOT NULL
       OR NOT (NEW.decision_reason IS NULL OR (NEW.status = 'superseded' AND NEW.decision_reason = 'expired'))
       OR (to_jsonb(NEW) - ARRAY['status', 'decided_at', 'decision_reason', 'updated_at'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_at', 'decision_reason', 'updated_at']) THEN
      RAISE EXCEPTION 'a patient may only withdraw or supersede their own pending reschedule request'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_rls.appointment_reschedule_requests_patient_guard() FROM PUBLIC;
CREATE TRIGGER appointment_reschedule_requests_a_patient_guard BEFORE UPDATE ON public.appointment_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION app_rls.appointment_reschedule_requests_patient_guard();

CREATE FUNCTION app_rls.appointment_reschedule_requests_transition_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF OLD.status IS DISTINCT FROM 'pending'
     AND ((to_jsonb(NEW) - ARRAY['updated_at', 'requested_by', 'decided_by'])
            IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at', 'requested_by', 'decided_by'])
          OR (NEW.requested_by IS DISTINCT FROM OLD.requested_by AND NEW.requested_by IS NOT NULL)
          OR (NEW.decided_by IS DISTINCT FROM OLD.decided_by AND NEW.decided_by IS NOT NULL)) THEN
    RAISE EXCEPTION 'a decided reschedule request does not change'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION app_rls.appointment_reschedule_requests_transition_guard() FROM PUBLIC;
CREATE TRIGGER appointment_reschedule_requests_b_transition_guard BEFORE UPDATE ON public.appointment_reschedule_requests
  FOR EACH ROW EXECUTE FUNCTION app_rls.appointment_reschedule_requests_transition_guard();

COMMIT;
