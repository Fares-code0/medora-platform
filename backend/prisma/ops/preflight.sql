-- Medora database preflight (WS-F, operational readiness).
--
-- READ-ONLY. Run as the schema owner (or a superuser) against any environment
-- before the application is (re)started, after every `prisma migrate deploy`
-- and after every restore:
--
--   psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
--        -v runtime_role=medora_app \
--        [-v expected_latest=<newest migration dir name>] \
--        [-v target_major=16] [-v allow_no_statement_timeout=1] \
--        -f backend/prisma/ops/preflight.sql
--
-- Exit status: 0 = every check passed (WARN lines may be printed);
-- 3 (psql ON_ERROR_STOP) = at least one FAIL — the final ERROR lists them.
--
-- Nothing is written: the checks run in a READ ONLY transaction that is
-- rolled back. The psql variables are handed to the DO block through
-- transaction-local settings (`preflight.*`), which vanish with the rollback.
--
-- Variables
--   runtime_role                (required) the role the application logs in as.
--   expected_latest             (optional) newest migration directory name in the
--                               release being deployed; FAIL unless it is applied.
--                               e.g. -v expected_latest="$(ls backend/prisma/migrations | grep -E '^[0-9]{14}_' | sort | tail -1)"
--   expected_count              (optional) number of migration directories in the release.
--   target_major                (optional, default 16) minimum PostgreSQL major version.
--   allow_no_statement_timeout  (optional, default 0) 1 downgrades "no role-level
--                               statement_timeout on the runtime role" from FAIL to WARN
--                               (see backend/docs/DATABASE_ARCHITECTURE.md, shadow query
--                               resource safety — an owner decision).
--
-- Every check is tolerant of objects that later migrations introduce
-- (signed tenant context key table): absent → NOTICE "SKIP", never an error.

\set QUIET 1
\pset pager off
\if :{?runtime_role}
\else
  \echo 'preflight: -v runtime_role=<application login role> is required'
  SELECT 1/0 AS "preflight: runtime_role not given";
\endif
\if :{?expected_latest}
\else
  \set expected_latest ''
\endif
\if :{?expected_count}
\else
  \set expected_count ''
\endif
\if :{?target_major}
\else
  \set target_major 16
\endif
\if :{?allow_no_statement_timeout}
\else
  \set allow_no_statement_timeout 0
\endif
\unset QUIET

BEGIN TRANSACTION READ ONLY;
SELECT set_config('preflight.runtime_role', :'runtime_role', true),
       set_config('preflight.expected_latest', :'expected_latest', true),
       set_config('preflight.expected_count', :'expected_count', true),
       set_config('preflight.target_major', :'target_major', true),
       set_config('preflight.allow_no_statement_timeout', :'allow_no_statement_timeout', true)
\gset pf_ignored_

DO $preflight$
DECLARE
  v_rt        text := current_setting('preflight.runtime_role');
  v_latest    text := current_setting('preflight.expected_latest');
  v_count_txt text := current_setting('preflight.expected_count');
  v_target    int  := current_setting('preflight.target_major')::int;
  v_allow_nst boolean := current_setting('preflight.allow_no_statement_timeout') IN ('1', 'true', 'on', 'yes');
  v_rt_oid    oid;
  v_fail      text[] := ARRAY[]::text[];
  v_warn      text[] := ARRAY[]::text[];
  v_list      text;
  v_one_side  text;
  v_n         bigint;
  v_txt       text;
  v_src       text;
  v_ok        boolean;
  v_month     date;
  r           record;
BEGIN
  -- ── 1. PostgreSQL version ───────────────────────────────────────────────
  v_n := current_setting('server_version_num')::int / 10000;
  IF v_n < v_target THEN
    v_fail := v_fail || format('server major version %s < agreed target %s (%s)', v_n, v_target, version());
  ELSE
    RAISE NOTICE 'OK   server version % (target >= %)', current_setting('server_version'), v_target;
  END IF;
  -- Durability: with fsync/full_page_writes off a crash is unrecoverable (a disposable
  -- cluster was lost this way on 2026-11-28).
  IF current_setting('fsync') <> 'on' OR current_setting('full_page_writes') <> 'on' THEN
    v_fail := v_fail || format('durability disabled: fsync=%s full_page_writes=%s', current_setting('fsync'), current_setting('full_page_writes'));
  END IF;

  -- ── 2. Migrations ───────────────────────────────────────────────────────
  IF to_regclass('public._prisma_migrations') IS NULL THEN
    v_fail := v_fail || 'public._prisma_migrations does not exist (database never migrated with prisma migrate deploy)'::text;
  ELSE
    -- Started but not finished and not rolled back = failed or still running (P3009 state).
    SELECT string_agg(migration_name, ', ' ORDER BY migration_name) INTO v_list
      FROM public._prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;
    IF v_list IS NOT NULL THEN
      v_fail := v_fail || ('failed or unfinished migration(s): ' || v_list
                           || ' — see docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md §7 (prisma migrate resolve)');
    END IF;
    -- Rolled back and never re-applied.
    SELECT string_agg(DISTINCT m.migration_name, ', ') INTO v_list
      FROM public._prisma_migrations m
     WHERE m.rolled_back_at IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public._prisma_migrations o
                        WHERE o.migration_name = m.migration_name AND o.finished_at IS NOT NULL
                          AND o.rolled_back_at IS NULL);
    IF v_list IS NOT NULL THEN
      v_fail := v_fail || ('rolled-back migration(s) not re-applied: ' || v_list);
    END IF;
    SELECT count(DISTINCT migration_name) INTO v_n FROM public._prisma_migrations
     WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
    IF v_latest <> '' AND NOT EXISTS (SELECT 1 FROM public._prisma_migrations
                                       WHERE migration_name = v_latest AND finished_at IS NOT NULL
                                         AND rolled_back_at IS NULL) THEN
      v_fail := v_fail || format('pending migrations: %s is not applied (newest applied: %s)', v_latest,
                  (SELECT max(migration_name) FROM public._prisma_migrations WHERE finished_at IS NOT NULL));
    END IF;
    IF v_count_txt <> '' AND v_n <> v_count_txt::bigint THEN
      v_fail := v_fail || format('applied migration count %s <> expected %s', v_n, v_count_txt);
    END IF;
    IF v_latest = '' AND v_count_txt = '' THEN
      v_warn := v_warn || 'pending-migration check limited to failed/rolled-back rows: pass -v expected_latest=<dir>'::text;
    END IF;
    RAISE NOTICE 'INFO % applied migration(s), newest %', v_n,
      (SELECT max(migration_name) FROM public._prisma_migrations WHERE finished_at IS NOT NULL);
  END IF;

  -- ── 3. Extensions ───────────────────────────────────────────────────────
  SELECT string_agg(e, ', ') INTO v_list
    FROM unnest(ARRAY['pgcrypto', 'citext', 'pg_trgm', 'btree_gist']) e
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension x WHERE x.extname = e);
  IF v_list IS NOT NULL THEN
    v_fail := v_fail || ('missing extension(s): ' || v_list);
  END IF;
  -- pg_stat_statements is a monitoring prerequisite, not a schema one.
  IF position('pg_stat_statements' IN current_setting('shared_preload_libraries')) = 0 THEN
    v_warn := v_warn || 'pg_stat_statements is not in shared_preload_libraries (query monitoring unavailable)'::text;
  ELSIF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_stat_statements') THEN
    v_warn := v_warn || 'pg_stat_statements preloaded but CREATE EXTENSION pg_stat_statements not run in this database'::text;
  END IF;

  -- ── 4. Time zone ────────────────────────────────────────────────────────
  -- Why it is a hard gate: (a) WS4-H1, CHECKs using timestamptz::date evaluated in
  -- the session zone made a restore drop a whole table; (b) WS-G, @prisma/adapter-pg
  -- sends offset-less timestamp literals, so on a non-UTC session every timestamptz
  -- the application writes is stored shifted by the offset and in-database `now()`
  -- comparisons (RLS expiry checks) are wrong; (c) WS-F F1, audit partition bounds
  -- are computed in the session zone. The application and seeds now pin
  -- `-c TimeZone=UTC` on their connections; the database must too, so psql, cron
  -- jobs, BI tools and anything else that connects agree.
  IF upper(current_setting('TimeZone')) NOT IN ('UTC', 'ETC/UTC') THEN
    v_warn := v_warn || format('this preflight session runs in TimeZone %s (source %s): a client that does not pin UTC writes shifted timestamps',
                               current_setting('TimeZone'), (SELECT source FROM pg_catalog.pg_settings WHERE name = 'TimeZone'));
  END IF;
  SELECT string_agg(c, ',') INTO v_txt
    FROM pg_catalog.pg_db_role_setting s, unnest(s.setconfig) c
   WHERE s.setdatabase = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
     AND s.setrole = 0 AND lower(c) LIKE 'timezone=%';
  SELECT source INTO v_src FROM pg_catalog.pg_settings WHERE name = 'TimeZone';
  IF v_txt IS NOT NULL AND lower(v_txt) IN ('timezone=utc', 'timezone=etc/utc') THEN
    RAISE NOTICE 'OK   database-level %', v_txt;
  ELSIF v_txt IS NOT NULL THEN
    v_fail := v_fail || format('database-level time zone is %s, must be UTC (ALTER DATABASE %I SET timezone = ''UTC'')', v_txt, current_database());
  ELSE
    -- No database setting: the server default applies unless a client overrides it.
    BEGIN
      SELECT setting INTO v_txt FROM pg_catalog.pg_file_settings
       WHERE lower(name) = 'timezone' AND applied ORDER BY seqno DESC LIMIT 1;
    EXCEPTION WHEN insufficient_privilege THEN v_txt := NULL;
    END;
    IF v_txt IS NULL AND v_src IN ('default', 'configuration file') THEN
      v_txt := current_setting('TimeZone');
    END IF;
    IF v_txt IS NOT NULL AND upper(v_txt) IN ('UTC', 'ETC/UTC') THEN
      v_warn := v_warn || format('server TimeZone is %s but not pinned on the database: ALTER DATABASE %I SET timezone = ''UTC''', v_txt, current_database());
    ELSE
      v_fail := v_fail || format('time zone not UTC: server default %s, session %s (source %s); run ALTER DATABASE %I SET timezone = ''UTC''',
                  coalesce(v_txt, 'unknown'), current_setting('TimeZone'), v_src, current_database());
    END IF;
  END IF;
  -- A role-level override would defeat the database setting.
  SELECT string_agg(r2.rolname || ':' || c, ', ') INTO v_list
    FROM pg_catalog.pg_db_role_setting s JOIN pg_catalog.pg_roles r2 ON r2.oid = s.setrole, unnest(s.setconfig) c
   WHERE s.setdatabase IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()))
     AND lower(c) LIKE 'timezone=%' AND lower(c) NOT IN ('timezone=utc', 'timezone=etc/utc');
  IF v_list IS NOT NULL THEN
    v_fail := v_fail || ('role-level non-UTC time zone: ' || v_list);
  END IF;

  -- ── 5. Runtime role ─────────────────────────────────────────────────────
  SELECT oid INTO v_rt_oid FROM pg_catalog.pg_roles WHERE rolname = v_rt;
  IF v_rt_oid IS NULL THEN
    v_fail := v_fail || format('runtime role %s does not exist', v_rt);
  ELSE
    SELECT * INTO r FROM pg_catalog.pg_roles WHERE oid = v_rt_oid;
    IF r.rolsuper THEN v_fail := v_fail || format('runtime role %s is SUPERUSER', v_rt); END IF;
    IF r.rolbypassrls THEN v_fail := v_fail || format('runtime role %s has BYPASSRLS', v_rt); END IF;
    IF r.rolcreaterole OR r.rolcreatedb OR r.rolreplication THEN
      v_fail := v_fail || format('runtime role %s has CREATEROLE/CREATEDB/REPLICATION', v_rt);
    END IF;
    IF NOT r.rolcanlogin THEN v_warn := v_warn || format('runtime role %s is NOLOGIN', v_rt); END IF;
    IF v_rt_oid = (SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'public')
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c WHERE c.relnamespace IN ('public'::regnamespace)
                     AND c.relkind IN ('r', 'p') AND c.relowner = v_rt_oid) THEN
      v_fail := v_fail || format('runtime role %s owns the public schema or tables in it', v_rt);
    END IF;
    -- Membership (direct or transitive; MEMBER covers SET ROLE even under NOINHERIT)
    -- in any role that owns tables, is superuser, or bypasses RLS.
    SELECT string_agg(DISTINCT m.rolname, ', ') INTO v_list
      FROM pg_catalog.pg_roles m
     WHERE m.oid <> v_rt_oid
       AND pg_catalog.pg_has_role(v_rt_oid, m.oid, 'MEMBER')
       AND (m.rolsuper OR m.rolbypassrls
            OR EXISTS (SELECT 1 FROM pg_catalog.pg_class c
                        WHERE c.relowner = m.oid AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)));
    IF v_list IS NOT NULL THEN
      v_fail := v_fail || format('runtime role %s is a member of owner/bypassing role(s): %s', v_rt, v_list);
    END IF;
    -- Timeouts on the runtime role (role-wide or for this database).
    SELECT string_agg(c, ',') INTO v_txt
      FROM pg_catalog.pg_db_role_setting s, unnest(s.setconfig) c
     WHERE s.setrole = v_rt_oid
       AND s.setdatabase IN (0, (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()));
    v_txt := coalesce(v_txt, '');
    IF v_txt !~* '(^|,)idle_in_transaction_session_timeout=([1-9]|[0-9]*[1-9])' THEN
      v_fail := v_fail || format('runtime role %s has no idle_in_transaction_session_timeout (ALTER ROLE %I SET idle_in_transaction_session_timeout = ''60s'')', v_rt, v_rt);
    END IF;
    IF v_txt !~* '(^|,)statement_timeout=([1-9]|[0-9]*[1-9])' THEN
      IF v_allow_nst THEN
        v_warn := v_warn || format('runtime role %s has no role-level statement_timeout (allowed by -v allow_no_statement_timeout)', v_rt);
      ELSE
        v_fail := v_fail || format('runtime role %s has no role-level statement_timeout (ALTER ROLE %I SET statement_timeout = ''30s'', or -v allow_no_statement_timeout=1 by owner decision)', v_rt, v_rt);
      END IF;
    END IF;
    IF v_txt !~* '(^|,)lock_timeout=' THEN
      RAISE NOTICE 'INFO runtime role % has no role-level lock_timeout (the application sets it per transaction)', v_rt;
    END IF;
    -- Connection limit (#57). No number is judged here: the budget is ADR-057's formula.
    SELECT rolconnlimit INTO v_n FROM pg_catalog.pg_roles WHERE oid = v_rt_oid;
    RAISE NOTICE 'INFO runtime role % CONNECTION LIMIT %; max_connections %, of which reserved %', v_rt, v_n,
      current_setting('max_connections'),
      current_setting('superuser_reserved_connections')::int + coalesce(current_setting('reserved_connections', true)::int, 0);
    IF v_n < 0 THEN
      v_warn := v_warn || format('runtime role %s has no CONNECTION LIMIT: the application can use every connection that is not reserved (ADR-057 budget, #57)', v_rt);
    END IF;
    IF pg_catalog.has_schema_privilege(v_rt_oid, 'public', 'CREATE') THEN
      v_fail := v_fail || format('runtime role %s may CREATE in schema public', v_rt);
    END IF;
    RAISE NOTICE 'INFO runtime role % settings: %', v_rt, nullif(v_txt, '');
  END IF;
  IF (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = current_user) THEN
    v_warn := v_warn || format('connected as superuser %s: production schema owner should not be SUPERUSER', current_user);
  END IF;

  -- ── 6. PUBLIC CREATE on schema public ───────────────────────────────────
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
              WHERE n.nspname = 'public' AND a.grantee = 0 AND a.privilege_type = 'CREATE') THEN
    v_fail := v_fail || 'PUBLIC holds CREATE on schema public (REVOKE CREATE ON SCHEMA public FROM PUBLIC)'::text;
  END IF;
  -- prisma/roles/harden-database.sql. Database-level ACLs are not carried by
  -- `pg_dump -Fc` without --create, so a restore silently loses this one. The dump
  -- does carry the large-object REVOKEs, but a restore run by a role that is not a
  -- superuser cannot apply them and does not fail (#488).
  IF pg_catalog.has_database_privilege('public', current_database(), 'TEMPORARY') THEN
    v_warn := v_warn || format('PUBLIC may create TEMP tables in %s (run prisma/roles/harden-database.sql as the database owner or a superuser)', current_database());
  END IF;
  SELECT string_agg(fn, ', ') INTO v_list
    FROM unnest(ARRAY['pg_catalog.lo_create(oid)', 'pg_catalog.lo_creat(integer)', 'pg_catalog.lo_from_bytea(oid, bytea)',
                      'pg_catalog.lo_put(oid, bigint, bytea)', 'pg_catalog.lo_open(oid, integer)',
                      'pg_catalog.lo_import(text)', 'pg_catalog.lo_import(text, oid)']) fn
   WHERE pg_catalog.has_function_privilege('public', fn, 'EXECUTE');
  IF v_list IS NOT NULL THEN
    v_warn := v_warn || format('PUBLIC may use large objects (outside RLS; run prisma/roles/harden-database.sql as a superuser): %s', v_list);
  END IF;

  -- ── 7. RLS enabled on every table that has policies ─────────────────────
  SELECT string_agg(DISTINCT c.oid::regclass::text, ', ') INTO v_list
    FROM pg_catalog.pg_policy p JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
   WHERE NOT c.relrowsecurity;
  IF v_list IS NOT NULL THEN
    v_fail := v_fail || ('policies exist but RLS is disabled on: ' || v_list);
  END IF;
  SELECT count(*) INTO v_n FROM pg_catalog.pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity;
  RAISE NOTICE 'INFO RLS enabled on % public table(s)', v_n;
  -- Heuristic: tenant-keyed tables without RLS (review, not a failure: some are owner-only by design).
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO v_list
    FROM pg_catalog.pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
     AND NOT c.relispartition
     AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND NOT a.attisdropped
                    AND a.attname IN ('hospital_id', 'patient_id'))
     AND pg_catalog.has_table_privilege(coalesce(v_rt_oid, 0::oid), c.oid, 'SELECT');
  IF v_list IS NOT NULL THEN
    v_warn := v_warn || ('runtime-readable tenant-keyed tables without RLS (review): ' || v_list);
  END IF;

  -- ── 8. Unvalidated constraints ──────────────────────────────────────────
  SELECT string_agg(conrelid::regclass::text || '.' || conname, ', ' ORDER BY conrelid::regclass::text, conname) INTO v_list
    FROM pg_catalog.pg_constraint
   WHERE connamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname IN ('public', 'app_rls', 'app_rls_private'))
     AND NOT convalidated;
  IF v_list IS NOT NULL THEN
    v_fail := v_fail || ('NOT VALID constraint(s) never validated: ' || v_list);
  END IF;

  -- ── 8b. Invalid indexes ─────────────────────────────────────────────────
  -- A CREATE INDEX CONCURRENTLY that failed leaves an INVALID index behind,
  -- and a retried `… IF NOT EXISTS` migration then skips it silently
  -- (e.g. 20261205160000). Drop and re-create it (CONCURRENTLY) by hand.
  SELECT string_agg(i.indexrelid::regclass::text, ', ' ORDER BY i.indexrelid::regclass::text) INTO v_list
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
   WHERE c.relnamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname IN ('public', 'app_rls', 'app_rls_private'))
     AND NOT i.indisvalid;
  IF v_list IS NOT NULL THEN
    v_fail := v_fail || ('INVALID index(es) (failed concurrent build): ' || v_list);
  END IF;

  -- ── 8c. Collation version ───────────────────────────────────────────────
  -- Text indexes sorted by another version of the C library or ICU miss rows and
  -- accept duplicates (runbook §11.1). Both versions are NULL where the library
  -- reports none (musl), and this check then says nothing. When only one side has
  -- a version, PostgreSQL refuses to record the one in use ("invalid collation
  -- version change"), so only a restore into a new cluster clears it.
  SELECT string_agg(line, '; ' ORDER BY line) FILTER (WHERE recorded IS NOT NULL AND actual IS NOT NULL),
         string_agg(line, '; ' ORDER BY line) FILTER (WHERE recorded IS NULL OR actual IS NULL)
    INTO v_list, v_one_side
    FROM (SELECT 'database ' || datname AS what, datcollversion AS recorded,
                 pg_catalog.pg_database_collation_actual_version(oid) AS actual
            FROM pg_catalog.pg_database WHERE datname = current_database()
          UNION ALL
          SELECT DISTINCT 'collation ' || c.oid::regcollation::text, c.collversion, pg_catalog.pg_collation_actual_version(c.oid)
            FROM pg_catalog.pg_collation c JOIN pg_catalog.pg_attribute a ON a.attcollation = c.oid
            JOIN pg_catalog.pg_class t ON t.oid = a.attrelid
           WHERE t.relnamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname IN ('public', 'app_rls', 'app_rls_private'))
             -- `default` is the database's own collation, checked above.
             AND c.collprovider <> 'd') v
   CROSS JOIN LATERAL format('%s recorded %s, in use %s', what, coalesce(recorded, 'none'), coalesce(actual, 'none')) AS line
   WHERE recorded IS DISTINCT FROM actual;
  IF v_list IS NOT NULL THEN
    v_fail := v_fail || ('collation version changed: text indexes may be wrong, REINDEX first, then REFRESH the version (docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md §11.1): ' || v_list);
  END IF;
  IF v_one_side IS NOT NULL THEN
    v_fail := v_fail || ('collation version missing on one side: text indexes may be wrong, and PostgreSQL refuses REFRESH here, so REINDEX cannot clear this. Make a logical dump and restore it into a new cluster (docs/multi-hospital/BACKUP_RESTORE_RUNBOOK.md §11.1): ' || v_one_side);
  END IF;
  IF v_list IS NULL AND v_one_side IS NULL THEN
    RAISE NOTICE 'INFO collation version: %', coalesce(pg_catalog.pg_database_collation_actual_version(
      (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())), 'not reported by the C library');
  END IF;

  -- ── 9. Signed tenant context key (WS-A, 2026120519xxxx) ─────────────────
  IF to_regclass('app_rls_private.context_key') IS NULL THEN
    RAISE NOTICE 'SKIP signed tenant context not installed (app_rls_private.context_key absent)';
  ELSE
    EXECUTE 'SELECT count(*) FROM app_rls_private.context_key WHERE retired_at IS NULL' INTO v_n;
    IF v_n = 0 THEN
      v_fail := v_fail || 'no active tenant-context signing key (run prisma/roles/provision-context-key.sql)'::text;
    ELSE
      RAISE NOTICE 'OK   % active tenant-context signing key(s)', v_n;
    END IF;
  END IF;

  -- ── 10. Audit partitions for the current and the next month (UTC) ───────
  IF to_regclass('public.audit_events') IS NULL THEN
    v_fail := v_fail || 'public.audit_events does not exist'::text;
  ELSE
    FOR v_month IN SELECT (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => k))::date
                     FROM generate_series(0, 1) k LOOP
      SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
                      WHERE i.inhparent = 'public.audit_events'::regclass
                        AND c.relname = 'audit_events_' || to_char(v_month, 'YYYY_MM')) INTO v_ok;
      IF NOT v_ok THEN
        v_fail := v_fail || format('audit partition audit_events_%s missing (SELECT public.create_audit_events_partition(%L))',
                                   to_char(v_month, 'YYYY_MM'), v_month);
      ELSE
        RAISE NOTICE 'OK   audit partition audit_events_% present', to_char(v_month, 'YYYY_MM');
      END IF;
    END LOOP;
    -- create_audit_events_partition() turns its date into timestamptz bounds in the
    -- SESSION time zone: partitions made under different zones leave gaps (rows fall
    -- into the DEFAULT partition) or refuse to be created ("would overlap"). Bounds
    -- are compared in UTC; gaps fail, non-UTC-midnight bounds warn.
    PERFORM set_config('TimeZone', 'UTC', true);
    SELECT count(*) INTO v_n
      FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid,
           regexp_match(pg_catalog.pg_get_expr(c.relpartbound, c.oid),
                        'FROM \(''([^'']+)''\) TO \(''([^'']+)''\)') m
     WHERE i.inhparent = 'public.audit_events'::regclass
       AND (m[1]::timestamptz <> date_trunc('month', m[1]::timestamptz)
            OR m[2]::timestamptz <> date_trunc('month', m[2]::timestamptz));
    SELECT string_agg(format('%s..%s', prev_name, name), ', ' ORDER BY lo) INTO v_list
      FROM (SELECT name, lo, lag(hi) OVER (ORDER BY lo) AS prev_hi, lag(name) OVER (ORDER BY lo) AS prev_name
              FROM (SELECT c.relname AS name, m[1]::timestamptz AS lo, m[2]::timestamptz AS hi
                      FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid,
                           regexp_match(pg_catalog.pg_get_expr(c.relpartbound, c.oid),
                                        'FROM \(''([^'']+)''\) TO \(''([^'']+)''\)') m
                     WHERE i.inhparent = 'public.audit_events'::regclass) b) s
     WHERE prev_hi IS NOT NULL AND lo <> prev_hi;
    IF v_list IS NOT NULL THEN
      v_fail := v_fail || ('audit partitions not contiguous (time-zone-dependent bounds; rows in the gap go to the DEFAULT partition): ' || v_list);
    END IF;
    IF v_n > 0 THEN
      v_warn := v_warn || format('%s audit partition(s) not bounded at UTC month starts (created under a non-UTC session time zone)', v_n);
    END IF;
  END IF;

  -- ── Verdict ─────────────────────────────────────────────────────────────
  FOR v_txt IN SELECT unnest(v_warn) LOOP RAISE NOTICE 'WARN %', v_txt; END LOOP;
  FOR v_txt IN SELECT unnest(v_fail) LOOP RAISE NOTICE 'FAIL %', v_txt; END LOOP;
  IF cardinality(v_fail) > 0 THEN
    RAISE EXCEPTION 'preflight FAILED: % check(s) failed on database % (% warning(s))',
      cardinality(v_fail), current_database(), cardinality(v_warn)
      USING DETAIL = array_to_string(v_fail, E'\n');
  END IF;
  RAISE NOTICE 'preflight PASSED on database % (% warning(s))', current_database(), cardinality(v_warn);
END
$preflight$;

ROLLBACK;
