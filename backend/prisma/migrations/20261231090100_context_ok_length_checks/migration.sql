-- migration-risk: reviewed
-- risk: replaces the body of app_rls.context_ok(), the check every row-level policy depends on; one condition changes in form, not in what it allows. Signature, owner, volatility, SECURITY DEFINER, search path and grants are unchanged, and no table, row, index, constraint, policy or trigger is touched
-- lock-impact: a catalogue change on one function; no table lock. Sessions pick up the new body at their next call
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback and re-install with the catalogue row compared, and the previous body compared with this one on several hundred contexts (test/rls-context-ok-lengths.e2e-spec.ts)
--
-- app_rls.context_ok() decides whether the tenant context of a statement was
-- signed by the application (20261205190000). It runs several times in most
-- statements. A large part of its cost was the three patterns that check the
-- form of the signature, because each one also counted characters.
--
-- Here each pattern only checks which characters are allowed, and the length
-- is a test of its own beside it. The rules are the same as before:
--   * key id: exactly 16 lower-case hexadecimal characters;
--   * expiry: 1 to 12 digits;
--   * MAC: exactly 64 lower-case hexadecimal characters.
-- A pattern and its length test belong together: do not remove one of them.
--
-- Everything else in the function is the text of 20261205190000, unchanged.
-- This makes each check cheaper. It does not change how often the check runs, so
-- it does not solve #175 (badge counts under load), and it does not concern #554
-- (a performance dataset with several hospitals). Both stay open.
--
-- Rollback: prisma/rollbacks/20261231090100_context_ok_length_checks.down.sql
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
     OR v_parts[2] !~ '^[0-9a-f]+$' OR octet_length(v_parts[2]) <> 16 OR v_parts[3] !~ '^[0-9]+$' OR octet_length(v_parts[3]) > 12
     OR v_parts[4] !~ '^[0-9a-f]+$' OR octet_length(v_parts[4]) <> 64 THEN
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
