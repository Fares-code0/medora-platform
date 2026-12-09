-- ════════════════════════════════════════════════════════════════════════
-- R-02 post-apply checks: run AFTER migration
-- 20261127120000_r02_patient_clinical_files_deny in every environment.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role, tokens replaced, e.g.:
--
--   sed -e 's/__RUNTIME_ROLE__/medora_app/g' \
--     r02-postapply-check.sql | psql "<owner connection>" -v ON_ERROR_STOP=1
--
-- It raises on the first failed check, so psql exits non-zero, and prints
-- "R-02 post-apply checks passed" otherwise. A failure means R-02 is NOT in
-- effect (or its rollback was applied): do not proceed to the smoke test.
-- Design: docs/audits/PR-68-R02-PATIENT-FILE-ACCESS-DESIGN.md.
--
-- 1. `files_read` denies patients through app_rls.file_denied_to_patient and
--    no longer references app_rls.file_of_current_patient. The check matches
--    the helper name as a prefix, because later migrations (the InitPlan
--    rewrite, 20261205191000 onward) call the statement-stable twin
--    `file_denied_to_patient_ctx` in its place; both are the R-02 denial.
-- 2. app_rls.file_denied_to_patient(uuid, text) exists, is SECURITY DEFINER,
--    and PUBLIC cannot execute it. The twin the policy calls, when it does,
--    meets the same three conditions.
-- 3. The runtime role holds EXECUTE on each of them. Without it every read of
--    `files` fails (closed, but an outage). If the twin lacks it, re-run
--    provision-runtime-role.sql (it grants ALL FUNCTIONS IN SCHEMA app_rls).

DO $r02_post$
DECLARE
  expr text;
  fn   text;
  checked text[];
BEGIN
  -- 1 ─────────────────────────────────────────────────────────────────────
  SELECT pg_get_expr(polqual, polrelid) INTO expr
    FROM pg_policy
   WHERE polrelid = 'public.files'::regclass AND polname = 'files_read';
  IF expr IS NULL THEN
    RAISE EXCEPTION 'R-02 post-apply check 1 failed: policy files_read does not exist on public.files';
  END IF;
  IF expr ~ 'file_of_current_patient' THEN
    RAISE EXCEPTION 'R-02 post-apply check 1 failed: files_read still references file_of_current_patient (R-02 not applied, or rolled back)';
  END IF;
  IF expr !~ 'file_denied_to_patient(_ctx)?\(' THEN
    RAISE EXCEPTION 'R-02 post-apply check 1 failed: files_read does not reference file_denied_to_patient';
  END IF;

  -- 2 and 3 ───────────────────────────────────────────────────────────────
  checked := ARRAY['app_rls.file_denied_to_patient(uuid,text)'];
  IF expr ~ 'file_denied_to_patient_ctx\(' THEN
    checked := array_append(checked, 'app_rls.file_denied_to_patient_ctx(text,uuid,uuid,text)');
  END IF;
  FOREACH fn IN ARRAY checked LOOP
    IF to_regprocedure(fn) IS NULL THEN
      RAISE EXCEPTION 'R-02 post-apply check 2 failed: % does not exist', fn;
    END IF;
    IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = to_regprocedure(fn)) THEN
      RAISE EXCEPTION 'R-02 post-apply check 2 failed: % is not SECURITY DEFINER', fn;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p,
             LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
       WHERE p.oid = to_regprocedure(fn) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE') THEN
      RAISE EXCEPTION 'R-02 post-apply check 2 failed: PUBLIC can execute %', fn;
    END IF;
    IF NOT has_function_privilege('__RUNTIME_ROLE__', to_regprocedure(fn), 'EXECUTE') THEN
      RAISE EXCEPTION 'R-02 post-apply check 3 failed: __RUNTIME_ROLE__ lacks EXECUTE on %', fn;
    END IF;
  END LOOP;

  RAISE NOTICE 'R-02 post-apply checks passed';
END
$r02_post$;
