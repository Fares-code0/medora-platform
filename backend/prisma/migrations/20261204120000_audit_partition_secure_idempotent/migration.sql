-- Re-securing an already-secure audit partition takes no lock.
--
-- `create_audit_events_partition` re-secures the month's partition on every
-- call, created or not, so the retention sweep re-secures every month it
-- keeps ahead on every run. `audit_events_secure_partition` did that with an
-- unconditional `REVOKE` (which rewrites the partition's pg_class row) and an
-- unconditional `ALTER TABLE … ENABLE ROW LEVEL SECURITY` (an
-- AccessExclusiveLock on the partition). On the current month that blocks
-- every audit write for the length of the call, and it deadlocked in CI
-- against autovacuum on the same partition (40P01: the sweep waited for the
-- vacuum's lock, the vacuum for the sweep's pg_class row).
--
-- The guarantee is unchanged: every partition ends with RLS enabled and no
-- privilege held by any role but its owner. The routine now only acts on
-- what is out of line — a revoke per non-owner grantee actually present (the
-- PUBLIC pseudo-role included), and the ALTER only when RLS is off — so a
-- partition that is already secure is left untouched, and one granted to by
-- hand is still brought into line. Same name, signature, owner and grants
-- (CREATE OR REPLACE keeps them).
--
-- Grantees are read from the table's ACL *and* every column's ACL
-- (pg_attribute.attacl), which a table-level grant never touches. The old
-- routine's unconditional REVOKE … FROM PUBLIC removed PUBLIC's column grants
-- as a side effect (a table-level REVOKE also revokes the grantee's column
-- privileges); it never looked at column grants to named roles at all. Both
-- are now revoked: a column REFERENCES grant is not limited by RLS.

CREATE OR REPLACE FUNCTION public.audit_events_secure_partition(partition regclass)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  owner_oid oid;
  rls_on boolean;
  grantee record;
BEGIN
  -- Only a partition of audit_events, never another table.
  IF NOT EXISTS (
    SELECT 1 FROM pg_inherits
     WHERE inhrelid = partition AND inhparent = 'public.audit_events'::regclass
  ) THEN
    RAISE EXCEPTION '% is not a partition of audit_events', partition
      USING ERRCODE = '42809';
  END IF;

  SELECT relowner, relrowsecurity INTO owner_oid, rls_on FROM pg_class WHERE oid = partition;

  -- A NULL relacl or attacl is the default: the owner alone (tables and
  -- columns grant PUBLIC nothing by default), so there is nothing to revoke.
  -- A table-level REVOKE ALL also revokes that grantee's column privileges.
  FOR grantee IN
    SELECT DISTINCT acl.grantee
      FROM (
        SELECT a.grantee FROM pg_class c, LATERAL aclexplode(c.relacl) a WHERE c.oid = partition
        UNION
        SELECT a.grantee FROM pg_attribute att, LATERAL aclexplode(att.attacl) a
         WHERE att.attrelid = partition AND att.attnum > 0 AND NOT att.attisdropped
      ) acl
     WHERE acl.grantee <> owner_oid
  LOOP
    IF grantee.grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON %s FROM PUBLIC', partition);
    ELSE
      EXECUTE format('REVOKE ALL ON %s FROM %I', partition, pg_get_userbyid(grantee.grantee));
    END IF;
  END LOOP;

  IF NOT rls_on THEN
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', partition);
  END IF;
END
$fn$;
