-- migration-risk: reviewed
-- risk: validates the CHECK added NOT VALID by 20261231060000; that migration set with_patient to false on every existing row, so validation cannot fail
-- lock-impact: SHARE UPDATE EXCLUSIVE on conversations for one scan: reads and writes go on; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19: fresh install, constraint reported as validated
--
-- Second step of 20261231060000 (#203), in a transaction of its own so that
-- the strong lock of the first is held only for the catalogue changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.conversations VALIDATE CONSTRAINT conversations_with_patient_scope_check;

COMMIT;
