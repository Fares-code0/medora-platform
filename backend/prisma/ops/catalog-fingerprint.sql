-- Medora catalog fingerprint (WS-F). READ-ONLY. Run as the owner/superuser:
--
--   psql "$URL" -X -qAt -f backend/prisma/ops/catalog-fingerprint.sql > before.txt
--   psql "$URL" -X -qAt -v detail=1 -f backend/prisma/ops/catalog-fingerprint.sql > before-detail.txt
--
-- Compare two databases with `diff before.txt after.txt` (summary: one line per
-- object class: count + md5) and, when a line differs, diff the detail output
-- (one line per object) to see which object changed.
--
-- Version-neutral across PostgreSQL 16 → 19 on purpose:
--   * NOT NULL constraints are catalogued in pg_constraint (contype 'n') from
--     PostgreSQL 18; they are excluded from "constraints" and fingerprinted from
--     pg_attribute.attnotnull instead ("not_null"), so 16 and 18/19 compare equal.
--   * The MAINTAIN table privilege exists from PostgreSQL 17 (GRANT ALL includes
--     it); "table_grants" excludes it and "maintain_grants" counts it separately.
--   * Extension default versions differ per server: "extensions" lists names only,
--     "extension_versions" is expected to differ after an upgrade until ALTER EXTENSION … UPDATE.
--   * Expression deparse (policies, CHECKs, function bodies) may be re-rendered by
--     a newer server; a differing md5 with an equal count must be read in the
--     detail output before it is called a regression.
-- Schemas covered: public, app_rls, app_rls_private (if present).
\pset format unaligned
\pset tuples_only on
\pset pager off
\if :{?detail}
\else
  \set detail 0
\endif
BEGIN TRANSACTION READ ONLY;
SET LOCAL search_path = pg_catalog;
SET LOCAL TimeZone = 'UTC';  -- partition bounds and defaults deparse timestamptz in the session zone
SELECT set_config('fp.detail', :'detail', true) \gset fp_ignored_

WITH ns AS (
  SELECT oid, nspname FROM pg_namespace WHERE nspname IN ('public', 'app_rls', 'app_rls_private')
), rel AS (
  SELECT c.oid, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity, c.relispartition, c.relowner, c.relacl,
         n.nspname, quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS qname
    FROM pg_class c JOIN ns n ON n.oid = c.relnamespace
), items(cls, item) AS (
  SELECT 'tables', qname || ' kind=' || relkind::text || ' owner=' || relowner::regrole::text
    FROM rel WHERE relkind IN ('r', 'p')
  UNION ALL
  SELECT 'columns', r.qname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
         || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '')
         || CASE WHEN a.attgenerated <> '' THEN ' generated=' || a.attgenerated::text ELSE '' END
         || coalesce(' collate ' || nullif(co.collname, 'default'), '')
    FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    LEFT JOIN pg_collation co ON co.oid = a.attcollation AND a.attcollation <> 0
   WHERE r.relkind IN ('r', 'p', 'v', 'm')
  UNION ALL
  SELECT 'not_null', r.qname || '.' || a.attname
    FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attnotnull
   WHERE r.relkind IN ('r', 'p')
  UNION ALL
  SELECT 'partitions', i.inhparent::regclass::text || ' <- ' || c.oid::regclass::text || ' ' || coalesce(pg_get_expr(c.relpartbound, c.oid), '')
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN ns ON ns.oid = c.relnamespace
  UNION ALL
  SELECT 'rls', qname || ' enabled=' || relrowsecurity || ' force=' || relforcerowsecurity
    FROM rel WHERE relkind IN ('r', 'p') AND (relrowsecurity OR relforcerowsecurity)
  UNION ALL
  SELECT 'policies', p.polrelid::regclass::text || ' ' || p.polname || ' cmd=' || p.polcmd::text || ' permissive=' || p.polpermissive
         || ' roles=' || (SELECT string_agg(CASE WHEN x = 0 THEN 'public' ELSE x::regrole::text END, ',' ORDER BY 1) FROM unnest(p.polroles) x)
         || ' using=' || coalesce(pg_get_expr(p.polqual, p.polrelid), '') || ' check=' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
    FROM pg_policy p JOIN rel r ON r.oid = p.polrelid
  UNION ALL
  -- body_md5 ignores carriage returns (G-6): a body created from a Windows
  -- checkout (CRLF) is the same function as one created from LF.
  SELECT 'functions', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')'
         || ' secdef=' || p.prosecdef || ' volatile=' || p.provolatile::text || ' owner=' || p.proowner::regrole::text
         || ' config=' || coalesce(array_to_string(p.proconfig, ','), '') || ' body_md5=' || md5(replace(coalesce(p.prosrc, ''), chr(13), ''))
    FROM pg_proc p JOIN ns n ON n.oid = p.pronamespace
   WHERE NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'routine_grants', n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') '
         || CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type
    FROM pg_proc p JOIN ns n ON n.oid = p.pronamespace,
         aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
   WHERE NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'triggers', t.tgrelid::regclass::text || ' ' || t.tgname || ' enabled=' || t.tgenabled::text || ' ' || pg_get_triggerdef(t.oid)
    FROM pg_trigger t JOIN rel r ON r.oid = t.tgrelid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'constraints', c.conrelid::regclass::text || ' ' || c.conname || ' type=' || c.contype::text || ' valid=' || c.convalidated
         || ' ' || pg_get_constraintdef(c.oid)
    FROM pg_constraint c JOIN ns n ON n.oid = c.connamespace WHERE c.contype <> 'n'
  UNION ALL
  SELECT 'indexes', pg_get_indexdef(i.indexrelid) || ' valid=' || i.indisvalid
    FROM pg_index i JOIN rel r ON r.oid = i.indrelid
  UNION ALL
  SELECT 'table_grants', r.qname || ' ' || CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END || ' ' || a.privilege_type
    FROM rel r, aclexplode(coalesce(r.relacl, acldefault((CASE WHEN r.relkind = 'S' THEN 's' ELSE 'r' END)::"char", r.relowner))) a
   WHERE r.relkind IN ('r', 'p', 'v', 'm', 'S') AND a.privilege_type <> 'MAINTAIN'
  UNION ALL
  SELECT 'maintain_grants', r.qname || ' ' || CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END
    FROM rel r, aclexplode(coalesce(r.relacl, acldefault('r', r.relowner))) a
   WHERE r.relkind IN ('r', 'p', 'v', 'm') AND a.privilege_type = 'MAINTAIN' AND a.grantee <> r.relowner
  UNION ALL
  -- An explicit ACL equal to the default (an owner-only schema after REVOKE ALL FROM PUBLIC, e.g.
  -- app_rls_private) is not dumped by pg_dump, so the restored copy has NULL: render NULL as the
  -- default, as the function and relation lines above do, so a restore drill compares like with like.
  SELECT 'schema_acl', n.nspname || ' owner=' || n.nspowner::regrole::text || ' ' || array_to_string(coalesce(n.nspacl, acldefault('n', n.nspowner)), ',')
    FROM pg_namespace n WHERE n.nspname IN ('public', 'app_rls', 'app_rls_private')
  UNION ALL
  SELECT 'default_acl', d.defaclrole::regrole::text || ' ' || coalesce(d.defaclnamespace::regnamespace::text, '*') || ' '
         || d.defaclobjtype::text || ' ' || array_to_string(d.defaclacl, ',')
    FROM pg_default_acl d
  UNION ALL
  SELECT 'sequences', qname FROM rel WHERE relkind = 'S'
  UNION ALL
  SELECT 'views', qname || ' ' || md5(pg_get_viewdef(oid)) FROM rel WHERE relkind IN ('v', 'm')
  UNION ALL
  SELECT 'types', n.nspname || '.' || t.typname || ' ' || t.typtype::text
         || coalesce(' ' || (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid), '')
    FROM pg_type t JOIN ns n ON n.oid = t.typnamespace
   WHERE t.typtype IN ('e', 'd') OR (t.typtype = 'c' AND EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c'))
  UNION ALL
  SELECT 'extensions', extname FROM pg_extension
  UNION ALL
  SELECT 'extension_versions', extname || '@' || extversion FROM pg_extension  -- differs by server version until ALTER EXTENSION … UPDATE
  UNION ALL
  SELECT 'db_settings', coalesce(r.rolname, '*') || ' ' || array_to_string(s.setconfig, ',')
    FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole
   WHERE s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())
  UNION ALL
  SELECT 'migrations', migration_name || ' ' || checksum
    FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL
     AND to_regclass('public._prisma_migrations') IS NOT NULL
)
SELECT CASE WHEN current_setting('fp.detail') IN ('1', 'on', 'true')
            THEN cls || '|' || item
            ELSE NULL END
  FROM items WHERE current_setting('fp.detail') IN ('1', 'on', 'true')
UNION ALL
SELECT cls || '|' || count(*) || '|' || md5(string_agg(item, E'\n' ORDER BY item))
  FROM items WHERE current_setting('fp.detail') NOT IN ('1', 'on', 'true')
 GROUP BY cls
 ORDER BY 1;

ROLLBACK;
