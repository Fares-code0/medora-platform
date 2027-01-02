-- migration-risk: reviewed
-- risk: replaces one CHECK on patient_vital_signs with a strictly wider one (lower bound 30 -> 25 degrees C); every existing row satisfies the old CHECK, so it satisfies the new one; no column, index, policy or row is changed
-- lock-impact: ACCESS EXCLUSIVE on patient_vital_signs for a catalogue change without a scan (NOT VALID; validated by 20261231080200); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback, boundary values (the tests are in the commit that added this folder)
--
-- The API and the web form accept a body temperature from 25 degrees C, the
-- table from 30, so a reading between the two passes validation and is then
-- refused by the database. This change would make the table accept what the
-- contract accepts; the upper bound (45) already agrees.
--
-- NOT INSTALLED: it waits for clinical validation. See README.md here.
--
-- Rollback: prisma/pending/20261231080100_vital_signs_temperature_floor.down.sql
-- (refuses while a reading below 30 exists).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.patient_vital_signs
  DROP CONSTRAINT patient_vital_signs_temperature_range,
  ADD CONSTRAINT patient_vital_signs_temperature_range
  CHECK (temperature_c >= 25 AND temperature_c <= 45) NOT VALID;

COMMIT;
