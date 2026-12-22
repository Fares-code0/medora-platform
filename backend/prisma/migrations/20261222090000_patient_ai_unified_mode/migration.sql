-- migration-risk: reviewed
-- risk: replaces one CHECK on ai_conversations with a strictly wider one ('unified' added to the patient_mode vocabulary); every existing row satisfies the old CHECK, so it satisfies the new one and validation cannot fail; no column, index, policy or row is changed
-- lock-impact: ACCESS EXCLUSIVE on ai_conversations for one ALTER TABLE: a catalog change plus one validating scan, no table rewrite; lock_timeout 5s. NOT VALID + VALIDATE is not used: it would shorten the lock but the scan is short (see rehearsal)
-- rehearsal: disposable PostgreSQL 19, database migrated to main plus 300k synthetic ai_conversations rows (50 MB): ALTER TABLE 35 ms, relfilenode unchanged (no rewrite), CHECK validated; rollback 37 ms, and refused while a unified thread exists
--
-- ADR-050 amendment (2026-12-12): Medora AI, one patient assistant.
--
-- A patient thread created from now on is `unified`: the server decides,
-- per message, which approved patient-facing categories (if any) to read.
-- Threads created before stay `general` or `personal` and keep their
-- original behaviour; no existing row is touched.
--
-- The only change is the vocabulary of the existing CHECK. Every other
-- clause is identical to `20261126120000_patient_ai`: a patient thread
-- still has `context_mode = 'general'` and never binds a patient, a
-- hospital chart or a reference — a unified thread's context is resolved
-- from the session each turn, exactly like a personal one's.
--
-- One ALTER TABLE, so the table is never without the constraint. Every
-- existing value (NULL, 'general', 'personal') satisfies the new CHECK.
--
-- Rollback: prisma/rollbacks/20261222090000_patient_ai_unified_mode.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.ai_conversations
  DROP CONSTRAINT ai_conversations_patient_mode_check,
  ADD CONSTRAINT ai_conversations_patient_mode_check
  CHECK (
    patient_mode IS NULL
    OR (
      patient_mode IN ('general', 'personal', 'unified')
      AND context_mode = 'general'
      AND patient_id IS NULL
      AND hospital_id IS NULL
      AND hospital_medical_record_id IS NULL
      AND ref_public_id IS NULL
    )
  );

COMMIT;
