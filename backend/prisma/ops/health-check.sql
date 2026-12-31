-- Medora database health check (#114, #150, #118).
--
-- READ-ONLY, for a schedule (every few minutes), unlike preflight.sql, which is
-- the gate of a deployment or a restore. Run it as the schema owner, with
-- pg_monitor granted to it (otherwise other roles' sessions are hidden):
--
--   psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f backend/prisma/ops/health-check.sql
--
-- One line per check: OK, INFO, WARN or ALERT, the name, and the value.
-- Exit status: 0 = no ALERT; 3 = at least one, named in the final ERROR.
-- What each one means and what to do: docs/runbooks/ALERTS.md.
--
-- It prints counts, ages, sizes and process ids. It never prints query text,
-- parameters, addresses or row contents, so the output may go to a log.
--
-- Limits (psql -v name=value). The defaults are those of
-- docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md section 9.
--   connections_percent  80          of the connections an ordinary role may use
--   idle_seconds         60          a session idle inside a transaction
--   lock_seconds         30          a session waiting for a lock
--   xid_age              1500000000  age of the oldest unfrozen transaction id

\set QUIET 1
\pset pager off
\if :{?connections_percent} \else \set connections_percent 80 \endif
\if :{?idle_seconds} \else \set idle_seconds 60 \endif
\if :{?lock_seconds} \else \set lock_seconds 30 \endif
\if :{?xid_age} \else \set xid_age 1500000000 \endif
\unset QUIET

BEGIN TRANSACTION READ ONLY;
SELECT set_config('health.connections_percent', :'connections_percent', true),
       set_config('health.idle_seconds', :'idle_seconds', true),
       set_config('health.lock_seconds', :'lock_seconds', true),
       set_config('health.xid_age', :'xid_age', true),
       set_config('TimeZone', 'UTC', true),
       -- A check that has to wait is a finding of its own; it must not pile up.
       set_config('lock_timeout', '5s', true),
       set_config('statement_timeout', '30s', true)
\gset health_ignored_

DO $health$
DECLARE
  v_alert text[] := ARRAY[]::text[];
  v_n     bigint;
  v_max   bigint;
  v_txt   text;
  v_month date;
  v_sees  boolean := pg_catalog.pg_has_role(current_user, 'pg_read_all_stats', 'USAGE');
  r       record;
BEGIN
  -- ── connections ─────────────────────────────────────────────────────────
  SELECT count(*) INTO v_n FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend';
  v_max := current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int
           - coalesce(current_setting('reserved_connections', true)::int, 0);
  IF v_n * 100 > v_max * current_setting('health.connections_percent')::numeric THEN
    v_alert := v_alert || format('connections: %s of %s in use', v_n, v_max);
  ELSE
    RAISE NOTICE 'OK    connections: % of % in use', v_n, v_max;
  END IF;

  -- ── sessions ────────────────────────────────────────────────────────────
  IF NOT v_sees THEN
    RAISE NOTICE 'WARN  sessions: % is not a member of pg_monitor, so sessions of other roles are hidden (GRANT pg_monitor TO %)', current_user, current_user;
  END IF;
  SELECT count(*), max(extract(epoch FROM clock_timestamp() - state_change))::bigint, string_agg(pid::text, ' ' ORDER BY state_change)
    INTO v_n, v_max, v_txt
    FROM pg_catalog.pg_stat_activity
   WHERE state LIKE 'idle in transaction%'
     AND clock_timestamp() - state_change > make_interval(secs => current_setting('health.idle_seconds')::float8);
  IF v_n > 0 THEN
    v_alert := v_alert || format('idle_in_transaction: %s session(s), the longest %s s (pid %s)', v_n, v_max, v_txt);
  ELSE
    RAISE NOTICE 'OK    idle_in_transaction: none over % s', current_setting('health.idle_seconds');
  END IF;
  -- Counted from the start of the wait, as the server records it.
  SELECT count(*), max(extract(epoch FROM clock_timestamp() - l.waitstart))::bigint,
         string_agg(format('%s waits for %s', l.pid, array_to_string(pg_catalog.pg_blocking_pids(l.pid), '+')), ', ' ORDER BY l.waitstart)
    INTO v_n, v_max, v_txt
    FROM pg_catalog.pg_locks l
   WHERE NOT l.granted AND clock_timestamp() - l.waitstart > make_interval(secs => current_setting('health.lock_seconds')::float8);
  IF v_n > 0 THEN
    v_alert := v_alert || format('lock_wait: %s wait(s), the longest %s s (pid %s)', v_n, v_max, v_txt);
  ELSE
    RAISE NOTICE 'OK    lock_wait: none over % s', current_setting('health.lock_seconds');
  END IF;
  SELECT coalesce(max(extract(epoch FROM clock_timestamp() - xact_start)), 0)::bigint INTO v_n
    FROM pg_catalog.pg_stat_activity WHERE backend_type = 'client backend' AND pid <> pg_catalog.pg_backend_pid();
  RAISE NOTICE 'INFO  oldest_transaction: % s', v_n;

  -- ── transaction ids ─────────────────────────────────────────────────────
  SELECT max(age(datfrozenxid)) INTO v_n FROM pg_catalog.pg_database;
  IF v_n > current_setting('health.xid_age')::bigint THEN
    v_alert := v_alert || format('xid_age: %s (the server stops accepting writes near 2147483648)', v_n);
  ELSE
    RAISE NOTICE 'OK    xid_age: %', v_n;
  END IF;

  -- ── WAL archive and replicas ────────────────────────────────────────────
  IF current_setting('archive_mode') = 'off' THEN
    RAISE NOTICE 'INFO  wal_archive: off, so there is no point-in-time recovery from this server';
  ELSE
    SELECT archived_count, failed_count, last_archived_time, last_failed_time INTO r FROM pg_catalog.pg_stat_archiver;
    IF r.last_failed_time > coalesce(r.last_archived_time, '-infinity') THEN
      v_alert := v_alert || format('wal_archive: failing since %s, %s failure(s)', coalesce(r.last_archived_time::text, 'the start'), r.failed_count);
    ELSIF r.last_archived_time IS NULL THEN
      RAISE NOTICE 'WARN  wal_archive: on, but no file was ever archived, so point-in-time recovery is not proven (SELECT pg_switch_wal(), then look again)';
    ELSE
      RAISE NOTICE 'OK    wal_archive: last archived %', r.last_archived_time;
    END IF;
  END IF;
  FOR r IN SELECT pid, state, extract(epoch FROM replay_lag)::bigint AS lag FROM pg_catalog.pg_stat_replication LOOP
    RAISE NOTICE 'INFO  replica: pid %, %, replay lag % s', r.pid, r.state, coalesce(r.lag::text, 'unknown');
  END LOOP;

  -- ── audit partitions (#118) ─────────────────────────────────────────────
  SELECT string_agg(to_char(m, 'YYYY_MM'), ', ' ORDER BY m) INTO v_txt
    FROM (SELECT date_trunc('month', now()) + make_interval(months => k) AS m FROM generate_series(0, 1) k) months
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
                      WHERE i.inhparent = to_regclass('public.audit_events')
                        AND c.relname = 'audit_events_' || to_char(m, 'YYYY_MM'));
  IF v_txt IS NOT NULL THEN
    v_alert := v_alert || format('audit_partition: missing %s (the daily audit.retention-sweep creates them)', v_txt);
  ELSE
    RAISE NOTICE 'OK    audit_partition: this month and the next are ready';
  END IF;
  IF to_regclass('public.audit_events_default') IS NOT NULL THEN
    -- Reads one row only: the table can be large once something is wrong.
    EXECUTE 'SELECT count(*) FROM (SELECT 1 FROM public.audit_events_default LIMIT 1) t' INTO v_n;
    IF v_n > 0 THEN
      v_alert := v_alert || 'audit_default_partition: holds rows, so a month had no partition when they were written'::text;
    ELSE
      RAISE NOTICE 'OK    audit_default_partition: empty';
    END IF;
  END IF;

  -- ── migrations and indexes ──────────────────────────────────────────────
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    EXECUTE $q$SELECT string_agg(migration_name, ', ' ORDER BY migration_name) FROM public._prisma_migrations
                WHERE finished_at IS NULL AND rolled_back_at IS NULL AND started_at < now() - interval '15 minutes'$q$ INTO v_txt;
    IF v_txt IS NOT NULL THEN
      v_alert := v_alert || format('migration: started over 15 minutes ago and not finished: %s', v_txt);
    ELSE
      RAISE NOTICE 'OK    migration: none failed or left unfinished';
    END IF;
  END IF;

  -- ── size and activity, to compare over time ─────────────────────────────
  SELECT deadlocks, round(100.0 * blks_hit / nullif(blks_hit + blks_read, 0), 1) AS hit INTO r
    FROM pg_catalog.pg_stat_database WHERE datname = current_database();
  RAISE NOTICE 'INFO  size: % bytes', pg_catalog.pg_database_size(current_database());
  RAISE NOTICE 'INFO  deadlocks: % since the last statistics reset', r.deadlocks;
  RAISE NOTICE 'INFO  cache_hit: % percent', coalesce(r.hit::text, 'unknown');

  FOR v_txt IN SELECT unnest(v_alert) LOOP RAISE NOTICE 'ALERT %', v_txt; END LOOP;
  IF cardinality(v_alert) > 0 THEN
    RAISE EXCEPTION 'database health: % alert(s): %', cardinality(v_alert),
      (SELECT string_agg(split_part(a, ':', 1), ', ') FROM unnest(v_alert) a);
  END IF;
  RAISE NOTICE 'database health: no alert';
END
$health$;

ROLLBACK;
