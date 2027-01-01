-- #174 (owner decision of 2026-12-10, L1): the CANCEL event a patient writes has
-- a fixed set of fields and values. Until now its reason, actor name, previous
-- status, time and any extra `detail` key were free text for the database.
--
-- One RESTRICTIVE policy for scope `patient`, on top of
-- `appointment_events_insert` (who, which appointment, one event only), which is
-- not changed. It asks for what the application's cancel() writes and nothing
-- else (patient-booking.repository.ts):
--   * detail       exactly {"by": "patient", "reasonCode": <code>}, the code from
--                  the closed list CANCEL_REASON_CODES;
--   * reason       `patient:<same code>`, optionally ` — <the patient's note>`,
--                  and equal to the appointment's own cancelled_reason. The note
--                  stays the patient's words; the column holds 300 characters;
--   * from_status  a status a patient may cancel from (PATIENT_CANCELLABLE);
--   * actor_name   the account's own display name, its public id, or 'Patient';
--   * occurred_at  within 15 minutes of the database's clock, the furthest the
--                  signed tenant context allows the two clocks to differ.
-- Staff and system events are not touched, and staff may still record more than
-- one CANCEL event (owner decision of 2026-12-10). The policy is checked on new
-- rows only; no stored event is read or changed.
--
-- Adding a reason code to the application needs a new migration as well:
-- test/rls-clinical-write-policies.e2e-spec.ts tries every code of that list.
--
-- Locks: ACCESS EXCLUSIVE on appointment_events for the catalogue change only.
-- Rollback: prisma/rollbacks/20261231030100_patient_cancel_event_shape.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE POLICY appointment_events_patient_cancel_shape ON public.appointment_events
  AS RESTRICTIVE FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) IS DISTINCT FROM 'patient'
    OR (
      detail ->> 'reasonCode' IN
        ('schedule_conflict', 'feeling_better', 'booked_elsewhere', 'transport', 'cost', 'other')
      AND detail = jsonb_build_object('by', 'patient', 'reasonCode', detail ->> 'reasonCode')
      AND (reason = 'patient:' || (detail ->> 'reasonCode')
           OR starts_with(reason, 'patient:' || (detail ->> 'reasonCode') || ' — '))
      AND from_status IN ('pending', 'scheduled', 'confirmed', 'rescheduled', 'awaiting-patient')
      AND occurred_at BETWEEN now() - interval '15 minutes' AND now() + interval '15 minutes'
      AND EXISTS (SELECT 1 FROM public.appointments p
                   WHERE p.id = appointment_events.appointment_id
                     AND p.cancelled_reason = appointment_events.reason)
      AND (actor_name = 'Patient'
           OR EXISTS (SELECT 1 FROM public.users u
                       WHERE u.id = (SELECT app_rls.current_user_id())
                         AND appointment_events.actor_name IN (u.display_name, u.public_id)))));

COMMIT;
