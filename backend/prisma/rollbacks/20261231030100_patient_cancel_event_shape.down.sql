-- Rollback of 20261231030100_patient_cancel_event_shape (#174).
-- The older rules stay: one CANCEL event per patient cancellation, written by
-- the patient, on their own cancelled appointment. No data is changed.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP POLICY IF EXISTS appointment_events_patient_cancel_shape ON public.appointment_events;
COMMIT;
