-- Privileged operations: a private schema, an append-only trail, and the
-- runtime role's remaining privilege surface (D-01 item 3; database security
-- audit 2026-11-28, F-11).
--
-- 1. `app_rls_private`: an owner-only schema. Nothing in it is reachable by
--    the runtime role (no USAGE), so it holds what the runtime role must not
--    read or call: the tenant-context signing key (migration 20261205190000)
--    and the trail below.
-- 2. `app_rls_private.privileged_operations`: an append-only record of every
--    privileged operation — context key install / retire, role provisioning
--    (prisma/roles/*.sql), audit retention drops, signed-context policy
--    installs. A dedicated table rather than audit_events: audit_events is
--    the application's ledger (its triggers and attribution rules belong to
--    the audit workstream), and these rows are written by operators and
--    owner-run functions, never by the application.
-- 3. F-11: `create_audit_events_partition` — the one maintenance function the
--    runtime role may execute — is bounded to the months the application
--    actually prepares (last month … 24 months ahead); outside the window only
--    the ledger owner or the audit maintenance role may create a month. The
--    runtime role could otherwise create thousands of empty partitions and
--    slow every audit_events plan.
-- 4. F-11: CREATE on schema public is revoked from PUBLIC. PostgreSQL 15+
--    already starts that way; a database upgraded from 14 or earlier (or a
--    restored dump) keeps PUBLIC=UC. Idempotent.
-- 5. `drop_audit_events_partition` records what it dropped and who did it.
--    Its checks are unchanged.
--
-- Superuser-only hardening (large-object functions, TEMP on the database) is
-- not a migration step: prisma/roles/harden-database.sql (operator runbook,
-- docs/multi-hospital/DATABASE_ROLES.md §7).

BEGIN;

-- ── 1. Private schema ─────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS app_rls_private;
REVOKE ALL ON SCHEMA app_rls_private FROM PUBLIC;
COMMENT ON SCHEMA app_rls_private IS
  'Owner-only (D-01): signing key and privileged-operation trail. Never granted to the runtime role.';

-- ── 2. Append-only privileged-operation trail ────────────────────────────
CREATE TABLE IF NOT EXISTS app_rls_private.privileged_operations (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  operation    text NOT NULL CHECK (operation ~ '^[a-z][a-z0-9_.-]{2,63}$'),
  detail       jsonb NOT NULL DEFAULT '{}'::jsonb,
  session_role text NOT NULL DEFAULT session_user,
  current_role_name text NOT NULL DEFAULT current_user,
  client_addr  inet DEFAULT inet_client_addr()
);
REVOKE ALL ON app_rls_private.privileged_operations FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_rls_private.privileged_operations_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  RAISE EXCEPTION 'app_rls_private.privileged_operations is append-only (% refused)', TG_OP
    USING ERRCODE = '42501';
END
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.privileged_operations_append_only() FROM PUBLIC;

DROP TRIGGER IF EXISTS privileged_operations_no_update ON app_rls_private.privileged_operations;
CREATE TRIGGER privileged_operations_no_update
  BEFORE UPDATE OR DELETE ON app_rls_private.privileged_operations
  FOR EACH ROW EXECUTE FUNCTION app_rls_private.privileged_operations_append_only();
DROP TRIGGER IF EXISTS privileged_operations_no_truncate ON app_rls_private.privileged_operations;
CREATE TRIGGER privileged_operations_no_truncate
  BEFORE TRUNCATE ON app_rls_private.privileged_operations
  FOR EACH STATEMENT EXECUTE FUNCTION app_rls_private.privileged_operations_append_only();

-- Owner-run code and the provisioning templates record through this.
CREATE OR REPLACE FUNCTION app_rls_private.record_privileged_operation(p_operation text, p_detail jsonb DEFAULT '{}'::jsonb)
RETURNS void
LANGUAGE sql SET search_path = pg_catalog, pg_temp AS $fn$
  INSERT INTO app_rls_private.privileged_operations (operation, detail)
  VALUES (p_operation, COALESCE(p_detail, '{}'::jsonb));
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.record_privileged_operation(text, jsonb) FROM PUBLIC;

-- ── 3. Bounded partition creation (F-11) ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.create_audit_events_partition(month_start date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  partition_name text;
  current_month date := date_trunc('month', now())::date;
BEGIN
  IF month_start IS NULL OR month_start <> date_trunc('month', month_start)::date THEN
    RAISE EXCEPTION 'create_audit_events_partition: % is not the first day of a month', month_start
      USING ERRCODE = '22023';
  END IF;

  -- F-11: the application keeps last month … 24 months ahead ready
  -- (AuditRetentionService.MONTHS_AHEAD = 12). Any other month is a
  -- maintenance decision: the ledger owner or the audit maintenance role.
  IF (month_start < (current_month - interval '1 month')::date
      OR month_start > (current_month + interval '24 months')::date)
     AND NOT public.audit_retention_entitled() THEN
    RAISE EXCEPTION 'create_audit_events_partition: % is outside the window % may prepare (last month to 24 months ahead)',
      month_start, session_user
      USING ERRCODE = '22023';
  END IF;

  partition_name := 'audit_events_' || to_char(month_start, 'YYYY_MM');
  IF to_regclass(format('public.%I', partition_name)) IS NULL THEN
    EXECUTE format(
      'CREATE TABLE public.%I PARTITION OF public.audit_events FOR VALUES FROM (%L) TO (%L)',
      partition_name,
      month_start,
      month_start + interval '1 month'
    );
  END IF;

  -- Secured whether it was just created or already existed: a partition made
  -- by hand, or before this migration, is brought into line on the next call.
  PERFORM public.audit_events_secure_partition(format('public.%I', partition_name)::regclass);
END
$function$;

-- ── 4. No CREATE on public for PUBLIC (F-11) ──────────────────────────────
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- ── 5. Audit retention leaves a trail ─────────────────────────────────────
CREATE OR REPLACE FUNCTION public.drop_audit_events_partition(partition_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
$function$;

COMMIT;
