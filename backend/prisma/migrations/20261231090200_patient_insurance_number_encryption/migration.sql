-- migration-risk: reviewed
-- risk: adds two nullable columns and allows NULL in policy_number, all without a table rewrite; no row is changed. blocking-index and validate-separately are accepted here: the application has no route that writes patient_insurance, every existing row satisfies the CHECKs, and the unique index starts with only NULL digests, so neither can fail on existing data; a new trigger refuses an UPDATE of the two new columns outside scope `system`, except by the owner, which no route does
-- lock-impact: ACCESS EXCLUSIVE on patient_insurance for one scan and one index build of a table with at most a few rows per patient; the readers are the patient's own insurance, booking and the assistant context; lock_timeout 5s bounds the wait for the lock
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, install over existing rows, rollback, refused rollback, re-apply (test/insurance-encryption.e2e-spec.ts)
--
-- The insurance number was stored in plain text. This is the expand step of
-- its encryption (owner decision of 2026-12-31, #410):
--
--   policy_number_enc   the number, AES-256-GCM (EnvelopeService), bound to
--                       the row and the patient
--   policy_number_hash  keyed digest of patient and number, so that the unique
--                       rule survives a ciphertext that differs every time
--
-- The database holds no key, so this migration encrypts nothing: existing rows
-- stay plain until an operator runs `npm run insurance:encrypt`
-- (backend/docs/PRODUCTION_SETUP.md §2.2). The previous build keeps working
-- on this schema until that command clears the plain column.
--
-- Row-Level Security and grants are unchanged: they apply to the row, and the
-- new columns are in it. A trigger adds one rule: only the maintenance commands
-- (scope `system`, or the owner) change a stored ciphertext or digest.
--
-- Rollback: prisma/rollbacks/20261231090200_patient_insurance_number_encryption.down.sql
-- (refuses while a number exists only in encrypted form).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.patient_insurance
  ADD COLUMN policy_number_enc bytea,
  ADD COLUMN policy_number_hash varchar(64),
  ALTER COLUMN policy_number DROP NOT NULL,
  ADD CONSTRAINT patient_insurance_policy_number_present
    CHECK (policy_number IS NOT NULL OR policy_number_enc IS NOT NULL),
  ADD CONSTRAINT patient_insurance_policy_number_sealed_together
    CHECK ((policy_number_enc IS NULL) = (policy_number_hash IS NULL)),
  ADD CONSTRAINT patient_insurance_policy_number_hash_format
    CHECK (policy_number_hash ~ '^[0-9a-f]{64}$');

CREATE UNIQUE INDEX patient_insurance_patient_id_policy_number_hash_key
  ON public.patient_insurance (patient_id, policy_number_hash)
  WHERE deleted_at IS NULL;

-- updated_at decides which policy is shown when none is active, so encrypting
-- a number again (the backfill, a key rotation) must not change it. The trigger
-- now skips an update that only encrypts or clears the stored number, and only
-- for the owner and under scope `system`, which those commands use. Any other
-- change moves updated_at. An application write still sets updated_at itself,
-- and that change is kept.
DROP TRIGGER patient_insurance_set_updated_at ON public.patient_insurance;
CREATE TRIGGER patient_insurance_set_updated_at
  BEFORE UPDATE ON public.patient_insurance
  FOR EACH ROW
  WHEN (
    (to_jsonb(NEW) - ARRAY['policy_number', 'policy_number_enc', 'policy_number_hash'])
      IS DISTINCT FROM
    (to_jsonb(OLD) - ARRAY['policy_number', 'policy_number_enc', 'policy_number_hash'])
    OR (NEW.policy_number IS NOT NULL AND NEW.policy_number IS DISTINCT FROM OLD.policy_number)
    OR (row_security_active('public.patient_insurance') AND app_rls.scope() IS DISTINCT FROM 'system')
  )
  EXECUTE FUNCTION public.set_updated_at();

-- After the plain number is cleared the ciphertext is the only copy, so a
-- stored ciphertext and its digest change only through the maintenance
-- commands. No route writes this table; one that must replace a number under
-- another scope needs its own rule here. Like a policy this concerns only a
-- role that Row-Level Security applies to; `row_security_active` is about the
-- caller, so the function is SECURITY INVOKER.
CREATE FUNCTION public.patient_insurance_number_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'patient_insurance: the encrypted number changes only through a maintenance command'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.patient_insurance_number_guard() FROM PUBLIC;

CREATE TRIGGER patient_insurance_number_guard
  BEFORE UPDATE ON public.patient_insurance
  FOR EACH ROW
  WHEN (
    NEW.policy_number_enc IS DISTINCT FROM OLD.policy_number_enc
    OR NEW.policy_number_hash IS DISTINCT FROM OLD.policy_number_hash
  )
  EXECUTE FUNCTION public.patient_insurance_number_guard();

COMMIT;
