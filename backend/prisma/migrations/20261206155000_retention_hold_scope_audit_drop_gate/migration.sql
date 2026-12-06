-- D-07 / ADR-058, owner rules A, D and E (follow-up to 20261206150000):
--
--   A. AUDIT LOGS: the daily `audit.retention-sweep` no longer deletes audit
--      partitions by default. `drop_audit_events_partition` now refuses unless the
--      `audit_logs` retention policy is APPROVED (action 'delete' + a period +
--      approved_by/approved_at, the one approval mechanism of the framework; only
--      the owner role can write that row) AND the month ended more than the
--      approved period ago. No partition, row or setting is changed here: the
--      function only becomes stricter. The application adds a second, code-level
--      gate (AUDIT_PARTITION_DROP_ENABLED) in front of this one.
--   D. LEGAL HOLDS get an explicit scope: 'hospital' (hospital_id NOT NULL, as every
--      existing row) or 'platform' (hospital_id NULL; patient/user subjects that
--      follow the subject across hospitals, and the only way to hold a category
--      that has no hospital key). A hospital reads only its own hospital-scope
--      holds; platform-scope holds are readable only by a system scope acting for
--      an active platform administrator. A hold can no longer be released by the
--      user who placed it. Placement and release stay SECURITY DEFINER-only, signed
--      system scope + active platform administrator, and are recorded in
--      app_rls_private.privileged_operations (append-only).
--      Also (review M1/M2): `retention_sources.holds_enforced` marks the sources whose deletion path
--      honours holds; a hold on a category with no such source is refused (0A000). The two-person rule is a
--      table CHECK, and the audit trail is a row trigger, so neither depends on the functions.
--   E. DRY RUN: `retention_dry_run_rows` is the STABLE (read-only) evaluator;
--      `retention_dry_run` records its result. Nothing here can delete, anonymise
--      or archive a row.
BEGIN;

-- ── 1. legal_holds: explicit scope ────────────────────────────────────────
ALTER TABLE public.legal_holds ADD COLUMN IF NOT EXISTS scope varchar(10) NOT NULL DEFAULT 'hospital';
ALTER TABLE public.legal_holds ALTER COLUMN hospital_id DROP NOT NULL;
ALTER TABLE public.legal_holds DROP CONSTRAINT IF EXISTS legal_holds_scope_check;
ALTER TABLE public.legal_holds ADD CONSTRAINT legal_holds_scope_check CHECK (
  (scope = 'hospital' AND hospital_id IS NOT NULL)
  OR (scope = 'platform' AND hospital_id IS NULL AND subject_type IN ('patient', 'user')));

-- The active-hold key already folds a NULL hospital to the nil uuid, so one active platform hold per
-- (category, subject) holds.

-- M1: which sources' deletion paths actually honour a hold. TRUE only where either the deleter checks it
-- (audit_events: drop_audit_events_partition refuses while a hold exists) or NO application deleter exists
-- (verified by search of backend/src: nothing deletes these tables, and any future deleter must call
-- retention_assert_action_permitted). FALSE where an existing deleter does not consult holds
-- (ai_conversations, idempotency_records, job_dead_letters, job_schedule_leases, saved_reports) or where it was
-- not verified (sessions, login_events, otp_codes, files, patient_documents, report_exports).
ALTER TABLE public.retention_sources ADD COLUMN IF NOT EXISTS holds_enforced boolean NOT NULL DEFAULT false;
UPDATE public.retention_sources SET holds_enforced = true
 WHERE source_table IN ('audit_events', 'medical_records', 'hospital_medical_records', 'lab_orders', 'prescriptions',
                        'appointments', 'legacy_clinical_entries', 'conversations', 'notifications', 'domain_events');

-- M2: the two-person rule at table level (also binds the owner), and the audit trail as a row trigger.
ALTER TABLE public.legal_holds DROP CONSTRAINT IF EXISTS legal_holds_releaser_differs_check;
ALTER TABLE public.legal_holds ADD CONSTRAINT legal_holds_releaser_differs_check
  CHECK (released_by IS NULL OR released_by <> placed_by) NOT VALID;
ALTER TABLE public.legal_holds VALIDATE CONSTRAINT legal_holds_releaser_differs_check;

CREATE OR REPLACE FUNCTION public.legal_holds_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    PERFORM app_rls_private.record_privileged_operation('retention.legal_hold.place',
      jsonb_build_object('hold', NEW.id, 'category', NEW.category, 'scope', NEW.scope, 'subject_type', NEW.subject_type,
                         'hospital_id', NEW.hospital_id, 'placed_by', NEW.placed_by));
  ELSIF NEW.released_at IS NOT NULL AND OLD.released_at IS NULL THEN
    PERFORM app_rls_private.record_privileged_operation('retention.legal_hold.release',
      jsonb_build_object('hold', NEW.id, 'category', NEW.category, 'scope', NEW.scope,
                         'placed_by', NEW.placed_by, 'released_by', NEW.released_by));
  END IF;
  RETURN NULL;
END
$fn$;
REVOKE ALL ON FUNCTION public.legal_holds_audit() FROM PUBLIC;
DROP TRIGGER IF EXISTS legal_holds_audit_trg ON public.legal_holds;
CREATE TRIGGER legal_holds_audit_trg AFTER INSERT OR UPDATE ON public.legal_holds
  FOR EACH ROW EXECUTE FUNCTION public.legal_holds_audit();

-- Is this user an active platform administrator? (the one authority the hold functions require)
CREATE OR REPLACE FUNCTION public.retention_is_platform_admin(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.platform_admin_grants g
      JOIN public.users u ON u.id = g.user_id
      JOIN public.roles r ON r.id = u.role_id
     WHERE g.user_id = p_user AND g.revoked_at IS NULL
       AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'admin')
$fn$;
REVOKE ALL ON FUNCTION public.retention_is_platform_admin(uuid) FROM PUBLIC;

-- A hospital reads only ITS OWN hospital-scope holds (never another hospital's, never a platform one).
-- A system scope reads hospital-scope holds as before; platform-scope holds only when the system scope acts
-- for an active platform administrator.
DROP POLICY IF EXISTS legal_holds_read ON public.legal_holds;
CREATE POLICY legal_holds_read ON public.legal_holds FOR SELECT USING (
  (scope = 'hospital' AND (
     (SELECT app_rls.scope()) = 'system'
     OR ((SELECT app_rls.scope()) = 'hospital' AND hospital_id = (SELECT app_rls.current_hospital_id()))))
  OR (scope = 'platform' AND (SELECT app_rls.scope()) = 'system'
      AND (SELECT public.retention_is_platform_admin((SELECT app_rls.current_user_id())))));

-- ── 2. Placing and releasing ─────────────────────────────────────────────
-- Hospital-scope placement: unchanged rules, now also records the scope in the audit detail.
CREATE OR REPLACE FUNCTION public.place_legal_hold(
  p_category text, p_subject_type text, p_subject_id uuid, p_hospital_id uuid, p_reason text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_user uuid := public.retention_require_hold_authority();
  v_hospital uuid := p_hospital_id;
  v_id uuid;
  v_supported boolean;
BEGIN
  IF p_subject_type IS NULL OR p_subject_type NOT IN ('hospital', 'patient', 'user') OR p_subject_id IS NULL THEN
    RAISE EXCEPTION 'place_legal_hold: a subject type (hospital | patient | user) and id are required' USING ERRCODE = '22023';
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.retention_sources s WHERE s.category = p_category AND
           CASE p_subject_type WHEN 'hospital' THEN s.hospital_column WHEN 'patient' THEN s.patient_column ELSE s.user_column END IS NOT NULL)
    INTO v_supported;
  IF NOT v_supported THEN
    RAISE EXCEPTION 'place_legal_hold: category "%" has no source keyed by %', p_category, p_subject_type USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.retention_sources s WHERE s.category = p_category AND s.holds_enforced AND
           CASE p_subject_type WHEN 'hospital' THEN s.hospital_column WHEN 'patient' THEN s.patient_column ELSE s.user_column END IS NOT NULL) THEN
    RAISE EXCEPTION 'place_legal_hold: no deletion path of category "%" honours holds yet (its deleter is not wired to retention_assert_action_permitted); a hold would give false assurance', p_category
      USING ERRCODE = '0A000';
  END IF;
  IF p_subject_type <> 'hospital' AND p_hospital_id IS NULL THEN
    RAISE EXCEPTION 'place_legal_hold: a patient or user hold names the hospital whose data it protects (or use place_platform_legal_hold)' USING ERRCODE = '22023';
  END IF;
  IF p_subject_type = 'hospital' THEN
    IF v_hospital IS NOT NULL AND v_hospital <> p_subject_id THEN
      RAISE EXCEPTION 'place_legal_hold: a hospital hold names its own hospital' USING ERRCODE = '22023';
    END IF;
    v_hospital := p_subject_id;
  END IF;
  IF (p_subject_type = 'hospital' AND NOT EXISTS (SELECT 1 FROM public.hospitals WHERE id = p_subject_id))
     OR (p_subject_type = 'patient' AND NOT EXISTS (SELECT 1 FROM public.patients WHERE id = p_subject_id))
     OR (p_subject_type = 'user' AND NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_subject_id))
     OR (v_hospital IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hospitals WHERE id = v_hospital)) THEN
    RAISE EXCEPTION 'place_legal_hold: the subject does not exist' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('legal_hold:' || p_category || p_subject_type || p_subject_id::text, 0));
  SELECT h.id INTO v_id FROM public.legal_holds h
   WHERE h.category = p_category AND h.subject_type = p_subject_type AND h.subject_id = p_subject_id
     AND h.hospital_id IS NOT DISTINCT FROM v_hospital AND h.released_at IS NULL;
  IF v_id IS NOT NULL THEN
    RETURN v_id;   -- already held: placing again is a no-op
  END IF;
  INSERT INTO public.legal_holds (category, subject_type, subject_id, hospital_id, scope, reason, placed_by)
  VALUES (p_category, p_subject_type, p_subject_id, v_hospital, 'hospital', btrim(p_reason), v_user)
  RETURNING id INTO v_id;
  -- audited by legal_holds_audit_trg
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION public.place_legal_hold(text, text, uuid, uuid, text) FROM PUBLIC;

-- Platform-scope placement: a patient or user followed across every hospital (hospital_id NULL).
CREATE OR REPLACE FUNCTION public.place_platform_legal_hold(
  p_category text, p_subject_type text, p_subject_id uuid, p_reason text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_user uuid := public.retention_require_hold_authority();
  v_id uuid;
  v_supported boolean;
BEGIN
  IF p_subject_type IS NULL OR p_subject_type NOT IN ('patient', 'user') OR p_subject_id IS NULL THEN
    RAISE EXCEPTION 'place_platform_legal_hold: a subject type (patient | user) and id are required' USING ERRCODE = '22023';
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.retention_sources s WHERE s.category = p_category AND
           CASE p_subject_type WHEN 'patient' THEN s.patient_column ELSE s.user_column END IS NOT NULL)
    INTO v_supported;
  IF NOT v_supported THEN
    RAISE EXCEPTION 'place_platform_legal_hold: category "%" has no source keyed by %', p_category, p_subject_type USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.retention_sources s WHERE s.category = p_category AND s.holds_enforced AND
           CASE p_subject_type WHEN 'patient' THEN s.patient_column ELSE s.user_column END IS NOT NULL) THEN
    RAISE EXCEPTION 'place_platform_legal_hold: no deletion path of category "%" honours holds yet (its deleter is not wired to retention_assert_action_permitted)', p_category
      USING ERRCODE = '0A000';
  END IF;
  IF (p_subject_type = 'patient' AND NOT EXISTS (SELECT 1 FROM public.patients WHERE id = p_subject_id))
     OR (p_subject_type = 'user' AND NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_subject_id)) THEN
    RAISE EXCEPTION 'place_platform_legal_hold: the subject does not exist' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('legal_hold:' || p_category || p_subject_type || p_subject_id::text, 0));
  SELECT h.id INTO v_id FROM public.legal_holds h
   WHERE h.category = p_category AND h.subject_type = p_subject_type AND h.subject_id = p_subject_id
     AND h.hospital_id IS NULL AND h.released_at IS NULL;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  INSERT INTO public.legal_holds (category, subject_type, subject_id, hospital_id, scope, reason, placed_by)
  VALUES (p_category, p_subject_type, p_subject_id, NULL, 'platform', btrim(p_reason), v_user)
  RETURNING id INTO v_id;
  -- audited by legal_holds_audit_trg
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION public.place_platform_legal_hold(text, text, uuid, text) FROM PUBLIC;

-- Release: an authorised user OTHER THAN the one who placed the hold (two-person rule).
CREATE OR REPLACE FUNCTION public.release_legal_hold(p_hold_id uuid, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_user uuid := public.retention_require_hold_authority();
  v_hold public.legal_holds%ROWTYPE;
BEGIN
  SELECT * INTO v_hold FROM public.legal_holds WHERE id = p_hold_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'release_legal_hold: no such hold' USING ERRCODE = '22023';
  END IF;
  IF v_hold.released_at IS NOT NULL THEN
    RETURN false;  -- already released: idempotent
  END IF;
  IF v_hold.placed_by = v_user THEN
    RAISE EXCEPTION 'release_legal_hold: a hold cannot be released by the user who placed it; another authorised user must release it'
      USING ERRCODE = '42501';
  END IF;
  UPDATE public.legal_holds SET released_by = v_user, released_at = CURRENT_TIMESTAMP, release_reason = btrim(p_reason)
   WHERE id = p_hold_id;
  -- audited by legal_holds_audit_trg
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.release_legal_hold(uuid, text) FROM PUBLIC;

-- ── 3. The guard: platform-scope holds apply in every hospital ────────────
CREATE OR REPLACE FUNCTION public.retention_assert_action_permitted(
  p_category text, p_hospital_id uuid DEFAULT NULL, p_patient_id uuid DEFAULT NULL, p_user_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  pol public.retention_policies%ROWTYPE;
  v_state text;
BEGIN
  SELECT * INTO pol FROM public.retention_policies WHERE category = p_category;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'retention: unknown category "%"', p_category USING ERRCODE = '55000';
  END IF;
  v_state := public.retention_policy_state(pol.action, pol.retention_days, pol.approved_by, pol.approved_at, pol.app_action_allowed);
  IF v_state = 'external' THEN
    RAISE EXCEPTION 'retention: category % is held outside the application; the application has no action on it', p_category
      USING ERRCODE = '55000';
  ELSIF v_state = 'unset' THEN
    RAISE EXCEPTION 'retention: category % has no approved action and period (pending owner approval)', p_category
      USING ERRCODE = '55000';
  ELSIF v_state = 'retain' THEN
    RAISE EXCEPTION 'retention: category % is set to retain; there is nothing to act on', p_category USING ERRCODE = '55000';
  END IF;
  IF pol.legal_hold THEN
    RAISE EXCEPTION 'retention: category % is under legal hold', p_category USING ERRCODE = '55000';
  END IF;
  -- FAIL CLOSED: ANY applicable hold refuses (hospital, patient, user; hospital- and platform-scope). A hold is
  -- applicable when it names this subject and (it is platform-scope, or the hospital matches, or the caller did not
  -- say which hospital: conservative). With no subject at all, any active hold in the category refuses.
  IF EXISTS (
    SELECT 1 FROM public.legal_holds h
     WHERE h.category = p_category AND h.released_at IS NULL
       AND ((p_hospital_id IS NULL AND p_patient_id IS NULL AND p_user_id IS NULL)
            OR (h.subject_type = 'hospital' AND (p_hospital_id IS NULL OR h.subject_id = p_hospital_id))
            OR (h.subject_type = 'patient' AND h.subject_id = p_patient_id
                AND (p_hospital_id IS NULL OR h.hospital_id IS NULL OR h.hospital_id = p_hospital_id))
            OR (h.subject_type = 'user' AND h.subject_id = p_user_id
                AND (p_hospital_id IS NULL OR h.hospital_id IS NULL OR h.hospital_id = p_hospital_id)))) THEN
    RAISE EXCEPTION 'retention: an active legal hold applies to this action' USING ERRCODE = '55000';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_assert_action_permitted(text, uuid, uuid, uuid) FROM PUBLIC;

-- ── 4. The evaluator: a read-only core, and the recorder on top of it ─────
-- retention_dry_run_rows is STABLE: it can write nothing, so it runs inside a READ ONLY transaction. It is
-- SECURITY DEFINER with the same explicit tenant boundary the recorder had (a verified system or hospital scope;
-- a hospital scope filters every source by its own hospital; platform categories are system-only; it reads
-- legal_holds as the owner so a hospital's candidate set honours holds it cannot read). It returns counts,
-- timestamps and policy state only — never a column other than the keys the registry names.
CREATE OR REPLACE FUNCTION public.retention_dry_run_rows(p_category text, p_now timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_scope    text := app_rls.scope();
  v_hospital uuid := app_rls.current_hospital_id();
  pol        public.retention_policies%ROWTYPE;
  src        public.retention_sources%ROWTYPE;
  v_state    text;
  v_now      timestamptz;
  v_cutoff   timestamptz;
  v_eval_hospital uuid;
  v_conds    text[];
  v_held     text;
  v_hold_hospital text;
  v_cand     text;
  v_where    text;
  v_sql      text;
  v_found    boolean;
  v_evaluated integer := 0;
  v_skipped  integer := 0;
  v_rows     jsonb := '[]'::jsonb;
  r          record;
BEGIN
  IF v_scope IS NULL OR v_scope NOT IN ('system', 'hospital') OR (v_scope = 'hospital' AND v_hospital IS NULL) THEN
    RAISE EXCEPTION 'retention_dry_run: requires a verified system or hospital scope' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO pol FROM public.retention_policies WHERE category = p_category;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'retention_dry_run: unknown category "%"', p_category USING ERRCODE = '22023';
  END IF;
  IF pol.scope_kind = 'platform' AND v_scope <> 'system' THEN
    RAISE EXCEPTION 'retention_dry_run: category % is platform-wide and is evaluated under system scope only', p_category
      USING ERRCODE = '42501';
  END IF;
  v_eval_hospital := CASE WHEN v_scope = 'hospital' THEN v_hospital END;
  v_now := COALESCE(p_now, statement_timestamp());
  v_state := public.retention_policy_state(pol.action, pol.retention_days, pol.approved_by, pol.approved_at, pol.app_action_allowed);
  v_cutoff := CASE WHEN v_state = 'approved' THEN v_now - pol.retention_days * interval '1 day' END;

  FOR src IN SELECT * FROM public.retention_sources WHERE category = p_category ORDER BY source_table LOOP
    IF to_regclass(format('public.%I', src.source_table)) IS NULL THEN
      RAISE EXCEPTION 'retention_dry_run: registry names a missing table %', src.source_table USING ERRCODE = '42P01';
    END IF;
    IF v_scope = 'hospital' AND src.hospital_column IS NULL THEN
      v_skipped := v_skipped + 1;
      CONTINUE;
    END IF;

    v_conds := ARRAY[]::text[];
    IF src.hospital_column IS NOT NULL THEN
      v_conds := v_conds || format('(h.subject_type = ''hospital'' AND h.subject_id = t.%I)', src.hospital_column);
    END IF;
    IF src.patient_column IS NOT NULL THEN
      v_conds := v_conds || format('(h.subject_type = ''patient'' AND h.subject_id = t.%I)', src.patient_column);
    END IF;
    IF src.user_column IS NOT NULL THEN
      v_conds := v_conds || format('(h.subject_type = ''user'' AND h.subject_id = t.%I)', src.user_column);
    END IF;
    v_hold_hospital := CASE WHEN src.hospital_column IS NULL THEN ''
      ELSE format(' AND (h.hospital_id IS NULL OR t.%1$I IS NULL OR h.hospital_id = t.%1$I)', src.hospital_column) END;
    v_held := CASE WHEN cardinality(v_conds) = 0 THEN '$3'
      ELSE format('($3 OR EXISTS (SELECT 1 FROM public.legal_holds h WHERE h.category = $2 AND h.released_at IS NULL AND (%s)%s))',
                  array_to_string(v_conds, ' OR '), v_hold_hospital) END;
    v_cand := CASE WHEN v_cutoff IS NULL THEN 'NULL::bigint'
      ELSE format('(count(*) FILTER (WHERE t.%I < $1 AND NOT x.held))::bigint', src.time_column) END;
    v_where := CASE WHEN v_scope = 'hospital' THEN format('t.%I = $4', src.hospital_column) ELSE 'true' END;

    v_sql := format(
      'SELECT %s AS hospital_id, count(*)::bigint AS total, (count(*) FILTER (WHERE x.held))::bigint AS held, %s AS candidates, min(t.%I) AS oldest '
      'FROM public.%I t CROSS JOIN LATERAL (SELECT %s AS held) x WHERE %s GROUP BY 1',
      CASE WHEN src.hospital_column IS NULL THEN 'NULL::uuid' ELSE format('t.%I', src.hospital_column) END,
      v_cand, src.time_column, src.source_table, v_held, v_where);

    v_found := false;
    FOR r IN EXECUTE v_sql USING v_cutoff, p_category, pol.legal_hold, v_hospital LOOP
      v_found := true;
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('h', r.hospital_id, 't', src.source_table,
        'total', r.total, 'held', r.held, 'cand', r.candidates, 'oldest', r.oldest));
    END LOOP;
    IF NOT v_found THEN
      v_rows := v_rows || jsonb_build_array(jsonb_build_object('h', v_eval_hospital, 't', src.source_table,
        'total', 0, 'held', 0, 'cand', CASE WHEN v_cutoff IS NULL THEN NULL ELSE 0 END, 'oldest', NULL));
    END IF;
    v_evaluated := v_evaluated + 1;
  END LOOP;

  RETURN jsonb_build_object('category', p_category, 'state', v_state, 'action', pol.action, 'days', pol.retention_days,
    'category_hold', pol.legal_hold, 'as_of', v_now, 'cutoff', v_cutoff, 'evaluated', v_evaluated, 'skipped', v_skipped,
    'rows', v_rows);
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_dry_run_rows(text, timestamptz) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.retention_dry_run(
  p_category text, p_run_key text DEFAULT NULL, p_now timestamptz DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_scope    text := app_rls.scope();
  v_hospital uuid := app_rls.current_hospital_id();
  v_user     uuid := app_rls.current_user_id();
  v_key      text;
  v_eval_hospital uuid;
  v_id       uuid;
  v_existing uuid;
  v_now      timestamptz;
  v_res      jsonb;
BEGIN
  v_key := COALESCE(NULLIF(btrim(p_run_key), ''), gen_random_uuid()::text);
  IF length(v_key) > 100 THEN
    RAISE EXCEPTION 'retention_dry_run: run key longer than 100 characters' USING ERRCODE = '22023';
  END IF;
  v_eval_hospital := CASE WHEN v_scope = 'hospital' THEN v_hospital END;
  v_now := COALESCE(p_now, statement_timestamp());
  -- The read-only core validates the scope, the category and the platform rule, and does all the counting.
  v_res := public.retention_dry_run_rows(p_category, v_now);

  -- Idempotent and retry-safe: the same (category, run key, hospital) returns the evaluation already recorded.
  PERFORM pg_advisory_xact_lock(hashtextextended('retention_dry_run:' || p_category || ':' || v_key || ':' || COALESCE(v_eval_hospital::text, ''), 0));
  SELECT e.id INTO v_existing FROM public.retention_evaluations e
   WHERE e.category = p_category AND e.run_key = v_key AND e.hospital_id IS NOT DISTINCT FROM v_eval_hospital;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  INSERT INTO public.retention_evaluations (category, run_key, mode, scope, hospital_id, actor_user_id, as_of, policy_state,
      policy_action, policy_retention_days, category_legal_hold, cutoff, sources_evaluated, sources_skipped)
  VALUES (p_category, v_key, 'dry_run', v_scope, v_eval_hospital, v_user, v_now, v_res->>'state',
      v_res->>'action', NULLIF(v_res->>'days', '')::integer, (v_res->>'category_hold')::boolean,
      NULLIF(v_res->>'cutoff', '')::timestamptz, (v_res->>'evaluated')::integer, (v_res->>'skipped')::integer)
  RETURNING id INTO v_id;

  INSERT INTO public.retention_evaluation_items (evaluation_id, hospital_id, source_table, total_count, held_count, candidate_count, oldest_at)
  SELECT v_id, NULLIF(j->>'h', '')::uuid, j->>'t', (j->>'total')::bigint, (j->>'held')::bigint,
         NULLIF(j->>'cand', '')::bigint, NULLIF(j->>'oldest', '')::timestamptz
    FROM jsonb_array_elements(v_res->'rows') j;

  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_dry_run(text, text, timestamptz) FROM PUBLIC;

-- ── 5. Audit partition drop: paused until the owner approves a period ─────
-- The approved period of the `audit_logs` category, or NULL = deletion is NOT approved. The same
-- approval mechanism every category uses (retention_policies; only the owner role can write it).
CREATE OR REPLACE FUNCTION public.audit_partition_drop_days() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p.retention_days FROM public.retention_policies p
   WHERE p.category = 'audit_logs' AND p.action = 'delete'
     AND public.retention_policy_state(p.action, p.retention_days, p.approved_by, p.approved_at, p.app_action_allowed) = 'approved'
$fn$;
REVOKE ALL ON FUNCTION public.audit_partition_drop_days() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.drop_audit_events_partition(partition_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  rel regclass;
  upper_bound timestamptz;
  approved_days integer;
BEGIN
  -- H1: only the ledger owner or the audit maintenance role, never the
  -- application runtime role, however EXECUTE was granted.
  IF NOT public.audit_retention_entitled() THEN
    RAISE EXCEPTION 'drop_audit_events_partition: % may not run audit retention', session_user
      USING ERRCODE = '42501';
  END IF;

  IF partition_name IS NULL OR partition_name !~ '^audit_events_[0-9]{4}_[0-9]{2}$' THEN
    RAISE EXCEPTION 'drop_audit_events_partition: "%" is not an audit_events month partition', partition_name
      USING ERRCODE = '22023';
  END IF;

  -- D-07: never while a legal hold exists on the audit ledger.
  IF public.audit_retention_hold_active() THEN
    RAISE EXCEPTION 'drop_audit_events_partition: refused, a legal hold is active on audit_logs'
      USING ERRCODE = '55000';
  END IF;

  rel := to_regclass(format('public.%I', partition_name));
  IF rel IS NULL THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_inherits WHERE inhrelid = rel AND inhparent = 'public.audit_events'::regclass
  ) THEN
    RAISE EXCEPTION 'drop_audit_events_partition: % is not a partition of audit_events', partition_name
      USING ERRCODE = '42809';
  END IF;

  SELECT substring(pg_get_expr(c.relpartbound, c.oid) FROM 'TO \(''([^'']+)''')::timestamptz
    INTO upper_bound
    FROM pg_class c WHERE c.oid = rel;
  IF upper_bound IS NULL OR upper_bound > now() THEN
    RAISE EXCEPTION 'drop_audit_events_partition: % still covers the current or a future month', partition_name
      USING ERRCODE = '22023';
  END IF;

  -- Owner decision (ADR-058): deleting audit logs is PAUSED until the owner approves a period. The audit_logs
  -- retention policy must be approved (action 'delete', a period, approver and time) and the month must have
  -- ended more than that period ago. Unapproved, unreadable or missing policy => refuse (fail-safe).
  approved_days := public.audit_partition_drop_days();
  IF approved_days IS NULL THEN
    RAISE EXCEPTION 'drop_audit_events_partition: refused, deleting audit logs is not approved (the audit_logs retention policy has no approved delete period)'
      USING ERRCODE = '55000';
  END IF;
  IF upper_bound > now() - approved_days * interval '1 day' THEN
    RAISE EXCEPTION 'drop_audit_events_partition: refused, % is inside the approved audit retention period', partition_name
      USING ERRCODE = '55000';
  END IF;

  EXECUTE format('DROP TABLE public.%I', partition_name);
  -- D-01: a privileged, irreversible operation leaves a trail.
  PERFORM app_rls_private.record_privileged_operation(
    'audit.retention.drop_partition', jsonb_build_object('partition', partition_name, 'upper_bound', upper_bound,
                                                         'approved_days', approved_days));
END
$fn$;

-- ── 6. Grants ────────────────────────────────────────────────────────────
DO $grants$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.retention_dry_run_rows(text, timestamptz) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.place_platform_legal_hold(text, text, uuid, text) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.retention_is_platform_admin(uuid) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.audit_partition_drop_days() TO %s', g.role);
  END LOOP;
  IF to_regrole('medora_audit_maintenance') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.audit_partition_drop_days() TO medora_audit_maintenance;
  END IF;
END
$grants$;

SELECT app_rls_private.ensure_signed_context_policies();

COMMIT;
