-- migration-risk: reviewed
-- risk: replaces one CHECK on patient_vital_signs with a strictly wider one (lower bound 30 -> 25 degrees C); every existing row satisfies the old CHECK, so it satisfies the new one; no column, index, policy or row is changed
-- lock-impact: ACCESS EXCLUSIVE on patient_vital_signs for a catalogue change without a scan (NOT VALID; validated by 20261230091100); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback, boundary values (test/db-derived-state.e2e-spec.ts)
--
-- The API and the web form accept a body temperature from 25 degrees C, the
-- table from 30. A reading between the two passed validation and was then
-- refused by the database, so a severe hypothermia reading could not be
-- recorded. The table now accepts what the contract accepts; the upper bound
-- (45) already agreed.
--
-- Rollback: prisma/rollbacks/20261230091000_vital_signs_temperature_floor.down.sql
-- (refuses while a reading below 30 exists).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.patient_vital_signs
  DROP CONSTRAINT patient_vital_signs_temperature_range,
  ADD CONSTRAINT patient_vital_signs_temperature_range
  CHECK (temperature_c >= 25 AND temperature_c <= 45) NOT VALID;

COMMIT;
