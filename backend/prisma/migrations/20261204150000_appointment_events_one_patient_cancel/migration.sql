-- One patient-attributed CANCEL event per appointment, enforced by the data
-- (#174, the #173 review residual L2).
--
-- 20261204140000_rls_patient_cancel_attribution lets a patient insert a CANCEL
-- event only while the appointment has none (`appointment_events_insert`,
-- through `app_rls.own_appointment_has_cancel_event`). That probe is a read
-- before the insert, and the helper is STABLE, so it sees the snapshot the
-- INSERT statement started with. Two ways past it, both reproduced under the
-- restricted runtime role:
--   * two concurrent patient-scope transactions (READ COMMITTED) each insert
--     the event: both probes see "none yet", both rows commit;
--   * ONE multi-row statement (INSERT ... VALUES (..), (..) or INSERT ...
--     SELECT): every row is checked against the statement's snapshot, so none
--     sees its siblings. No concurrency needed.
-- The API path cannot do either (patient-booking.repository.ts cancel() inserts
-- one event after a conditional UPDATE that holds the appointment's row lock to
-- commit), so the gap is at the database layer, which RLS is meant to backstop.
--
-- This index constrains ONLY rows that already must be unique: a CANCEL event
-- whose `detail.by` is 'patient'. The policy admits a patient's CANCEL event
-- only with exactly that `detail.by`, so every patient-inserted CANCEL row is
-- covered; staff and system CANCEL events (`detail` NULL, {"by":"clinic"},
-- {"resolution":..}, {"reasonCategory":..}) are outside the predicate and stay
-- unconstrained, so no business rule about staff cancellations changes. The only
-- writer of `detail.by = 'patient'` is cancel(), once per appointment (it follows
-- a compare-and-set into `cancelled`, which enforce_appointment_transition makes
-- terminal). A row with NULL `detail` or no `by` key is not indexed (NULL
-- predicate), which is the staff case above.
--
-- Fails closed on existing data: the guard below aborts with the offending
-- appointment ids before the build, inside the transaction, so a duplicate
-- leaves nothing behind (no INVALID index, unlike CONCURRENTLY). Pre-check, as
-- the owner, in every environment before deploying (must return no rows):
--   SELECT appointment_id, count(*) FROM public.appointment_events
--    WHERE action = 'cancel' AND detail ->> 'by' = 'patient'
--    GROUP BY appointment_id HAVING count(*) > 1;
--
-- Locks: a plain CREATE UNIQUE INDEX takes SHARE on appointment_events for the
-- build (reads continue; event inserts wait). CONCURRENTLY is not used: Prisma
-- sends a migration file as one multi-statement query, where PostgreSQL refuses
-- it ("cannot run inside a transaction block"), and a failed concurrent build
-- leaves an INVALID index to drop by hand. lock_timeout bounds the wait behind
-- a long transaction: if it expires the migration aborts cleanly; re-run.
--
-- Explicit BEGIN/COMMIT: Prisma does not wrap a PostgreSQL migration in a
-- transaction (see 20261127120000_r02_patient_clinical_files_deny).
-- Rollback: prisma/rollbacks/20261204150000_appointment_events_one_patient_cancel.down.sql.

BEGIN;

SET LOCAL lock_timeout = '10s';

DO $precheck$
DECLARE
  dupes text;
BEGIN
  SELECT string_agg(format('%s (%s)', appointment_id, n), ', ' ORDER BY appointment_id) INTO dupes
    FROM (SELECT appointment_id, count(*) AS n FROM public.appointment_events
           WHERE action = 'cancel' AND detail ->> 'by' = 'patient'
           GROUP BY appointment_id HAVING count(*) > 1) d;
  IF dupes IS NOT NULL THEN
    RAISE EXCEPTION 'appointment_events has more than one patient CANCEL event for: %', dupes
      USING HINT = 'Resolve the duplicates (an owner decision) before applying this migration.';
  END IF;
END
$precheck$;

CREATE UNIQUE INDEX "appointment_events_one_patient_cancel" ON "appointment_events"("appointment_id")
  WHERE action = 'cancel' AND detail ->> 'by' = 'patient';

COMMIT;
