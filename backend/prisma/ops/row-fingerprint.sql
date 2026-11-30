-- Medora row fingerprint (WS-F). READ-ONLY. Run as the owner or a superuser
-- (RLS is not FORCEd, so the owner sees every row; under FORCE RLS run it as a
-- BYPASSRLS role or the counts are silently filtered).
--
--   psql "$URL" -X -qAt -f backend/prisma/ops/row-fingerprint.sql > rows-before.txt
--   psql "$URL" -X -qAt -v counts_only=1 -f backend/prisma/ops/row-fingerprint.sql   # large DBs
--
-- One line per ordinary table / leaf partition: name|row count|md5 of the sorted
-- row texts. Timestamps are rendered in UTC so the output does not depend on the
-- server or client time zone. The full md5 reads every row: on a production-sized
-- database prefer counts_only=1 plus a sample, or run it on the restored copy only.
\pset format unaligned
\pset tuples_only on
\pset pager off
\set ON_ERROR_STOP 1
\if :{?counts_only}
\else
  \set counts_only 0
\endif
BEGIN TRANSACTION READ ONLY;
SET LOCAL TimeZone = 'UTC';
SET LOCAL extra_float_digits = 1;
SELECT set_config('fp.counts_only', :'counts_only', true) \gset fp_ignored_
SELECT c.oid::regclass::text,
       (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM ONLY %s', c.oid::regclass), false, true, '')))[1]::text,
       CASE WHEN current_setting('fp.counts_only') IN ('1', 'on', 'true') THEN '-'
            ELSE (xpath('/row/h/text()', query_to_xml(format(
                   'SELECT md5(coalesce(string_agg(t::text, ''|'' ORDER BY t::text), '''')) AS h FROM ONLY %s t',
                   c.oid::regclass), false, true, '')))[1]::text END
  FROM pg_catalog.pg_class c
 WHERE c.relnamespace IN (SELECT oid FROM pg_catalog.pg_namespace WHERE nspname IN ('public', 'app_rls', 'app_rls_private'))
   AND c.relkind = 'r'
 ORDER BY 1;
ROLLBACK;
