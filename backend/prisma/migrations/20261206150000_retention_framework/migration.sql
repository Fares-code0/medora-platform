-- D-07 / ADR-058 — a category-organised, NON-DESTRUCTIVE retention framework.
--
-- Owner decision 7: the retention POLICY DIRECTION is approved; the periods and
-- the legal rules are PENDING; no automatic irreversible deletion is approved.
-- So this migration adds the machinery to MEASURE and to HOLD, and nothing that
-- can delete, anonymise or archive a row:
--
--   * retention_policies   + `scope_kind`, `app_action_allowed`, and five more
--                          categories (additive; every row stays action NULL /
--                          retention_days NULL = "pending owner approval");
--   * retention_sources    which table(s) hold a category, and by which column
--                          they are aged / tenant-scoped / subject-scoped;
--   * legal_holds          per-subject holds (patient | hospital | user), an
--                          append-only history, placed and released only through
--                          SECURITY DEFINER functions that require a signed
--                          system scope AND an active platform administrator;
--   * retention_evaluations(+_items)  one append-only row per dry-run, with the
--                          per-hospital counts it produced; `mode` can only be
--                          'dry_run' (CHECK) — there is no execute mode;
--   * retention_dry_run()  the evaluator (SECURITY INVOKER: it sees what the
--                          caller's tenant context lets it see; one category per
--                          run; idempotent per run key);
--   * retention_assert_action_permitted()  the guard any FUTURE destructive job
--                          must call: refuses unset period, unapproved action,
--                          external category, category hold, subject hold;
--   * audit_retention_hold_active() + drop_audit_events_partition() refuses
--                          while a hold exists on `audit_logs`. With no hold (today)
--                          the audit partition drop behaves exactly as before.
--
-- Nothing here reads patient/clinical CONTENT: the evaluator only counts rows and
-- takes min(timestamp). See docs/adr/ADR-058-retention-framework.md.
BEGIN;

-- ── 1. retention_policies: additive columns and categories ────────────────
ALTER TABLE public.retention_policies
  ADD COLUMN IF NOT EXISTS scope_kind varchar(10) NOT NULL DEFAULT 'tenant',
  ADD COLUMN IF NOT EXISTS app_action_allowed boolean NOT NULL DEFAULT true;

ALTER TABLE public.retention_policies DROP CONSTRAINT IF EXISTS retention_policies_scope_kind_check;
ALTER TABLE public.retention_policies
  ADD CONSTRAINT retention_policies_scope_kind_check CHECK (scope_kind IN ('tenant', 'platform', 'external'));
-- A category the application cannot act on can never carry an action.
ALTER TABLE public.retention_policies DROP CONSTRAINT IF EXISTS retention_policies_external_no_action;
ALTER TABLE public.retention_policies
  ADD CONSTRAINT retention_policies_external_no_action
  CHECK (app_action_allowed OR action IS NULL OR action = 'retain');

INSERT INTO public.retention_policies (category, data_location, current_behaviour, scope_kind, app_action_allowed) VALUES
  ('uploaded_documents', 'patient_documents, doctor_verification_documents, record_attachments, lab_attachments (metadata rows; the stored objects are files)',
   'Kept indefinitely; soft delete only; objects of soft-deleted rows are removed by files.orphan-sweep.', 'tenant', true),
  ('temporary_files', 'report_exports (generated export artefacts; carry expires_at)',
   'Rows carry an expiry; no retention period is chosen by the platform.', 'platform', true),
  ('backups', 'database base backups, WAL archives and any backup_artifact files (outside the application database)',
   'Held outside the application. Backup expiry is an infrastructure setting (runbook); it is NOT application-record deletion and the application has no action on it.', 'external', false),
  ('job_dead_letters', 'job_dead_letters',
   'jobs.dead-letter-retention-sweep deletes entries older than DEAD_LETTER_RETENTION_DAYS (default 30) — an existing active job, see ADR-058 owner decisions.', 'platform', true),
  ('job_schedule_leases', 'job_schedule_leases',
   'Lease rows are deleted by the schedule-lease store as slots age — an existing active mechanism, see ADR-058 owner decisions.', 'platform', true)
ON CONFLICT (category) DO NOTHING;

-- Categories whose rows carry no hospital are platform-wide: only a system scope may evaluate them.
UPDATE public.retention_policies SET scope_kind = 'platform'
 WHERE category IN ('idempotency_records', 'sessions', 'login_events', 'otp_codes', 'reports')
   AND scope_kind = 'tenant';

-- ── 2. The registry: where a category lives and how it is aged / scoped ───
CREATE TABLE IF NOT EXISTS public.retention_sources (
  category        varchar(60) NOT NULL REFERENCES public.retention_policies (category) ON DELETE RESTRICT,
  source_table    varchar(63) NOT NULL,
  time_column     varchar(63) NOT NULL,
  hospital_column varchar(63),
  patient_column  varchar(63),
  user_column     varchar(63),
  created_at      timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT retention_sources_pkey PRIMARY KEY (category, source_table),
  CONSTRAINT retention_sources_names_check CHECK (
    source_table ~ '^[a-z][a-z0-9_]*$' AND time_column ~ '^[a-z][a-z0-9_]*$'
    AND (hospital_column IS NULL OR hospital_column ~ '^[a-z][a-z0-9_]*$')
    AND (patient_column IS NULL OR patient_column ~ '^[a-z][a-z0-9_]*$')
    AND (user_column IS NULL OR user_column ~ '^[a-z][a-z0-9_]*$'))
);
ALTER TABLE public.retention_sources ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS retention_sources_read ON public.retention_sources;
CREATE POLICY retention_sources_read ON public.retention_sources FOR SELECT USING (true);
REVOKE ALL ON TABLE public.retention_sources FROM PUBLIC;

INSERT INTO public.retention_sources (category, source_table, time_column, hospital_column, patient_column, user_column) VALUES
  ('clinical_records',  'medical_records',          'created_at',  'hospital_id',        'patient_id', NULL),
  ('clinical_records',  'hospital_medical_records', 'created_at',  'hospital_id',        'patient_id', NULL),
  ('lab_orders',        'lab_orders',               'created_at',  'hospital_id',        'patient_id', NULL),
  ('prescriptions',     'prescriptions',            'created_at',  'hospital_id',        'patient_id', NULL),
  ('appointments',      'appointments',             'created_at',  'hospital_id',        'patient_id', NULL),
  ('legacy_clinical_provenance', 'legacy_clinical_entries', 'imported_at', 'source_hospital_id', 'patient_id', NULL),
  ('ai_conversations',  'ai_conversations',         'created_at',  'hospital_id',        'patient_id', 'owner_id'),
  ('messages',          'conversations',            'created_at',  'hospital_id',        'patient_id', NULL),
  ('notifications',     'notifications',            'created_at',  'hospital_id',        'patient_id', 'recipient_id'),
  ('domain_events',     'domain_events',            'created_at',  'hospital_id',        NULL,         NULL),
  ('audit_logs',        'audit_events',             'occurred_at', 'hospital_id',        NULL,         'actor_id'),
  ('idempotency_records','idempotency_records',     'created_at',  NULL,                 NULL,         'user_id'),
  ('sessions',          'sessions',                 'started_at',  NULL,                 NULL,         'user_id'),
  ('login_events',      'login_events',             'occurred_at', NULL,                 NULL,         'user_id'),
  ('otp_codes',         'otp_codes',                'created_at',  NULL,                 NULL,         'user_id'),
  ('files',             'files',                    'created_at',  'hospital_id',        NULL,         'uploaded_by'),
  ('uploaded_documents','patient_documents',        'uploaded_at', 'hospital_id',        'patient_id', 'uploaded_by'),
  ('temporary_files',   'report_exports',           'requested_at', NULL,                NULL,         'requested_by'),
  ('reports',           'saved_reports',            'created_at',  NULL,                 NULL,         'owner_id'),
  ('job_dead_letters',  'job_dead_letters',         'failed_at',   NULL,                 NULL,         NULL),
  ('job_schedule_leases','job_schedule_leases',     'slot_start',  NULL,                 NULL,         NULL)
ON CONFLICT (category, source_table) DO NOTHING;

-- ── 3. Per-subject legal holds (append-only history) ──────────────────────
CREATE TABLE IF NOT EXISTS public.legal_holds (
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  category       varchar(60) NOT NULL REFERENCES public.retention_policies (category) ON DELETE RESTRICT,
  subject_type   varchar(10) NOT NULL,
  subject_id     uuid NOT NULL,
  -- Every hold belongs to ONE hospital's data: a hospital scope never sees another hospital's holds
  -- (nor their reasons). A cross-hospital matter is one hold per hospital.
  hospital_id    uuid NOT NULL,
  reason         varchar(500) NOT NULL,
  placed_by      uuid NOT NULL,
  placed_at      timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  released_by    uuid,
  released_at    timestamptz(3),
  release_reason varchar(500),
  CONSTRAINT legal_holds_pkey PRIMARY KEY (id),
  CONSTRAINT legal_holds_subject_type_check CHECK (subject_type IN ('hospital', 'patient', 'user')),
  CONSTRAINT legal_holds_reason_check CHECK (length(btrim(reason)) >= 5),
  CONSTRAINT legal_holds_hospital_subject_check CHECK (subject_type <> 'hospital' OR hospital_id = subject_id),
  CONSTRAINT legal_holds_release_check CHECK (
    (released_at IS NULL AND released_by IS NULL AND release_reason IS NULL)
    OR (released_at IS NOT NULL AND released_by IS NOT NULL AND length(btrim(COALESCE(release_reason, ''))) >= 5))
);
-- One ACTIVE hold per (category, subject, hospital); placing again is a no-op.
CREATE UNIQUE INDEX IF NOT EXISTS legal_holds_active_key
  ON public.legal_holds (category, subject_type, subject_id, COALESCE(hospital_id, '00000000-0000-0000-0000-000000000000'::uuid))
  WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS legal_holds_subject_idx ON public.legal_holds (category, subject_type, subject_id);

ALTER TABLE public.legal_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.legal_holds FROM PUBLIC;
-- Read only: no INSERT/UPDATE/DELETE policy exists, so the runtime role can
-- change nothing directly; holds are placed and released through the two
-- SECURITY DEFINER functions below. A hospital sees its
-- own holds only. The free-text `reason` must never contain PHI.
DROP POLICY IF EXISTS legal_holds_read ON public.legal_holds;
CREATE POLICY legal_holds_read ON public.legal_holds FOR SELECT USING (
  (SELECT app_rls.scope()) = 'system'
  OR ((SELECT app_rls.scope()) = 'hospital' AND hospital_id = (SELECT app_rls.current_hospital_id())));

CREATE OR REPLACE FUNCTION public.retention_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = '42501';
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_append_only() FROM PUBLIC;

-- A hold row never changes except to be released, once, and is never deleted.
CREATE OR REPLACE FUNCTION public.legal_holds_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'legal_holds is append-only (% refused)', TG_OP USING ERRCODE = '42501';
  END IF;
  IF OLD.released_at IS NOT NULL
     OR (NEW.id, NEW.category, NEW.subject_type, NEW.subject_id, NEW.hospital_id, NEW.reason, NEW.placed_by, NEW.placed_at)
        IS DISTINCT FROM (OLD.id, OLD.category, OLD.subject_type, OLD.subject_id, OLD.hospital_id, OLD.reason, OLD.placed_by, OLD.placed_at) THEN
    RAISE EXCEPTION 'legal_holds: only a release of an active hold may be recorded' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.legal_holds_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS legal_holds_guard_trg ON public.legal_holds;
CREATE TRIGGER legal_holds_guard_trg BEFORE UPDATE OR DELETE ON public.legal_holds
  FOR EACH ROW EXECUTE FUNCTION public.legal_holds_guard();
DROP TRIGGER IF EXISTS legal_holds_no_truncate_trg ON public.legal_holds;
CREATE TRIGGER legal_holds_no_truncate_trg BEFORE TRUNCATE ON public.legal_holds
  FOR EACH STATEMENT EXECUTE FUNCTION public.retention_append_only();

-- ── 4. Evaluation history (append-only) ───────────────────────────────────
CREATE TABLE IF NOT EXISTS public.retention_evaluations (
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  category              varchar(60) NOT NULL REFERENCES public.retention_policies (category) ON DELETE RESTRICT,
  run_key               varchar(100) NOT NULL,
  mode                  varchar(10) NOT NULL DEFAULT 'dry_run',
  scope                 varchar(10) NOT NULL,
  hospital_id           uuid,
  actor_user_id         uuid,
  evaluated_at          timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  as_of                 timestamptz(3) NOT NULL,
  policy_state          varchar(10) NOT NULL,
  policy_action         varchar(20),
  policy_retention_days integer,
  category_legal_hold   boolean NOT NULL,
  cutoff                timestamptz(3),
  sources_evaluated     integer NOT NULL,
  sources_skipped       integer NOT NULL,
  CONSTRAINT retention_evaluations_pkey PRIMARY KEY (id),
  -- There is no execute mode: a destructive run needs a later migration AND an owner approval.
  CONSTRAINT retention_evaluations_mode_check CHECK (mode = 'dry_run'),
  CONSTRAINT retention_evaluations_scope_check CHECK (scope IN ('system', 'hospital')),
  CONSTRAINT retention_evaluations_hospital_check CHECK ((scope = 'hospital') = (hospital_id IS NOT NULL)),
  CONSTRAINT retention_evaluations_state_check CHECK (policy_state IN ('unset', 'retain', 'approved', 'external')),
  CONSTRAINT retention_evaluations_cutoff_check CHECK (cutoff IS NULL OR policy_state = 'approved')
);
CREATE UNIQUE INDEX IF NOT EXISTS retention_evaluations_run_key
  ON public.retention_evaluations (category, run_key, COALESCE(hospital_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS retention_evaluations_category_idx ON public.retention_evaluations (category, evaluated_at DESC);

CREATE TABLE IF NOT EXISTS public.retention_evaluation_items (
  id              bigint GENERATED ALWAYS AS IDENTITY,
  evaluation_id   uuid NOT NULL REFERENCES public.retention_evaluations (id) ON DELETE RESTRICT,
  hospital_id     uuid,
  source_table    varchar(63) NOT NULL,
  total_count     bigint NOT NULL,
  held_count      bigint NOT NULL,
  candidate_count bigint,
  oldest_at       timestamptz(3),
  CONSTRAINT retention_evaluation_items_pkey PRIMARY KEY (id),
  CONSTRAINT retention_evaluation_items_counts_check CHECK (
    total_count >= 0 AND held_count >= 0 AND held_count <= total_count
    AND (candidate_count IS NULL OR (candidate_count >= 0 AND candidate_count + held_count <= total_count)))
);
CREATE INDEX IF NOT EXISTS retention_evaluation_items_eval_idx ON public.retention_evaluation_items (evaluation_id);

ALTER TABLE public.retention_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.retention_evaluation_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.retention_evaluations FROM PUBLIC;
REVOKE ALL ON TABLE public.retention_evaluation_items FROM PUBLIC;

DROP POLICY IF EXISTS retention_evaluations_read ON public.retention_evaluations;
CREATE POLICY retention_evaluations_read ON public.retention_evaluations FOR SELECT USING (
  (SELECT app_rls.scope()) = 'system'
  OR ((SELECT app_rls.scope()) = 'hospital' AND hospital_id = (SELECT app_rls.current_hospital_id())));
-- No INSERT policy on either table: the runtime role cannot write an evaluation row directly. Rows are
-- written only by retention_dry_run() (SECURITY DEFINER, below), so a hospital cannot forge one.
DROP POLICY IF EXISTS retention_evaluation_items_read ON public.retention_evaluation_items;
CREATE POLICY retention_evaluation_items_read ON public.retention_evaluation_items FOR SELECT USING (
  (SELECT app_rls.scope()) = 'system'
  OR ((SELECT app_rls.scope()) = 'hospital' AND hospital_id = (SELECT app_rls.current_hospital_id())));
DROP TRIGGER IF EXISTS retention_evaluations_append_only_trg ON public.retention_evaluations;
CREATE TRIGGER retention_evaluations_append_only_trg BEFORE UPDATE OR DELETE ON public.retention_evaluations
  FOR EACH ROW EXECUTE FUNCTION public.retention_append_only();
DROP TRIGGER IF EXISTS retention_evaluations_no_truncate_trg ON public.retention_evaluations;
CREATE TRIGGER retention_evaluations_no_truncate_trg BEFORE TRUNCATE ON public.retention_evaluations
  FOR EACH STATEMENT EXECUTE FUNCTION public.retention_append_only();
DROP TRIGGER IF EXISTS retention_evaluation_items_append_only_trg ON public.retention_evaluation_items;
CREATE TRIGGER retention_evaluation_items_append_only_trg BEFORE UPDATE OR DELETE ON public.retention_evaluation_items
  FOR EACH ROW EXECUTE FUNCTION public.retention_append_only();
DROP TRIGGER IF EXISTS retention_evaluation_items_no_truncate_trg ON public.retention_evaluation_items;
CREATE TRIGGER retention_evaluation_items_no_truncate_trg BEFORE TRUNCATE ON public.retention_evaluation_items
  FOR EACH STATEMENT EXECUTE FUNCTION public.retention_append_only();

-- ── 5. Policy state (the one definition the evaluator and the guard share) ─
CREATE OR REPLACE FUNCTION public.retention_policy_state(
  p_action text, p_days integer, p_approved_by uuid, p_approved_at timestamptz, p_app_action_allowed boolean)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $fn$
  SELECT CASE
    WHEN NOT p_app_action_allowed THEN 'external'
    WHEN p_action = 'retain' THEN 'retain'
    WHEN p_action IS NULL OR p_days IS NULL THEN 'unset'
    WHEN p_approved_by IS NOT NULL AND p_approved_at IS NOT NULL THEN 'approved'
    ELSE 'unset'
  END
$fn$;
REVOKE ALL ON FUNCTION public.retention_policy_state(text, integer, uuid, timestamptz, boolean) FROM PUBLIC;

-- ── 6. The evaluator: dry-run only ────────────────────────────────────────
-- SECURITY DEFINER (pinned search_path) so the evaluation rows can be written only here, never by a
-- caller. The tenant boundary is therefore explicit, not inherited from RLS: the function refuses any
-- scope but a verified 'system' or 'hospital' (the getters verify the signature), restricts a hospital
-- scope with `hospital_column = <own hospital>` on EVERY source (sources without a hospital column are
-- skipped), and evaluates `platform` categories under 'system' only. It reads legal_holds as the owner,
-- so a hospital's candidate set honours holds without the caller ever reading them. It reads no column but
-- the time, hospital, patient and user keys the registry names, and writes only
-- the append-only evaluation rows. One call = one category.
CREATE OR REPLACE FUNCTION public.retention_dry_run(
  p_category text, p_run_key text DEFAULT NULL, p_now timestamptz DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_scope    text := app_rls.scope();
  v_hospital uuid := app_rls.current_hospital_id();
  v_user     uuid := app_rls.current_user_id();
  pol        public.retention_policies%ROWTYPE;
  src        public.retention_sources%ROWTYPE;
  v_state    text;
  v_now      timestamptz;
  v_cutoff   timestamptz;
  v_key      text;
  v_eval_hospital uuid;
  v_id       uuid;
  v_existing uuid;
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

  v_key := COALESCE(NULLIF(btrim(p_run_key), ''), gen_random_uuid()::text);
  IF length(v_key) > 100 THEN
    RAISE EXCEPTION 'retention_dry_run: run key longer than 100 characters' USING ERRCODE = '22023';
  END IF;
  v_eval_hospital := CASE WHEN v_scope = 'hospital' THEN v_hospital END;

  -- Idempotent and retry-safe: the same (category, run key, hospital) returns
  -- the evaluation already recorded and writes nothing.
  PERFORM pg_advisory_xact_lock(hashtextextended('retention_dry_run:' || p_category || ':' || v_key || ':' || COALESCE(v_eval_hospital::text, ''), 0));
  SELECT e.id INTO v_existing FROM public.retention_evaluations e
   WHERE e.category = p_category AND e.run_key = v_key AND e.hospital_id IS NOT DISTINCT FROM v_eval_hospital;
  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  v_now := COALESCE(p_now, statement_timestamp());
  v_state := public.retention_policy_state(pol.action, pol.retention_days, pol.approved_by, pol.approved_at, pol.app_action_allowed);
  -- A cutoff exists only for an approved policy. Unset / retain / external: counts only.
  v_cutoff := CASE WHEN v_state = 'approved' THEN v_now - pol.retention_days * interval '1 day' END;

  FOR src IN SELECT * FROM public.retention_sources WHERE category = p_category ORDER BY source_table LOOP
    IF to_regclass(format('public.%I', src.source_table)) IS NULL THEN
      RAISE EXCEPTION 'retention_dry_run: registry names a missing table %', src.source_table USING ERRCODE = '42P01';
    END IF;
    IF v_scope = 'hospital' AND src.hospital_column IS NULL THEN
      v_skipped := v_skipped + 1;   -- cannot be bounded to one hospital: never counted under a hospital scope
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
    -- A hold scoped to a hospital protects only that hospital's rows; where the
    -- row has no hospital the hold applies (conservative).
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

  INSERT INTO public.retention_evaluations (category, run_key, mode, scope, hospital_id, actor_user_id, as_of, policy_state,
      policy_action, policy_retention_days, category_legal_hold, cutoff, sources_evaluated, sources_skipped)
  VALUES (p_category, v_key, 'dry_run', v_scope, v_eval_hospital, v_user, v_now, v_state,
      pol.action, pol.retention_days, pol.legal_hold, v_cutoff, v_evaluated, v_skipped)
  RETURNING id INTO v_id;

  INSERT INTO public.retention_evaluation_items (evaluation_id, hospital_id, source_table, total_count, held_count, candidate_count, oldest_at)
  SELECT v_id, NULLIF(j->>'h', '')::uuid, j->>'t', (j->>'total')::bigint, (j->>'held')::bigint,
         NULLIF(j->>'cand', '')::bigint, NULLIF(j->>'oldest', '')::timestamptz
    FROM jsonb_array_elements(v_rows) j;

  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_dry_run(text, text, timestamptz) FROM PUBLIC;

-- ── 7. The guard every future destructive job must call ───────────────────
-- SECURITY DEFINER so it sees EVERY hold whatever the caller's tenant scope.
-- It returns nothing; it raises (55000) unless the action is permitted. Today
-- every category is unset or external, so it raises for all of them.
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
  -- ANY applicable hold refuses (hospital, patient and user are all checked). A hold is applicable when it
  -- names this subject and (the hospital matches or the caller did not say which hospital: conservative).
  -- With no subject at all, any active hold in the category refuses.
  IF EXISTS (
    SELECT 1 FROM public.legal_holds h
     WHERE h.category = p_category AND h.released_at IS NULL
       AND ((p_hospital_id IS NULL AND p_patient_id IS NULL AND p_user_id IS NULL)
            OR (h.subject_type = 'hospital' AND (p_hospital_id IS NULL OR h.subject_id = p_hospital_id))
            OR (h.subject_type = 'patient' AND h.subject_id = p_patient_id AND (p_hospital_id IS NULL OR h.hospital_id = p_hospital_id))
            OR (h.subject_type = 'user'    AND h.subject_id = p_user_id    AND (p_hospital_id IS NULL OR h.hospital_id = p_hospital_id)))) THEN
    RAISE EXCEPTION 'retention: an active legal hold applies to this action' USING ERRCODE = '55000';
  END IF;
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_assert_action_permitted(text, uuid, uuid, uuid) FROM PUBLIC;

-- ── 8. Placing and releasing a hold: the only write path ──────────────────
CREATE OR REPLACE FUNCTION public.retention_require_hold_authority() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE v_user uuid := app_rls.current_user_id();
BEGIN
  IF app_rls.scope() IS DISTINCT FROM 'system' OR v_user IS NULL THEN
    RAISE EXCEPTION 'legal hold: requires a verified system scope with an acting user' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_admin_grants g
      JOIN public.users u ON u.id = g.user_id
      JOIN public.roles r ON r.id = u.role_id
     WHERE g.user_id = v_user AND g.revoked_at IS NULL
       AND u.status = 'active' AND u.deleted_at IS NULL AND r.code = 'admin') THEN
    RAISE EXCEPTION 'legal hold: only an active platform administrator may place or release a hold' USING ERRCODE = '42501';
  END IF;
  RETURN v_user;
END
$fn$;
REVOKE ALL ON FUNCTION public.retention_require_hold_authority() FROM PUBLIC;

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
  -- A hold no registered source can match would protect nothing: refuse it.
  SELECT EXISTS (SELECT 1 FROM public.retention_sources s WHERE s.category = p_category AND
           CASE p_subject_type WHEN 'hospital' THEN s.hospital_column WHEN 'patient' THEN s.patient_column ELSE s.user_column END IS NOT NULL)
    INTO v_supported;
  IF NOT v_supported THEN
    RAISE EXCEPTION 'place_legal_hold: category "%" has no source keyed by %', p_category, p_subject_type USING ERRCODE = '22023';
  END IF;
  IF p_subject_type <> 'hospital' AND p_hospital_id IS NULL THEN
    RAISE EXCEPTION 'place_legal_hold: a patient or user hold names the hospital whose data it protects' USING ERRCODE = '22023';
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
  INSERT INTO public.legal_holds (category, subject_type, subject_id, hospital_id, reason, placed_by)
  VALUES (p_category, p_subject_type, p_subject_id, v_hospital, btrim(p_reason), v_user)
  RETURNING id INTO v_id;
  PERFORM app_rls_private.record_privileged_operation('retention.legal_hold.place',
    jsonb_build_object('hold', v_id, 'category', p_category, 'subject_type', p_subject_type, 'placed_by', v_user));
  RETURN v_id;
END
$fn$;
REVOKE ALL ON FUNCTION public.place_legal_hold(text, text, uuid, uuid, text) FROM PUBLIC;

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
  UPDATE public.legal_holds SET released_by = v_user, released_at = CURRENT_TIMESTAMP, release_reason = btrim(p_reason)
   WHERE id = p_hold_id;
  PERFORM app_rls_private.record_privileged_operation('retention.legal_hold.release',
    jsonb_build_object('hold', p_hold_id, 'category', v_hold.category, 'released_by', v_user));
  RETURN true;
END
$fn$;
REVOKE ALL ON FUNCTION public.release_legal_hold(uuid, text) FROM PUBLIC;

-- ── 9. Audit partition drop honours legal holds on `audit_logs` ───────────
-- The drop is irreversible and ACTIVE today (audit.retention-sweep). This does
-- NOT gate it behind a retention_policies approval (that would change today's
-- behaviour and is an owner decision, ADR-058). It only refuses while a legal
-- hold exists on audit_logs: a partition cannot be dropped around held rows.
-- With no hold — the state today — behaviour is exactly what it was.
CREATE OR REPLACE FUNCTION public.audit_retention_hold_active() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.retention_policies p WHERE p.category = 'audit_logs' AND p.legal_hold)
      OR EXISTS (SELECT 1 FROM public.legal_holds h WHERE h.category = 'audit_logs' AND h.released_at IS NULL)
$fn$;
REVOKE ALL ON FUNCTION public.audit_retention_hold_active() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.drop_audit_events_partition(partition_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  rel regclass;
  upper_bound timestamptz;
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

  EXECUTE format('DROP TABLE public.%I', partition_name);
  -- D-01: a privileged, irreversible operation leaves a trail.
  PERFORM app_rls_private.record_privileged_operation(
    'audit.retention.drop_partition', jsonb_build_object('partition', partition_name, 'upper_bound', upper_bound));
END
$fn$;

-- ── 10. Grants: roles that already run the application / audit retention ──
-- Functions are never default-granted (H1). The evaluator and the guard go to
-- the roles that can evaluate Row-Level Security; hold placement goes to them
-- too (it refuses everyone but a signed system scope + platform admin). The
-- hold probe also goes to the audit maintenance role. prisma/roles/*.sql grant
-- the same on fresh provisioning.
DO $grants$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.retention_dry_run(text, text, timestamptz) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.retention_policy_state(text, integer, uuid, timestamptz, boolean) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.retention_assert_action_permitted(text, uuid, uuid, uuid) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.place_legal_hold(text, text, uuid, uuid, text) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.release_legal_hold(uuid, text) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.audit_retention_hold_active() TO %s', g.role);
  END LOOP;
  IF to_regrole('medora_audit_maintenance') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.audit_retention_hold_active() TO medora_audit_maintenance;
  END IF;
END
$grants$;

-- The new RLS tables get the signed-context policy like every other.
SELECT app_rls_private.ensure_signed_context_policies();

COMMIT;
