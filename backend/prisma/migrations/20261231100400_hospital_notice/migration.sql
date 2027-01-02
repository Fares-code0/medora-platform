-- migration-risk: reviewed
-- risk: replaces one CHECK on notifications by a wider one and adds a foreign key; changes no row, and every existing row satisfies both
-- lock-impact: ACCESS EXCLUSIVE on notifications and SHARE ROW EXCLUSIVE on hospitals, for the catalogue change and two checks of every row of notifications, one per constraint (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback (clean and refused) and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- A notice can belong to a hospital and to no patient (ADR-065, D-065-03).
--
-- A notice carried a hospital only together with a patient's record there. The
-- daily summary of a hospital's open critical results is about no patient, and
-- has to be read by the people who work there now, as every other notice of a
-- hospital: `notifications_own_hospital` already decides that by hospital_id.
--
-- The record was what tied hospital_id to an existing hospital, so the column
-- gets a foreign key of its own.
--
-- Rollback: prisma/rollbacks/20261231100400_hospital_notice.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Of no hospital; or of a hospital and no patient; or of a patient's record there.
ALTER TABLE public.notifications
  DROP CONSTRAINT notifications_hospital_scope_pair_check,
  ADD CONSTRAINT notifications_hospital_scope_pair_check CHECK (
    CASE WHEN hospital_medical_record_id IS NULL
         THEN hospital_id IS NULL OR patient_id IS NULL
         ELSE hospital_id IS NOT NULL AND patient_id IS NOT NULL
    END),
  ADD CONSTRAINT notifications_hospital_id_fkey
    FOREIGN KEY (hospital_id) REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT;

COMMIT;
