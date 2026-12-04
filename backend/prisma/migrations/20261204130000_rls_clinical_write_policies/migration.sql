-- RLS write policies for the clinical tree (#69, #85).
--
-- #69: under scope `patient`, the clinical parents, `patients` and the identity
-- children were writable: `clinical_writable` admitted `p_patient =
-- current_patient_id()`, and `patients_update` / the identity children admitted
-- the patient's own row. No approved feature lets a patient author clinical data.
-- The only patient-scope writes the backend performs are the cancel transaction
-- (`patient-booking.repository.ts` `cancel()`): an `appointments` UPDATE, a
-- CANCEL `appointment_events` INSERT, and a `pending → expired`
-- `appointment_reschedule_proposals` UPDATE (and the reschedule *requests*,
-- issue #86, untouched here). Booking runs under the slot hospital's scope and
-- account linking under the hospital admin's / system scope.
--
-- #85: the 20 clinical children and the 3 identity children were one
-- `FOR ALL` policy over parent *visibility*, so a controlled-access reader
-- (ACTIVE exceptional grant, APPROVED information request) of another hospital
-- could write the source hospital's chart. Writes now follow parent
-- *writability*: own hospital or system.
--
-- What changes:
-- * New `app_rls.clinical_staff_writable(hospital, patient)`: system, or the
--   caller's own hospital. No patient branch, no controlled access.
--   `app_rls.clinical_writable` is NOT changed: `conversations_insert`,
--   `notifications_insert`, `ai_conversations_insert` and the
--   `appointment_reschedule_requests` policies (#86) still use it.
-- * 16 clinical parents: `_insert`, `_update`, `_delete` rebuilt on the new
--   function. `appointments`: same, plus a patient UPDATE limited by WITH CHECK
--   to `status = 'cancelled'` on the patient's own row, and a BEFORE UPDATE
--   trigger that, under scope `patient` only, refuses a change to any column
--   other than those the cancel UPDATE writes (and any change to a row that is
--   already cancelled, bar the nested `cancelled_by` stamp); the policy also
--   pins `updated_by`/`cancelled_by` to the caller. A second trigger limits a
--   patient's proposal UPDATE to `status`.
-- * 19 clinical children: `<child>_via_<parent>` (FOR ALL) replaced by
--   `<child>_read` (parent visible, as before) and `_insert`/`_update`/`_delete`
--   (parent exists AND is staff-writable). Exceptions: `appointment_events`
--   admits a patient INSERT of a CANCEL event; `appointment_reschedule_proposals`
--   admits a patient UPDATE `pending → expired`.
-- * `patients_update`: patient branch removed. Identity children: `_read` as
--   before; writes need an own-hospital Hospital Medical Record (the hospital
--   branch of `patients_update`) or system.
-- * Hospital, system and platform write behaviour is unchanged for every table.
--
-- Explicit BEGIN/COMMIT: Prisma does not wrap a PostgreSQL migration in a
-- transaction, and a failure after a DROP POLICY would leave a table open or
-- unreadable.
--
-- Before applying in any environment: run prisma/roles/rls-clinical-write-preapply-check.sql.
-- Rollback: prisma/rollbacks/20261204130000_rls_clinical_write_policies.down.sql.
-- Runbook: docs/multi-hospital/DATABASE_ROLES.md §5.

BEGIN;

-- The write rule for a clinical row, without any patient branch: own hospital
-- only (controlled access is read-only), or system.
CREATE FUNCTION app_rls.clinical_staff_writable(p_hospital uuid, p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE app_rls.scope()
           WHEN 'system'   THEN true
           WHEN 'hospital' THEN p_hospital = app_rls.current_hospital_id()
           ELSE false
         END
$fn$;

-- ── Clinical parents (not appointments) ──────────────────────────────────
DO $parents$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'lab_orders','medical_records','patient_doctor_assignments','prescriptions',
    'hospital_medical_record_conditions','patient_allergies','patient_clinical_alerts','patient_documents',
    'patient_medical_history','patient_medications','patient_notes','patient_studies','patient_vital_signs',
    'hospital_medical_records','queue_entries','waiting_room_entries']
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_insert', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_update', t);
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_delete', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (app_rls.clinical_staff_writable(hospital_id, patient_id))',
      t || '_insert', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (app_rls.clinical_staff_writable(hospital_id, patient_id)) WITH CHECK (app_rls.clinical_staff_writable(hospital_id, patient_id))',
      t || '_update', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE USING (app_rls.clinical_staff_writable(hospital_id, patient_id))',
      t || '_delete', t);
  END LOOP;
END
$parents$;

-- ── appointments: staff write; a patient may only cancel their own ───────
DROP POLICY appointments_insert ON public.appointments;
DROP POLICY appointments_update ON public.appointments;
DROP POLICY appointments_delete ON public.appointments;
CREATE POLICY appointments_insert ON public.appointments FOR INSERT
  WITH CHECK (app_rls.clinical_staff_writable(hospital_id, patient_id));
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
CREATE POLICY appointments_delete ON public.appointments FOR DELETE
  USING (app_rls.clinical_staff_writable(hospital_id, patient_id));

-- A policy cannot compare OLD and NEW, so the column limit is a trigger. It
-- runs only under scope `patient`; every other scope returns at once.
-- Allowed columns on a first cancellation are the ones the cancel UPDATE writes:
-- `status`, `cancelled_reason`, `updated_by` (patient-booking.repository.ts
-- cancel()), `updated_at` (Prisma @updatedAt and `set_updated_at`), and
-- `cancelled_by` (the nested UPDATE of `record_appointment_canceller`, an
-- invoker trigger that fires from the CANCEL event INSERT). On a row that is
-- ALREADY cancelled (`enforce_appointment_transition` ignores cancelled ->
-- cancelled) a patient may change nothing but `updated_at` and `cancelled_by`
-- going NULL -> their own user id (the nested stamp), and only on a row the
-- patient themselves cancelled (`updated_by` is their user id, as the cancel
-- UPDATE just wrote it), so a staff cancellation cannot be re-attributed.
--
-- TRIGGER ORDER (important): this guard relies on PostgreSQL firing BEFORE ROW
-- triggers of the same event in NAME order. It is named `_a_` so it sorts before
-- `appointments_derive_columns` (which derives `cancelled_at` and `ends_at`),
-- so a patient-supplied value for either is refused rather than derived over.
-- A future BEFORE UPDATE trigger that writes NEW on this table must sort AFTER
-- `appointments_a_patient_cancel_guard`. The failure mode is closed: if a
-- trigger that rewrites a column ran first, the guard would see the changed
-- column and refuse the patient's cancel (42501); it can never admit more.
CREATE FUNCTION app_rls.appointments_patient_cancel_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF app_rls.scope() IS NOT DISTINCT FROM 'patient' THEN
    IF OLD.status = 'cancelled' THEN
      IF (to_jsonb(NEW) - ARRAY['updated_at', 'cancelled_by']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['updated_at', 'cancelled_by'])
         OR (NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by
             -- COALESCE: a NULL comparison (no user id, or NULL updated_by)
             -- must refuse, never fall through as "not refused".
             AND NOT COALESCE(OLD.cancelled_by IS NULL AND NEW.cancelled_by = app_rls.current_user_id()
                              AND OLD.updated_by = app_rls.current_user_id(), false)) THEN
        RAISE EXCEPTION 'a patient may not change an appointment that is already cancelled'
          USING ERRCODE = '42501';
      END IF;
    ELSIF (to_jsonb(NEW) - ARRAY['status', 'cancelled_reason', 'updated_by', 'updated_at', 'cancelled_by'])
          IS DISTINCT FROM
          (to_jsonb(OLD) - ARRAY['status', 'cancelled_reason', 'updated_by', 'updated_at', 'cancelled_by']) THEN
      RAISE EXCEPTION 'a patient may change only the cancellation columns of an appointment'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER appointments_a_patient_cancel_guard BEFORE UPDATE ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION app_rls.appointments_patient_cancel_guard();

-- ── Children of the clinical parents ─────────────────────────────────────
DO $children$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('record_allergies','record_id','medical_records'),('record_attachments','record_id','medical_records'),
    ('record_diagnoses','record_id','medical_records'),('record_issue_reports','record_id','medical_records'),
    ('record_medications','record_id','medical_records'),('record_notes','record_id','medical_records'),
    ('record_timeline_events','record_id','medical_records'),('record_treatment_plan_items','record_id','medical_records'),
    ('record_versions','record_id','medical_records'),
    ('lab_results','lab_order_id','lab_orders'),('lab_specimens','lab_order_id','lab_orders'),
    ('lab_attachments','lab_order_id','lab_orders'),('lab_timeline_events','lab_order_id','lab_orders'),
    ('prescription_history_entries','prescription_id','prescriptions'),('prescription_notes','prescription_id','prescriptions'),
    ('prescription_safety_warnings','prescription_id','prescriptions'),('prescription_timeline_events','prescription_id','prescriptions'),
    ('appointment_events','appointment_id','appointments'),('appointment_reschedule_proposals','appointment_id','appointments')
  ) AS m(child, fk, parent)
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', r.child || '_via_' || r.parent, r.child);
    -- Parent visible: the parent's own SELECT policy applies inside the EXISTS.
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I))',
      r.child || '_read', r.child, r.parent, r.child, r.fk);
    -- Parent writable: own hospital or system, never controlled access, never patient.
    -- appointment_events / appointment_reschedule_proposals add their patient
    -- exception below.
    IF r.child = 'appointment_events' THEN
      CONTINUE;
    END IF;
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id)))',
      r.child || '_insert', r.child, r.parent, r.child, r.fk);
    IF r.child <> 'appointment_reschedule_proposals' THEN
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR UPDATE USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id))) WITH CHECK (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id)))',
        r.child || '_update', r.child, r.parent, r.child, r.fk, r.parent, r.child, r.fk);
    END IF;
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE USING (EXISTS (SELECT 1 FROM public.%I p WHERE p.id = %I.%I AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id)))',
      r.child || '_delete', r.child, r.parent, r.child, r.fk);
  END LOOP;
END
$children$;

-- appointment_events: staff write as above, plus a patient INSERT of the CANCEL
-- event on the patient's own appointment (actor NULL or the patient's account).
-- No patient UPDATE or DELETE.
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
CREATE POLICY appointment_events_update ON public.appointment_events FOR UPDATE
  USING (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
                   AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id)))
  WITH CHECK (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
                        AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id)));
CREATE POLICY appointment_events_delete ON public.appointment_events FOR DELETE
  USING (EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = appointment_events.appointment_id
                   AND app_rls.clinical_staff_writable(p.hospital_id, p.patient_id)));

-- appointment_reschedule_proposals: staff write as above, plus a patient UPDATE
-- of the patient's own pending proposal to `expired`. No patient INSERT or DELETE.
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

-- A patient's proposal UPDATE may change only `status` (checked above) and
-- `updated_at`; nothing else of the proposal (slots, appointment, proposer).
-- Same name-order reliance as the appointments guard: named `_a_` to sort before
-- `appointment_reschedule_proposals_set_updated_at`; a future BEFORE UPDATE
-- trigger writing NEW here must sort after it. Failure mode is closed.
CREATE FUNCTION app_rls.appointment_reschedule_proposals_patient_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF app_rls.scope() IS NOT DISTINCT FROM 'patient'
     AND (to_jsonb(NEW) - ARRAY['status', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'updated_at']) THEN
    RAISE EXCEPTION 'a patient may change only the status of a reschedule proposal'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER appointment_reschedule_proposals_a_patient_guard BEFORE UPDATE ON public.appointment_reschedule_proposals
  FOR EACH ROW EXECUTE FUNCTION app_rls.appointment_reschedule_proposals_patient_guard();

-- ── patients and the identity children: no patient write ─────────────────
DROP POLICY patients_update ON public.patients;
CREATE POLICY patients_update ON public.patients FOR UPDATE USING (
  app_rls.scope() = 'system'
  OR (app_rls.scope() = 'hospital'
      AND EXISTS (SELECT 1 FROM public.hospital_medical_records h
                   WHERE h.patient_id = patients.id AND h.hospital_id = app_rls.current_hospital_id())));

DO $identity_children$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_emergency_contacts','patient_insurance','patient_chronic_conditions'] LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', t || '_via_patient', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT USING (EXISTS (SELECT 1 FROM public.patients p WHERE p.id = %I.patient_id))',
      t || '_read', t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (app_rls.scope() = ''system'' OR (app_rls.scope() = ''hospital'' AND EXISTS (SELECT 1 FROM public.hospital_medical_records h WHERE h.patient_id = %I.patient_id AND h.hospital_id = app_rls.current_hospital_id())))',
      t || '_insert', t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE USING (app_rls.scope() = ''system'' OR (app_rls.scope() = ''hospital'' AND EXISTS (SELECT 1 FROM public.hospital_medical_records h WHERE h.patient_id = %I.patient_id AND h.hospital_id = app_rls.current_hospital_id()))) WITH CHECK (app_rls.scope() = ''system'' OR (app_rls.scope() = ''hospital'' AND EXISTS (SELECT 1 FROM public.hospital_medical_records h WHERE h.patient_id = %I.patient_id AND h.hospital_id = app_rls.current_hospital_id())))',
      t || '_update', t, t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE USING (app_rls.scope() = ''system'' OR (app_rls.scope() = ''hospital'' AND EXISTS (SELECT 1 FROM public.hospital_medical_records h WHERE h.patient_id = %I.patient_id AND h.hospital_id = app_rls.current_hospital_id())))',
      t || '_delete', t, t);
  END LOOP;
END
$identity_children$;

COMMIT;
