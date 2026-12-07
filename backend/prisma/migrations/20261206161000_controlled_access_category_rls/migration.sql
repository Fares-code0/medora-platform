-- ADR-059 (owner decision 3, Break-Glass): controlled cross-hospital access
-- is confined, in the DATABASE as well as the API, to the data categories
-- that were approved.
--
-- The gap: OD-03 / OD-04 / DR-06 require that a grant (or a Break-Glass
-- override, or an approved information request) reach only its approved
-- categories ("ungranted categories are inaccessible"; "minimum necessary").
-- The API did that (`GET /exceptional-access/:id/data?category=`), but every
-- clinical read policy carried
--     hospital_id = <own hospital> OR app_rls.has_controlled_access_ctx(user, patient_id, hospital_id)
-- and `has_controlled_access` ignores categories: during a live grant the
-- requester's context could read EVERY clinical table of that patient at that
-- hospital (appointments, notes, medications, vitals, documents, studies,
-- conversations, …), including tables no category names.
--
-- The fix RESTRICTS only; it grants nothing new:
--  1. `app_rls.has_controlled_category_access_ctx(ctx_user, patient, hospital,
--     category)` — the same live-grant test as `has_controlled_access`
--     (requester = the signed context user, same patient, same hospital,
--     ACTIVE, unrevoked, starts_at <= now() < expires_at; or an APPROVED,
--     unrevoked, unexpired information request) PLUS `category` among the
--     grant's approved `categories` / the request's `approved_items`. A NULL
--     category is never granted. Context comes in as an InitPlan argument
--     (20261205192000's `_ctx` convention); the body reads no setting.
--  2. Each clinical read policy is rewritten (ALTER POLICY, catalog only):
--       * the five tables the API's category reads use get the category
--         check, with that table's category as a literal:
--             hospital_medical_records → identity  (and, through
--                                        `patients_read`, the patient row)
--             medical_records          → records
--             lab_orders               → labs
--             prescriptions            → prescriptions
--             patient_allergies        → allergies
--         Child tables (record_*, lab_*, prescription_*) follow their parent
--         row through their existing EXISTS policies, unchanged.
--       * every other policy that referenced `has_controlled_access_ctx`
--         (appointments, conversations, hospital_medical_record_conditions,
--         patient_clinical_alerts, patient_doctor_assignments,
--         patient_documents, patient_medical_history, patient_medications,
--         patient_notes, patient_studies, patient_vital_signs, queue_entries,
--         waiting_room_entries — and any table added before this migration
--         runs) loses the controlled-access disjunct: DENY BY DEFAULT. No
--         category names those tables; adding one is an owner/clinical
--         decision (ADR-059, "Blocked").
--  3. `app_rls.clinical_visible`, which no policy calls any more (20261205191000
--     inlined it), is redefined without the uncategorised disjunct, so a future
--     policy written with it does not reopen the gap.
--     The same rewrite applies to EVERY policy on those five tables, so a
--     restrictive policy that admits a non-clinical actor "only through
--     controlled access" (20261206100000, global hospital policy, when it is
--     deployed first) keeps that path, category-aware; on the other tables
--     that path is removed (deny by default), as for the permissive policy.
--  4. Asserts: no policy references `has_controlled_access` any more; the five
--     `<t>_read` policies use the category helper with their category, and no
--     policy uses it with another table's category;
--     20261205192000's three catalog checks still hold; no self-comparison.
--
-- Unchanged: own-hospital, patient and system visibility; writes (controlled
-- access was already read-only); `has_controlled_access(uuid, uuid)` and its
-- `_ctx` twin stay defined (no policy uses them) so nothing that names them
-- breaks. Idempotent: a re-run finds nothing left to rewrite.
BEGIN;

-- ── 1. The category-aware helper ────────────────────────────────────────
CREATE OR REPLACE FUNCTION app_rls.has_controlled_category_access_ctx(
  ctx_user uuid, p_patient uuid, p_hospital uuid, p_category text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND p_patient IS NOT NULL AND p_hospital IS NOT NULL AND p_category IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.exceptional_access_grants g
       WHERE g.requester_user_id = ctx_user
         AND g.patient_id = p_patient
         AND g.hospital_id = p_hospital
         AND g.status = 'ACTIVE'
         AND g.revoked_at IS NULL
         AND g.starts_at <= now()
         AND g.expires_at > now()
         AND p_category = ANY (g.categories::text[]))
    OR EXISTS (
      SELECT 1 FROM public.information_requests r
       WHERE r.requester_user_id = ctx_user
         AND r.patient_id = p_patient
         AND r.target_hospital_id = p_hospital
         AND r.status = 'APPROVED'
         AND r.revoked_at IS NULL
         AND r.share_expires_at > now()
         AND p_category = ANY (r.approved_items::text[])))
$fn$;
REVOKE ALL ON FUNCTION app_rls.has_controlled_category_access_ctx(uuid, uuid, uuid, text) FROM PUBLIC;

-- The roles that evaluate the context helpers (the runtime role) call it.
DO $grant_existing$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.has_controlled_category_access_ctx(uuid, uuid, uuid, text) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

-- ── 2. Policies: category check, or deny by default ─────────────────────
DO $rewrite$
DECLARE
  category_of constant jsonb := '{"hospital_medical_records":"identity","medical_records":"records","lab_orders":"labs","prescriptions":"prescriptions","patient_allergies":"allergies"}';
  call_re constant text :=
    'app_rls\.has_controlled_access_ctx\(\( SELECT app_rls\.current_user_id\(\) AS current_user_id\), ((?:\w+\.)?patient_id), ((?:\w+\.)?hospital_id)\)';
  r record; q text; c text; category text; replacement text;
BEGIN
  FOR r IN SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies
            WHERE schemaname = 'public'
              AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'app_rls\.has_controlled_access'
  LOOP
    category := category_of ->> r.tablename;
    -- Every policy on a categorised table keeps controlled access, now
    -- category-aware: the permissive `<t>_read`, and any restrictive policy
    -- that admits rows "only through controlled access" (e.g. a clinical-actor
    -- restriction added before this migration runs) — that exception is kept,
    -- not dropped, and narrowed to the table's category.
    IF category IS NOT NULL THEN
      replacement := 'app_rls.has_controlled_category_access_ctx(( SELECT app_rls.current_user_id() AS current_user_id), \1, \2, '
                     || quote_literal(category) || '::text)';
      q := regexp_replace(r.qual, call_re, replacement, 'g');
      c := regexp_replace(r.with_check, call_re, replacement, 'g');
    ELSE
      -- deny by default: drop the disjunct; any other shape becomes `false`
      q := regexp_replace(regexp_replace(r.qual, ' OR ' || call_re, '', 'g'), call_re, 'false', 'g');
      c := regexp_replace(regexp_replace(r.with_check, ' OR ' || call_re, '', 'g'), call_re, 'false', 'g');
      RAISE NOTICE 'controlled access: %.% has no data category; controlled access removed (deny by default)',
        r.tablename, r.policyname;
    END IF;
    IF q IS DISTINCT FROM r.qual AND q IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I USING (%s)', r.policyname, r.schemaname, r.tablename, q);
    END IF;
    IF c IS DISTINCT FROM r.with_check AND c IS NOT NULL THEN
      EXECUTE format('ALTER POLICY %I ON %I.%I WITH CHECK (%s)', r.policyname, r.schemaname, r.tablename, c);
    END IF;
  END LOOP;
END
$rewrite$;

-- ── 3. clinical_visible: no uncategorised controlled access ─────────────
-- Not called by any policy (20261205191000 inlined it); redefined so a future
-- policy that calls it is deny-by-default for controlled access too.
CREATE OR REPLACE FUNCTION app_rls.clinical_visible(p_hospital uuid, p_patient uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE app_rls.scope()
           WHEN 'system'   THEN true
           WHEN 'hospital' THEN p_hospital = app_rls.current_hospital_id()
           WHEN 'patient'  THEN p_patient = app_rls.current_patient_id()
           ELSE false
         END
$fn$;

COMMENT ON FUNCTION app_rls.has_controlled_access(uuid, uuid) IS
  'Deprecated by 20261206161000 (ADR-059): ignores data categories. No policy may use it; use app_rls.has_controlled_category_access_ctx.';
COMMENT ON FUNCTION app_rls.has_controlled_access_ctx(uuid, uuid, uuid) IS
  'Deprecated by 20261206161000 (ADR-059): ignores data categories. No policy may use it; use app_rls.has_controlled_category_access_ctx.';

-- ── 4. Asserts ───────────────────────────────────────────────────────────
DO $assert$
DECLARE
  bad text;
  n integer;
BEGIN
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'app_rls\.has_controlled_access';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'category_rls: policies still use the uncategorised helper: %', bad; END IF;

  SELECT count(*) INTO n FROM pg_policies p
    JOIN (VALUES ('hospital_medical_records', 'identity'), ('medical_records', 'records'), ('lab_orders', 'labs'),
                 ('prescriptions', 'prescriptions'), ('patient_allergies', 'allergies')) AS m(t, cat)
      ON p.tablename = m.t AND p.policyname = m.t || '_read'
   WHERE p.schemaname = 'public'
     AND p.qual ~ ('app_rls\.has_controlled_category_access_ctx\(\( SELECT app_rls\.current_user_id\(\) AS current_user_id\), (\w+\.)?patient_id, (\w+\.)?hospital_id, ''' || m.cat || '''::text\)');
  IF n <> 5 THEN RAISE EXCEPTION 'category_rls: expected 5 category-scoped read policies, found %', n; END IF;

  -- every use of the category helper is on a categorised table, with that table's category
  SELECT string_agg(p.tablename || '.' || p.policyname, ', ') INTO bad FROM pg_policies p
    LEFT JOIN (VALUES ('hospital_medical_records', 'identity'), ('medical_records', 'records'), ('lab_orders', 'labs'),
                      ('prescriptions', 'prescriptions'), ('patient_allergies', 'allergies')) AS m(t, cat)
      ON p.tablename = m.t
   WHERE p.schemaname = 'public'
     AND (coalesce(p.qual, '') || ' ' || coalesce(p.with_check, '')) ~ 'has_controlled_category_access_ctx'
     AND (m.cat IS NULL
          OR regexp_replace(coalesce(p.qual, '') || ' ' || coalesce(p.with_check, ''),
                            'has_controlled_category_access_ctx\([^)]*\)[^)]*\), (\w+\.)?patient_id, (\w+\.)?hospital_id, ''' || m.cat || '''::text\)', '', 'g')
             ~ 'has_controlled_category_access_ctx');
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'category_rls: category helper used off its table''s category: %', bad; END IF;

  -- 20261205192000's checks
  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'current_setting\(''app\.';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'category_rls: policies read a setting directly: %', bad; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
         ~ '(?<!SELECT )app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\(\)';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'category_rls: policies call a context getter per row: %', bad; END IF;

  SELECT string_agg(DISTINCT pol.tablename || '.' || pol.policyname || ' → ' || p.proname, ', ') INTO bad
    FROM pg_policies pol
    JOIN pg_proc p ON p.pronamespace = 'app_rls'::regnamespace
     AND p.proname NOT IN ('scope', 'current_hospital_id', 'current_user_id', 'current_patient_id',
                           'registering_patient', 'context_ok')
     AND p.prosrc ~ 'app_rls\.(scope|current_user_id|current_hospital_id|current_patient_id)\(\)|current_setting\(''app\.'
     AND (coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '')) ~ ('app_rls\.' || p.proname || '\(')
   WHERE pol.schemaname = 'public';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'category_rls: policies call helpers that read the context per row: %', bad; END IF;

  SELECT string_agg(tablename || '.' || policyname, ', ') INTO bad FROM pg_policies
   WHERE schemaname = 'public'
     AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '\m(\w+)\.patient_id = \1\.patient_id\M';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'category_rls: self-comparison in %', bad; END IF;
END
$assert$;

COMMIT;
