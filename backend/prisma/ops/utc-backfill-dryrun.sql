-- UTC backfill / audit-partition-alignment DRY RUN (ADR-056, owner decision 10).
--
-- READ-ONLY. It changes nothing: the whole script runs in a READ ONLY
-- transaction that is rolled back, and the only setting it touches is the
-- transaction-local TimeZone. It does not perform, and must not be edited to
-- perform, any backfill or partition change — those are the operator's,
-- planned in docs/multi-hospital/UTC_MIGRATION_PLAN.md.
--
-- Run as the owner (or any role that can read the catalogs and the tables;
-- Row-Level Security applies to a restricted role and would hide rows):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f prisma/ops/utc-backfill-dryrun.sql
--
-- Every section prints a header, then rows only for what needs attention
-- (an empty result under a header is the passing state), except sections
-- marked INFO.
\set ON_ERROR_STOP on
\pset pager off
\pset null '(null)'

BEGIN READ ONLY;
SET LOCAL TimeZone = 'UTC';

\echo
\echo '== 1. INFO  server and session settings'
SELECT name, setting FROM pg_settings
 WHERE name IN ('TimeZone', 'log_timezone', 'server_version') ORDER BY name;

\echo
\echo '== 2. Role / database overrides of TimeZone (a pinned-UTC application session is overridden by none of these)'
SELECT coalesce(d.datname, '(all databases)') AS database,
       coalesce(r.rolname, '(all roles)')     AS role,
       s AS setting
  FROM pg_db_role_setting rs
  LEFT JOIN pg_database d ON d.oid = rs.setdatabase AND rs.setdatabase <> 0
  LEFT JOIN pg_roles r    ON r.oid = rs.setrole     AND rs.setrole <> 0
 CROSS JOIN LATERAL unnest(rs.setconfig) AS s
 WHERE s ILIKE 'TimeZone=%' OR s ILIKE 'timezone=%'
 ORDER BY 1, 2;

\echo
\echo '== 3. timestamp WITHOUT time zone columns (expected: none)'
SELECT table_schema, table_name, column_name
  FROM information_schema.columns
 WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
   AND data_type = 'timestamp without time zone'
 ORDER BY 1, 2, 3;

\echo
\echo '== 4. INFO  date columns (calendar dates; review that none holds an instant)'
SELECT table_name, column_name
  FROM information_schema.columns
 WHERE table_schema = 'public' AND data_type = 'date'
 ORDER BY 1, 2;

\echo
\echo '== 5. Audit partitions: bounds that are not 00:00 UTC on the 1st of a month (expected: none)'
WITH parts AS (
  SELECT c.relname,
         substring(pg_get_expr(c.relpartbound, c.oid) FROM 'FROM \(''([^'']+)''\)')::timestamptz AS lower_b,
         substring(pg_get_expr(c.relpartbound, c.oid) FROM 'TO \(''([^'']+)''\)')::timestamptz   AS upper_b
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
   WHERE i.inhparent = 'public.audit_events'::regclass
     AND pg_get_expr(c.relpartbound, c.oid) LIKE 'FOR VALUES FROM%'
)
SELECT relname, lower_b AS lower_utc, upper_b AS upper_utc,
       (lower_b - date_trunc('month', lower_b)) AS lower_offset_from_month_start,
       (upper_b - date_trunc('month', upper_b)) AS upper_offset_from_month_start
  FROM parts
 WHERE lower_b <> date_trunc('month', lower_b) OR upper_b <> date_trunc('month', upper_b)
 ORDER BY lower_b;

\echo
\echo '== 6. Audit partitions: gaps and overlaps between consecutive partitions (expected: none)'
WITH parts AS (
  SELECT c.relname,
         substring(pg_get_expr(c.relpartbound, c.oid) FROM 'FROM \(''([^'']+)''\)')::timestamptz AS lower_b,
         substring(pg_get_expr(c.relpartbound, c.oid) FROM 'TO \(''([^'']+)''\)')::timestamptz   AS upper_b
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
   WHERE i.inhparent = 'public.audit_events'::regclass
     AND pg_get_expr(c.relpartbound, c.oid) LIKE 'FOR VALUES FROM%'
), ordered AS (
  SELECT relname, lower_b, upper_b,
         lag(relname) OVER w AS prev_name, lag(upper_b) OVER w AS prev_upper
    FROM parts WINDOW w AS (ORDER BY lower_b)
)
SELECT prev_name, relname, prev_upper AS previous_upper_utc, lower_b AS lower_utc,
       CASE WHEN lower_b > prev_upper THEN 'GAP' ELSE 'OVERLAP' END AS problem
  FROM ordered WHERE prev_upper IS NOT NULL AND lower_b <> prev_upper;

\echo
\echo '== 7. Audit rows in the DEFAULT partition (rows no month partition covers; expected: 0)'
SELECT count(*) AS default_partition_rows FROM ONLY public.audit_events_default;

\echo
\echo '== 8. Audit rows whose UTC month differs from their partition name month (rows near a misaligned boundary)'
SELECT tableoid::regclass AS partition,
       count(*) AS rows_in_other_utc_month,
       min(occurred_at) AS earliest_utc, max(occurred_at) AS latest_utc
  FROM public.audit_events
 WHERE tableoid::regclass::text ~ '^audit_events_[0-9]{4}_[0-9]{2}$'
   AND to_char(occurred_at, '"audit_events_"YYYY_MM') <> tableoid::regclass::text
 GROUP BY 1 ORDER BY 1;

\echo
\echo '== 9. Rows dated in the future (instants shifted forward by a session WEST of UTC; expected: none)'
-- created_at / updated_at columns only: those are never legitimately future.
SELECT * FROM (
  SELECT table_name, column_name,
         (xpath('/row/c/text()', query_to_xml(
            format('SELECT count(*) AS c FROM public.%I WHERE %I > now() + interval ''5 minutes''',
                   table_name, column_name), false, true, '')))[1]::text::bigint AS future_rows
    FROM information_schema.columns
   WHERE table_schema = 'public' AND data_type = 'timestamp with time zone'
     AND column_name IN ('created_at', 'updated_at')
     AND table_name IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public')
) t
 WHERE future_rows > 0
 ORDER BY 1, 2;

\echo
\echo '== 10. Registration pairs: app-supplied consent time vs DB-default created_at, offset histogram'
-- users.created_at is the database default (statement time, always correct).
-- users.terms_accepted_at is set by the application at the same request. Before
-- the UTC pin, an app-supplied instant written on a non-UTC session was
-- shifted by that session's offset (a multiple of 15 minutes). A cluster of
-- differences near +/-1h, +/-2h ... marks rows written on such a session.
-- INFO: a healthy table shows everything in the 0 bucket.
SELECT round(extract(epoch FROM (terms_accepted_at - created_at)) / 900) * 15 AS minutes_offset,
       count(*) AS users
  FROM public.users
 GROUP BY 1 ORDER BY 1;

\echo
\echo '== 11. Constraints, defaults and indexes whose text depends on the session TimeZone (review each)'
SELECT 'constraint' AS kind, conrelid::regclass::text AS object, conname AS name, pg_get_constraintdef(oid) AS definition
  FROM pg_constraint
 WHERE connamespace = 'public'::regnamespace
   AND pg_get_constraintdef(oid) ~* '(::date|current_date|date_trunc|::timestamp\M(?! with time zone)|now\(\)\s*\)?::date)'
UNION ALL
SELECT 'default', adrelid::regclass::text, a.attname, pg_get_expr(d.adbin, d.adrelid)
  FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
 WHERE d.adrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)
   AND pg_get_expr(d.adbin, d.adrelid) ~* '(::date|current_date|date_trunc|::timestamp\M(?! with time zone))'
UNION ALL
SELECT 'index', indrelid::regclass::text, indexrelid::regclass::text, pg_get_indexdef(indexrelid)
  FROM pg_index
 WHERE indrelid IN (SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace)
   AND pg_get_indexdef(indexrelid) ~* '(::date|current_date|date_trunc)'
 ORDER BY 1, 2, 3;

\echo
\echo '== 12. Functions in public whose body uses a bare ::date / current_date / date_trunc without AT TIME ZONE (review each)'
SELECT p.oid::regprocedure::text AS function
  FROM pg_proc p
 WHERE p.pronamespace = 'public'::regnamespace
   AND p.prosrc ~* '(::date|current_date|date_trunc)'
   AND p.prosrc !~* 'at time zone'
 ORDER BY 1;

ROLLBACK;
