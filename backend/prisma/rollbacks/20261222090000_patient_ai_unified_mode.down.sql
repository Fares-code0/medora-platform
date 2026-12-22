-- Rollback of 20261222090000_patient_ai_unified_mode (#358).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the CHECK of 20261126120000_patient_ai (general | personal). Roll
-- the application back first: the newer build creates `unified` threads by
-- default. It REFUSES while any unified thread exists, soft-deleted ones
-- included. Do not rewrite those rows to `general`: their turns may hold
-- record data, and a general thread survives an account unlink (R-04).
-- What happens to them is a data decision to take first.
--
-- The older build deletes only `personal` threads on an account unlink. While it
-- runs next to unified rows (after an application rollback, or during a rolling
-- deploy), an unlink leaves them readable: hold unlinks for that window.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.ai_conversations IN ACCESS EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.ai_conversations WHERE patient_mode = 'unified') THEN
    RAISE EXCEPTION 'ai_conversations holds unified patient threads; refusing to narrow patient_mode';
  END IF;
END
$guard$;

ALTER TABLE public.ai_conversations
  DROP CONSTRAINT ai_conversations_patient_mode_check,
  ADD CONSTRAINT ai_conversations_patient_mode_check
  CHECK (
    patient_mode IS NULL
    OR (
      patient_mode IN ('general', 'personal')
      AND context_mode = 'general'
      AND patient_id IS NULL
      AND hospital_id IS NULL
      AND hospital_medical_record_id IS NULL
      AND ref_public_id IS NULL
    )
  );

COMMIT;
