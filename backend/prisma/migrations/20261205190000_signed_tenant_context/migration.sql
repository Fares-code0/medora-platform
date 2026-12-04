-- Signed tenant context (owner decision D-01; database security audit
-- 2026-11-28, F-01, F-08, F-13).
--
-- Until now every RLS helper trusted `app.scope` / `app.hospital_id` /
-- `app.user_id` / `app.patient_id` / `app.registering_patient`, and any SQL
-- running as the runtime role could write them with `set_config` — claim
-- `system`, any hospital, patient or user. The application now signs what it
-- sets (src/shared/database/tenant-context.ts):
--
--   app.ctx_sig = 'v1.' || key_id || '.' || exp || '.' ||
--                 hex(HMAC-SHA256(key, 'v1' US key_id US exp US scope US hospital_id
--                                      US user_id US patient_id US registering_patient))
--   (US = chr(31); exp = epoch seconds; key_id = hex of the first 8 bytes of SHA-256(key))
--
-- and the database verifies it:
--
--   * `app_rls_private.context_key` holds the key(s). Owner-only schema: the
--     runtime role can neither read nor write it. The operator installs a
--     key with prisma/roles/provision-context-key.sql — never a migration.
--   * `app_rls.context_ok()` (SECURITY DEFINER, search_path pinned) is true
--     when no context setting is present (the existing policies already fail
--     closed for that), or when no key is installed at all (rollout: signing
--     not yet enforced — the production boot check refuses to start in that
--     state), or when the signature verifies with a non-retired key and has
--     not expired. False otherwise: forged, tampered, replayed with altered
--     fields, expired, unknown key, malformed.
--   * ONE RESTRICTIVE policy per RLS table, `signed_tenant_context`,
--     `USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)`, same
--     WITH CHECK. The scalar sub-select makes it an InitPlan: verified once
--     per statement, not per row. (Written as `IS NOT NULL` rather than the
--     bare boolean because the planner estimates a bare boolean security
--     qual at 50% selectivity, halving every row estimate on every RLS table;
--     `IS NOT NULL` is estimated at 99.5%, so plans do not change.)
--     It is ANDed with every existing policy, so it only takes access away. Installed by iterating the catalog now, so tables other
--     workstreams added in earlier slots are covered;
--     `app_rls_private.ensure_signed_context_policies()` covers a later one
--     (and test/db-privilege-signed-context.e2e-spec.ts fails while any RLS
--     table lacks it).
--
-- Key rotation: install the new key (both verify), roll the application to
-- the new DATABASE_CONTEXT_KEY, retire the old one
-- (`app_rls_private.retire_context_key`). Every install / retire is recorded
-- in app_rls_private.privileged_operations.
--
-- Also: EXECUTE on every `app_rls` function is taken from PUBLIC and given to
-- the roles that use the schema (the provisioned runtime and maintenance
-- roles) — two SECURITY DEFINER helpers were still executable by PUBLIC.

BEGIN;

DO $pgcrypto$
BEGIN
  IF to_regprocedure('public.hmac(bytea, bytea, text)') IS NULL THEN
    RAISE EXCEPTION 'signed_tenant_context: pgcrypto''s public.hmac(bytea, bytea, text) is required';
  END IF;
END
$pgcrypto$;

CREATE SCHEMA IF NOT EXISTS app_rls_private;
REVOKE ALL ON SCHEMA app_rls_private FROM PUBLIC;

CREATE TABLE IF NOT EXISTS app_rls_private.context_key (
  key_id       text GENERATED ALWAYS AS (encode(substr(sha256(key), 1, 8), 'hex')) STORED PRIMARY KEY,
  key          bytea NOT NULL CHECK (octet_length(key) >= 32),
  installed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  installed_by text NOT NULL DEFAULT session_user,
  retired_at   timestamptz
);
REVOKE ALL ON app_rls_private.context_key FROM PUBLIC;

-- ── Verification ──────────────────────────────────────────────────────────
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
REVOKE ALL ON FUNCTION app_rls.context_ok() FROM PUBLIC;

-- Whether this database refuses unsigned context (the boot check reads it).
CREATE OR REPLACE FUNCTION app_rls.context_signing_enforced() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
  SELECT EXISTS (SELECT 1 FROM app_rls_private.context_key)
$fn$;
REVOKE ALL ON FUNCTION app_rls.context_signing_enforced() FROM PUBLIC;

-- ── Key management (owner only; called by provision-context-key.sql) ──────
CREATE OR REPLACE FUNCTION app_rls_private.install_context_key(p_key bytea) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  v_id text := encode(substr(sha256(p_key), 1, 8), 'hex');
  v_retired timestamptz;
BEGIN
  IF p_key IS NULL OR octet_length(p_key) < 32 THEN
    RAISE EXCEPTION 'install_context_key: the key must be at least 32 bytes' USING ERRCODE = '22023';
  END IF;
  SELECT retired_at INTO v_retired FROM app_rls_private.context_key WHERE key_id = v_id;
  IF FOUND THEN
    IF v_retired IS NOT NULL THEN
      RAISE EXCEPTION 'install_context_key: key % was retired at % and is never reinstated', v_id, v_retired
        USING ERRCODE = '22023';
    END IF;
    RETURN v_id;  -- already installed: idempotent, nothing recorded
  END IF;
  INSERT INTO app_rls_private.context_key (key) VALUES (p_key);
  PERFORM app_rls_private.record_privileged_operation('context_key.install', jsonb_build_object('key_id', v_id));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.install_context_key(bytea) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_rls_private.retire_context_key(p_key_id text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  UPDATE app_rls_private.context_key SET retired_at = clock_timestamp()
   WHERE key_id = p_key_id AND retired_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'retire_context_key: no active key %', p_key_id USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM app_rls_private.context_key WHERE retired_at IS NULL) THEN
    RAISE WARNING 'retire_context_key: no active key remains — every signed context is now refused';
  END IF;
  PERFORM app_rls_private.record_privileged_operation('context_key.retire', jsonb_build_object('key_id', p_key_id));
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.retire_context_key(text) FROM PUBLIC;

-- ── One restrictive policy per RLS table ──────────────────────────────────
CREATE OR REPLACE FUNCTION app_rls_private.ensure_signed_context_policies() RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  r record;
  added integer := 0;
BEGIN
  FOR r IN
    SELECT c.oid, format('%I.%I', n.nspname, c.relname) AS rel
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND NOT c.relispartition
       AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'signed_tenant_context')
     ORDER BY c.relname
  LOOP
    EXECUTE format(
      'CREATE POLICY signed_tenant_context ON %s AS RESTRICTIVE FOR ALL '
      'USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL) '
      'WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)', r.rel);
    added := added + 1;
  END LOOP;
  IF added > 0 THEN
    PERFORM app_rls_private.record_privileged_operation('signed_context.policies', jsonb_build_object('added', added));
  END IF;
  RETURN added;
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.ensure_signed_context_policies() FROM PUBLIC;

SELECT app_rls_private.ensure_signed_context_policies();

-- ── EXECUTE on app_rls: the roles that use the schema, not PUBLIC ─────────
-- Policies run with the caller's privileges, so every role that evaluates
-- them (USAGE on app_rls: the provisioned runtime and maintenance roles)
-- keeps EXECUTE on every helper, including the two new ones; PUBLIC loses it.
-- prisma/roles/provision-runtime-role.sql grants it on fresh provisioning.
DO $app_rls_execute$
DECLARE
  f record;
  g record;
BEGIN
  FOR g IN
    SELECT r.rolname FROM pg_roles r
     WHERE has_schema_privilege(r.oid, 'app_rls', 'USAGE')
       AND NOT pg_has_role(r.oid, (SELECT nspowner FROM pg_namespace WHERE nspname = 'app_rls'), 'MEMBER')
       AND NOT r.rolsuper AND r.rolname !~ '^pg_'
  LOOP
    EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls TO %I', g.rolname);
  END LOOP;
  FOR f IN SELECT p.oid::regprocedure AS fn FROM pg_proc p WHERE p.pronamespace = 'app_rls'::regnamespace LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.fn);
  END LOOP;
END
$app_rls_execute$;

COMMIT;
