-- Audit ledger partitions are bounded in UTC (ops/compatibility review F1).
--
-- `create_audit_events_partition(month)` built its bounds from date / timestamp
-- literals, which PostgreSQL reads in the SESSION time zone, and computed the
-- "current month" of the F-11 window the same way. A month created on a
-- non-UTC session therefore starts at local midnight, and pinning a database
-- to UTC later (as the application, the role templates and preflight now do)
-- left either a gap (east of UTC: rows fall into the DEFAULT partition) or an
-- overlap that makes the next CREATE … PARTITION OF fail (west of UTC).
--
-- Now: a new month is bounded at 00:00 UTC — except that an edge touching an
-- EXISTING neighbouring month reuses that neighbour's own bound, so the ledger
-- stays contiguous (no gap, no overlap) whatever zone the older partitions
-- were cut in, and converges to UTC as months are added. Existing partitions
-- are not moved (that is an operator re-alignment; see BACKUP_RESTORE_RUNBOOK).
-- The F-11 window, its error codes and the securing call are unchanged.
BEGIN;

CREATE OR REPLACE FUNCTION public.create_audit_events_partition(month_start date)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  partition_name text;
  current_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  lower_bound timestamptz := (month_start::timestamp AT TIME ZONE 'UTC');
  upper_bound timestamptz := ((month_start + interval '1 month')::timestamp AT TIME ZONE 'UTC');
  neighbour_bound text;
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
    -- Snap to the previous month's upper bound and the next month's lower
    -- bound when those partitions exist (they may have been cut in another
    -- time zone), so months always abut exactly.
    SELECT substring(pg_get_expr(c.relpartbound, c.oid) FROM 'TO \(''([^'']+)''\)')
      INTO neighbour_bound
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'public.audit_events'::regclass
       AND c.relname = 'audit_events_' || to_char(month_start - interval '1 month', 'YYYY_MM');
    IF neighbour_bound IS NOT NULL THEN lower_bound := neighbour_bound::timestamptz; END IF;
    neighbour_bound := NULL;
    SELECT substring(pg_get_expr(c.relpartbound, c.oid) FROM 'FROM \(''([^'']+)''\)')
      INTO neighbour_bound
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'public.audit_events'::regclass
       AND c.relname = 'audit_events_' || to_char(month_start + interval '1 month', 'YYYY_MM');
    IF neighbour_bound IS NOT NULL THEN upper_bound := neighbour_bound::timestamptz; END IF;

    -- Bounds rendered with an explicit UTC offset: independent of the session.
    EXECUTE format(
      'CREATE TABLE public.%I PARTITION OF public.audit_events FOR VALUES FROM (%L) TO (%L)',
      partition_name,
      to_char(lower_bound AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00',
      to_char(upper_bound AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'
    );
  END IF;

  -- Secured whether it was just created or already existed: a partition made
  -- by hand, or before this migration, is brought into line on the next call.
  PERFORM public.audit_events_secure_partition(format('public.%I', partition_name)::regclass);
END
$function$;

COMMIT;
