-- Performance (security audit F-13, performance workstream WS-E): every RLS
-- policy evaluates the tenant-context helpers ONCE PER STATEMENT instead of
-- once per row.
--
-- Why: every app_rls helper carries `SET search_path`, which stops PostgreSQL
-- inlining it, so `app_rls.clinical_visible(hospital_id, patient_id)` ran its
-- body — and its nested `app_rls.scope()` / `current_hospital_id()` calls —
-- for every row scanned. Measured on a 461k-appointment dataset as the runtime
-- role: admin summary 4,363 → 120 ms, platform counts 4,522 → 122 ms, doctor
-- appointment list 467 → 19 ms, dashboard KPIs 468 → 66 ms, records worklist
-- 498 → 81 ms (evidence: performance report, scratch `wse/`).
--
-- What: a catalog-only rewrite of each policy's USING / WITH CHECK in schema
-- public (ALTER POLICY: brief ACCESS EXCLUSIVE per table for the catalog
-- update; no table scan or rewrite):
--   * clinical_visible / clinical_writable / org_visible / patient_writable
--     calls are replaced by their own CASE bodies (same branches, same order);
--   * every bare app_rls.scope() / current_user_id() / current_hospital_id() /
--     current_patient_id() call becomes a scalar sub-select `(SELECT …)`,
--     which the planner runs once as an InitPlan. The helpers are STABLE, so
--     per-row and per-statement evaluation are observationally identical.
-- Row-dependent helpers (has_controlled_access, is_conversation_participant,
-- …) stay per row. Helper DEFINITIONS are not changed, and the signed-context
-- policies (20261205190000) are untouched.
--
-- Fingerprints are taken over the body with carriage returns removed: a
-- function's stored source keeps the line endings of the migration file it came
-- from, so a Windows checkout (core.autocrlf) and a Linux one (CI) would
-- otherwise hash the same body differently. The values are the LF bodies, as git
-- stores the files.
--
-- Staleness guard: the inlined bodies are copies of the four helpers as they
-- stand in 20261124130000 / 20261205100000. If any of them has been redefined
-- since, this migration refuses to run instead of freezing an outdated rule
-- into the policies. A future change to one of those helpers must also
-- re-expand the policies (re-run the block below with the new body).
--
-- Idempotent: a second run finds nothing left to expand or wrap.
BEGIN;

DO $guard$
DECLARE
  expected constant jsonb := '{"clinical_visible":"9d9c55a56268f819621488cb26cfaec5","clinical_writable":"d440af0970bf2eba3f11f94c235b2d55","org_visible":"c0c86c693d06514ca83ddad40bd2393b","patient_writable":"5a7a84cd9693637b3f86eba3fbc7e43e","scope":"9d98ca65ee3f3602633dcfbbae6e4561"}';
  r record;
BEGIN
  FOR r IN SELECT key, value FROM jsonb_each_text(expected) LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'app_rls' AND p.proname = r.key AND md5(replace(p.prosrc, chr(13), '')) = r.value) THEN
      RAISE EXCEPTION 'app_rls.% differs from the body this migration inlines; re-derive the expansion first', r.key
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$guard$;

DO $initplan$
DECLARE
  r record; q text; c text;
  ctx constant text := 'app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id)\(\)';
BEGIN
  FOR r IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies WHERE schemaname = 'public' LOOP
    q := r.qual; c := r.with_check;
    -- expansions (prefix-aware: hospital_id / a.hospital_id / p.hospital_id)
    q := regexp_replace(q, 'app_rls\.clinical_visible\(((?:\w+\.)?)hospital_id, ((?:\w+\.)?)patient_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''hospital'' THEN (\1hospital_id = app_rls.current_hospital_id() OR app_rls.has_controlled_access(\2patient_id, \1hospital_id)) WHEN ''patient'' THEN \2patient_id = app_rls.current_patient_id() ELSE false END)', 'g');
    c := regexp_replace(c, 'app_rls\.clinical_visible\(((?:\w+\.)?)hospital_id, ((?:\w+\.)?)patient_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''hospital'' THEN (\1hospital_id = app_rls.current_hospital_id() OR app_rls.has_controlled_access(\2patient_id, \1hospital_id)) WHEN ''patient'' THEN \2patient_id = app_rls.current_patient_id() ELSE false END)', 'g');
    q := regexp_replace(q, 'app_rls\.clinical_writable\(((?:\w+\.)?)hospital_id, ((?:\w+\.)?)patient_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''hospital'' THEN \1hospital_id = app_rls.current_hospital_id() WHEN ''patient'' THEN \2patient_id = app_rls.current_patient_id() ELSE false END)', 'g');
    c := regexp_replace(c, 'app_rls\.clinical_writable\(((?:\w+\.)?)hospital_id, ((?:\w+\.)?)patient_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''hospital'' THEN \1hospital_id = app_rls.current_hospital_id() WHEN ''patient'' THEN \2patient_id = app_rls.current_patient_id() ELSE false END)', 'g');
    q := regexp_replace(q, 'app_rls\.org_visible\(((?:\w+\.)?)hospital_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''platform'' THEN true WHEN ''hospital'' THEN \1hospital_id = app_rls.current_hospital_id() ELSE false END)', 'g');
    c := regexp_replace(c, 'app_rls\.org_visible\(((?:\w+\.)?)hospital_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''platform'' THEN true WHEN ''hospital'' THEN \1hospital_id = app_rls.current_hospital_id() ELSE false END)', 'g');
    -- patient_writable's body compares inside a sub-select on hospital_medical_records h, so a bare
    -- `patient_id` argument would bind to h.patient_id there: qualify it with the policy's table first.
    q := regexp_replace(q, 'app_rls\.patient_writable\(patient_id\)', 'app_rls.patient_writable(' || quote_ident(r.tablename) || '.patient_id)', 'g');
    c := regexp_replace(c, 'app_rls\.patient_writable\(patient_id\)', 'app_rls.patient_writable(' || quote_ident(r.tablename) || '.patient_id)', 'g');
    q := regexp_replace(q, 'app_rls\.patient_writable\(((?:\w+\.)?)patient_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''patient'' THEN \1patient_id = app_rls.current_patient_id() WHEN ''hospital'' THEN EXISTS (SELECT 1 FROM public.hospital_medical_records h WHERE h.patient_id = \1patient_id AND h.hospital_id = app_rls.current_hospital_id()) ELSE false END)', 'g');
    c := regexp_replace(c, 'app_rls\.patient_writable\(((?:\w+\.)?)patient_id\)',
      '(CASE app_rls.scope() WHEN ''system'' THEN true WHEN ''patient'' THEN \1patient_id = app_rls.current_patient_id() WHEN ''hospital'' THEN EXISTS (SELECT 1 FROM public.hospital_medical_records h WHERE h.patient_id = \1patient_id AND h.hospital_id = app_rls.current_hospital_id()) ELSE false END)', 'g');
    -- wrap every bare context call (pg_get_expr prints existing InitPlans as "( SELECT app_rls.x() AS x)",
    -- so a call already preceded by "SELECT " is left alone)
    q := regexp_replace(q, '(?<!SELECT )' || ctx, '(SELECT app_rls.\1())', 'g');
    c := regexp_replace(c, '(?<!SELECT )' || ctx, '(SELECT app_rls.\1())', 'g');
    IF q IS DISTINCT FROM r.qual AND q IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', r.policyname, r.schemaname, r.tablename, q);
    END IF;
    IF c IS DISTINCT FROM r.with_check AND c IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', r.policyname, r.schemaname, r.tablename, c);
    END IF;
  END LOOP;
END $initplan$;

-- No expansion may leave a self-comparison behind (a bare argument captured by the sub-select's alias).
DO $selfcmp$
DECLARE bad text;
BEGIN
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '\mh\.patient_id = h\.patient_id\M';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'initplan: self-comparison in %', bad; END IF;
END
$selfcmp$;

COMMIT;
