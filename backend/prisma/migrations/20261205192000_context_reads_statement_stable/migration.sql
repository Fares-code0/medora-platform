-- Every read of the tenant context is verified at the moment it is made
-- (independent review 2026-11-29, CRITICAL-1 / HIGH-1; D-01).
--
-- The hole: `signed_tenant_context` (20261205190000) verifies the signature
-- once per statement, as an InitPlan, and caches the answer. But
-- `set_config()` is an ordinary function, so one statement can change
-- `app.*` part-way through itself (a set_config in a sub-select, evaluated on
-- row 2). Anything that re-read the settings later in that statement — the
-- per-row SECURITY DEFINER helpers (identity_user_visible, has_controlled_access,
-- …), the row triggers (audit attribution, users privileged columns, …) and
-- the raw `current_setting('app.registering_patient')` in patients_read —
-- trusted forged values. Proven: a patient context read every account and
-- session; hospital A read hospital B's patient; a multi-row INSERT forged
-- an audit actor.
--
-- The invariant this migration establishes: a context value influences a
-- decision only if the signature verified AT THE TIME THE VALUE WAS READ.
--
--  1. The getters verify. `app_rls.scope()`, `current_hospital_id()`,
--     `current_user_id()`, `current_patient_id()` and the new
--     `registering_patient()` return NULL unless `app_rls.context_ok()` holds
--     for the settings as they are at that call. A read after a flip sees
--     NULL — the same as no context — and every policy, helper and trigger
--     already fails closed on NULL (each trigger was checked: NULL scope takes
--     the strict path). This alone closes the hole everywhere, including
--     code that calls the getters per row.
--  2. Performance: verification costs ~55 µs, so nothing may call a getter
--     per row. Each row-dependent helper a policy calls gets a `<name>_ctx`
--     twin that takes the context values it needs as its FIRST arguments
--     (generated mechanically from the helper's own body: the getter calls
--     become the parameters), and every policy now calls the twin with the
--     getters as scalar sub-selects — InitPlans, each verified once when it
--     is first evaluated. A value read by an InitPlan after a flip was
--     verified at that moment, so it is NULL: lazy InitPlan evaluation cannot
--     smuggle a forged value in.
--  3. `patients_read` reads the registration marker through
--     `(SELECT app_rls.registering_patient())`.
--  4. Asserts, at the end: no policy reads `current_setting('app.…')`, calls
--     a context getter outside a sub-select, or calls a row helper that reads
--     the context itself.
--
-- Unchanged: clinical_visible / clinical_writable / org_visible /
-- patient_writable bodies (20261205191000 inlined their CASE bodies into the
-- policies; the inlined text calls `(SELECT app_rls.scope())` etc., which now
-- verify, so no re-expansion is needed). The `scope()` body changes, so
-- 20261205191000's md5 staleness guard would refuse a RE-RUN of its block;
-- that is intended — its expansion does not inline scope()'s body, only calls
-- it, and stays correct. The old helper signatures stay (direct callers and
-- tests), now verified per call.
--
-- Idempotent: getters are CREATE OR REPLACE; twins are regenerated; the
-- policy rewrite finds nothing left on a second run.

BEGIN;

-- ── 1. Verified getters ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION app_rls.scope() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE WHEN app_rls.context_ok() THEN
           CASE current_setting('app.scope', true)
             WHEN 'hospital' THEN 'hospital'
             WHEN 'platform' THEN 'platform'
             WHEN 'patient'  THEN 'patient'
             WHEN 'system'   THEN 'system'
             ELSE NULL
           END
         END
$fn$;

CREATE OR REPLACE FUNCTION app_rls.current_hospital_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE WHEN app_rls.context_ok() THEN app_rls.setting_uuid('app.hospital_id') END
$fn$;

CREATE OR REPLACE FUNCTION app_rls.current_user_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE WHEN app_rls.context_ok() THEN app_rls.setting_uuid('app.user_id') END
$fn$;

CREATE OR REPLACE FUNCTION app_rls.current_patient_id() RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE WHEN app_rls.context_ok() THEN app_rls.setting_uuid('app.patient_id') END
$fn$;

CREATE OR REPLACE FUNCTION app_rls.registering_patient() RETURNS text
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE WHEN app_rls.context_ok() THEN NULLIF(current_setting('app.registering_patient', true), '') END
$fn$;

-- ── 2. Context-taking twins of the row helpers policies call ─────────────
CREATE OR REPLACE FUNCTION app_rls_private.context_getter_params(p_src text) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $fn$
  -- The context parameters a body needs, in a fixed order.
  SELECT array_remove(ARRAY[
    CASE WHEN p_src ~ 'app_rls\.scope\(\)' THEN 'scope' END,
    CASE WHEN p_src ~ 'app_rls\.current_hospital_id\(\)' THEN 'hospital' END,
    CASE WHEN p_src ~ 'app_rls\.current_user_id\(\)' THEN 'user' END,
    CASE WHEN p_src ~ 'app_rls\.current_patient_id\(\)' THEN 'patient' END], NULL)
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.context_getter_params(text) FROM PUBLIC;

DO $twins$
DECLARE
  f record;
  params text[];
  decl text;
  call_prefix text;
  body text;
  cfg text;
  q text; c text; r record;
  done text[] := '{}';
  getter constant text := 'app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
BEGIN
  FOR f IN
    SELECT p.oid, p.proname, p.prosrc, l.lanname, p.provolatile, p.prosecdef, p.proisstrict, p.proparallel, p.proconfig
      FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
     WHERE p.pronamespace = 'app_rls'::regnamespace
       AND p.proname NOT IN ('scope', 'current_hospital_id', 'current_user_id', 'current_patient_id',
                             'registering_patient', 'context_ok', 'context_signing_enforced', 'setting_uuid')
       AND p.proname !~ '_ctx$'
       AND p.prosrc ~ getter
       AND EXISTS (SELECT 1 FROM pg_policy pol
                    WHERE pg_get_expr(pol.polqual, pol.polrelid) ~ ('app_rls\.' || p.proname || '\(')
                       OR pg_get_expr(pol.polwithcheck, pol.polrelid) ~ ('app_rls\.' || p.proname || '\('))
  LOOP
    IF f.proname = ANY (done) THEN
      RAISE EXCEPTION 'context_reads: app_rls.% is overloaded; derive its twin by hand', f.proname;
    END IF;
    done := done || f.proname;
    params := app_rls_private.context_getter_params(f.prosrc);
    decl := (SELECT string_agg(format('ctx_%s %s', x, CASE x WHEN 'scope' THEN 'text' ELSE 'uuid' END), ', ' ORDER BY o)
               FROM unnest(params) WITH ORDINALITY AS u(x, o));
    call_prefix := (SELECT string_agg(format('(SELECT app_rls.%s())',
                                             CASE x WHEN 'scope' THEN 'scope' WHEN 'hospital' THEN 'current_hospital_id'
                                                    WHEN 'user' THEN 'current_user_id' ELSE 'current_patient_id' END), ', ' ORDER BY o)
                      FROM unnest(params) WITH ORDINALITY AS u(x, o));
    body := f.prosrc;
    body := replace(body, 'app_rls.scope()', 'ctx_scope');
    body := replace(body, 'app_rls.current_hospital_id()', 'ctx_hospital');
    body := replace(body, 'app_rls.current_user_id()', 'ctx_user');
    body := replace(body, 'app_rls.current_patient_id()', 'ctx_patient');
    IF body ~ getter OR body ~ 'current_setting\(' THEN
      RAISE EXCEPTION 'context_reads: app_rls.% still reads the context after substitution', f.proname;
    END IF;
    cfg := COALESCE((SELECT string_agg(format('SET %s TO %s', split_part(s, '=', 1), substr(s, strpos(s, '=') + 1)), ' ')
                       FROM unnest(f.proconfig) s), '');
    EXECUTE format('CREATE OR REPLACE FUNCTION app_rls.%I(%s, %s) RETURNS %s LANGUAGE %s %s %s %s PARALLEL %s %s AS %L',
      f.proname || '_ctx', decl, pg_get_function_arguments(f.oid), pg_get_function_result(f.oid), f.lanname,
      CASE f.provolatile WHEN 'i' THEN 'IMMUTABLE' WHEN 's' THEN 'STABLE' ELSE 'VOLATILE' END,
      CASE WHEN f.prosecdef THEN 'SECURITY DEFINER' ELSE 'SECURITY INVOKER' END,
      CASE WHEN f.proisstrict THEN 'STRICT' ELSE 'CALLED ON NULL INPUT' END,
      CASE f.proparallel WHEN 's' THEN 'SAFE' WHEN 'r' THEN 'RESTRICTED' ELSE 'UNSAFE' END,
      cfg, body);
    EXECUTE format('REVOKE ALL ON FUNCTION app_rls.%I(%s, %s) FROM PUBLIC', f.proname || '_ctx', decl,
                   pg_get_function_identity_arguments(f.oid));

    -- every policy call of the helper → its twin, context first
    FOR r IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies
              WHERE schemaname = 'public'
                AND (qual ~ ('app_rls\.' || f.proname || '\(') OR with_check ~ ('app_rls\.' || f.proname || '\('))
    LOOP
      q := regexp_replace(r.qual, 'app_rls\.' || f.proname || '\(', 'app_rls.' || f.proname || '_ctx(' || call_prefix || ', ', 'g');
      c := regexp_replace(r.with_check, 'app_rls\.' || f.proname || '\(', 'app_rls.' || f.proname || '_ctx(' || call_prefix || ', ', 'g');
      IF q IS DISTINCT FROM r.qual AND q IS NOT NULL THEN
        EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', r.policyname, r.schemaname, r.tablename, q);
      END IF;
      IF c IS DISTINCT FROM r.with_check AND c IS NOT NULL THEN
        EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', r.policyname, r.schemaname, r.tablename, c);
      END IF;
    END LOOP;
  END LOOP;
END
$twins$;

-- ── 3. The registration marker, and any bare getter left ────────────────
DO $marker$
DECLARE
  r record; q text; c text;
  ctx constant text := 'app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
BEGIN
  FOR r IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' LOOP
    q := regexp_replace(r.qual, 'current_setting\(''app\.registering_patient''(::text)?, true\)', '(SELECT app_rls.registering_patient())', 'g');
    c := regexp_replace(r.with_check, 'current_setting\(''app\.registering_patient''(::text)?, true\)', '(SELECT app_rls.registering_patient())', 'g');
    q := regexp_replace(q, '(?<!SELECT )' || ctx, '(SELECT app_rls.\1())', 'g');
    c := regexp_replace(c, '(?<!SELECT )' || ctx, '(SELECT app_rls.\1())', 'g');
    IF q IS DISTINCT FROM r.qual AND q IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', r.policyname, r.schemaname, r.tablename, q);
    END IF;
    IF c IS DISTINCT FROM r.with_check AND c IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', r.policyname, r.schemaname, r.tablename, c);
    END IF;
  END LOOP;
END
$marker$;

-- ── 4. EXECUTE: the roles that use app_rls, not PUBLIC ──────────────────
DO $execute$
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
$execute$;

-- ── 5. Asserts ───────────────────────────────────────────────────────────
DO $assert$
DECLARE bad text;
BEGIN
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'current_setting\(''app\.';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'context_reads: policies still read a setting directly: %', bad; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
         ~ '(?<!SELECT )app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'context_reads: policies call a context getter per row: %', bad; END IF;

  SELECT string_agg(DISTINCT pol.tablename || '.' || pol.policyname || ' → ' || p.proname, ', ') INTO bad
    FROM pg_policies pol
    JOIN pg_proc p ON p.pronamespace = 'app_rls'::regnamespace
     AND p.proname NOT IN ('scope', 'current_hospital_id', 'current_user_id', 'current_patient_id',
                           'registering_patient', 'context_ok')
     AND p.prosrc ~ 'app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id)\(\)|current_setting\(''app\.'
     AND (coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '')) ~ ('app_rls\.' || p.proname || '\(')
   WHERE pol.schemaname = 'public';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'context_reads: policies call helpers that read the context per row: %', bad; END IF;
END
$assert$;

COMMIT;
