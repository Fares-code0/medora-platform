-- Rollback of 20261231090100_context_ok_length_checks.
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the function text of 20261205190000 byte for byte. Both texts accept
-- the same contexts, so this can run while the application is serving; the
-- check only becomes slower again. The key, the grants and the policies are not
-- touched.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION app_rls.context_ok() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_scope text := COALESCE(current_setting('app.scope', true), '');
  v_hospital text := COALESCE(current_setting('app.hospital_id', true), '');
  v_user text := COALESCE(current_setting('app.user_id', true), '');
  v_patient text := COALESCE(current_setting('app.patient_id', true), '');
  v_registering text := COALESCE(current_setting('app.registering_patient', true), '');
  v_sig text := COALESCE(current_setting('app.ctx_sig', true), '');
  v_parts text[];
  v_exp bigint;
  v_now bigint;
  v_key bytea;
BEGIN
  -- No context at all: nothing is claimed (the permissive policies fail closed).
  IF v_scope = '' AND v_hospital = '' AND v_user = '' AND v_patient = '' AND v_registering = '' THEN
    RETURN true;
  END IF;
  -- Rollout: no key installed yet, signing not enforced.
  IF NOT EXISTS (SELECT 1 FROM app_rls_private.context_key) THEN
    RETURN true;
  END IF;

  v_parts := string_to_array(v_sig, '.');
  IF COALESCE(array_length(v_parts, 1), 0) <> 4 OR v_parts[1] <> 'v1'
     OR v_parts[2] !~ '^[0-9a-f]{16}$' OR v_parts[3] !~ '^[0-9]{1,12}$' OR v_parts[4] !~ '^[0-9a-f]{64}$' THEN
    RETURN false;
  END IF;
  v_exp := v_parts[3]::bigint;
  v_now := extract(epoch FROM statement_timestamp())::bigint;
  -- Expired, or valid for longer than any signature the application issues
  -- (300 s) plus clock skew.
  IF v_exp < v_now OR v_exp > v_now + 900 THEN
    RETURN false;
  END IF;

  SELECT k.key INTO v_key FROM app_rls_private.context_key k
   WHERE k.key_id = v_parts[2] AND k.retired_at IS NULL;
  IF v_key IS NULL THEN
    RETURN false;
  END IF;

  RETURN encode(public.hmac(
           convert_to(concat_ws(chr(31), 'v1', v_parts[2], v_parts[3],
                                v_scope, v_hospital, v_user, v_patient, v_registering), 'UTF8'),
           v_key, 'sha256'), 'hex') = v_parts[4];
END
$fn$;

COMMIT;
