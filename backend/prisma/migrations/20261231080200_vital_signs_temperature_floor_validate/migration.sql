-- migration-risk: reviewed
-- risk: validates the CHECK added NOT VALID by 20261231080100; every row satisfied the narrower CHECK it replaced, so validation cannot fail
-- lock-impact: SHARE UPDATE EXCLUSIVE on patient_vital_signs for one scan: reads and writes go on; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, constraint reported as validated
--
-- Second step of 20261231080100, in a transaction of its own so that the
-- strong lock of the first is held only for the catalogue change.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.patient_vital_signs
  VALIDATE CONSTRAINT patient_vital_signs_temperature_range;

COMMIT;
