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
-- One statement, so the table is never without the constraint. Every
-- existing value (NULL, 'general', 'personal') satisfies the new CHECK.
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
