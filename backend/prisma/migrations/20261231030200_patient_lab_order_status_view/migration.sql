-- #236, lab-order half: a patient reads the status columns of their own lab
-- orders, never the row. Row policies cannot hide a column and one runtime role
-- serves every scope, so until now scope `patient` could read whole
-- `lab_orders` rows and only the application left out the clinical indication,
-- the interpretation, the critical flag and the reviewer.
--
--  1. View `patient_lab_order_status`: the columns the owner allowed on
--     2026-12-09 (test name and category, specimen, status and its times, the
--     hospital). It reads the base table as its owner, so its own WHERE is the
--     whole rule: a signed scope `patient`, that patient's rows, with a hospital
--     (#17) and not deleted. `security_barrier` keeps a caller's condition from
--     running on rows the rule hides. A role that Row-Level Security does not
--     bind on `lab_orders` (its owner, a BYPASSRLS role) sees every patient's
--     rows, as it does on the table itself; the application filters by patient
--     in both cases.
--  2. Scope `patient` loses `lab_orders`: its arm leaves `lab_orders_read`, and
--     the RESTRICTIVE `lab_orders_deny_patient_scope` policy that every other
--     clinical table has (20261205100000) is added.
-- No other scope changes, and no data is read or written.
--
-- Deploy with the application version that reads the view: an older version
-- answers patients an empty lab list, never another patient's rows.
-- Locks: ACCESS EXCLUSIVE on lab_orders for the catalogue change only.
-- Rollback: prisma/rollbacks/20261231030200_patient_lab_order_status_view.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE VIEW public.patient_lab_order_status WITH (security_barrier = true) AS
  SELECT o.id, o.public_id, o.patient_id, o.hospital_id, o.status,
         o.requested_at, o.collected_at, o.completed_at,
         t.name AS test_name, t.category AS test_category, t.specimen_type
    FROM public.lab_orders o
    JOIN public.lab_test_catalogue t ON t.id = o.test_id
   WHERE o.deleted_at IS NULL
     AND o.hospital_id IS NOT NULL
     AND (NOT row_security_active('public.lab_orders')
          OR ((SELECT app_rls.context_ok())
              AND (SELECT app_rls.scope()) = 'patient'
              AND o.patient_id = (SELECT app_rls.current_patient_id())));

COMMENT ON VIEW public.patient_lab_order_status IS
  '#236: the only lab-order columns a patient may read, own rows only. Add a column only with an owner decision.';

-- Read only, for the roles that may read lab_orders. The provisioning script
-- grants a role every right on the tables of the schema; a view over a join
-- cannot be written to in any case.
REVOKE ALL ON public.patient_lab_order_status FROM PUBLIC;
DO $grant$
DECLARE
  r regrole;
BEGIN
  FOR r IN
    SELECT DISTINCT a.grantee::regrole
      FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.lab_orders'::regclass AND a.privilege_type = 'SELECT'
       AND a.grantee <> 0 AND a.grantee <> c.relowner
  LOOP
    EXECUTE format('GRANT SELECT ON public.patient_lab_order_status TO %s', r);
  END LOOP;
END
$grant$;

ALTER POLICY lab_orders_read ON public.lab_orders USING (
  CASE (SELECT app_rls.scope())
    WHEN 'system' THEN true
    WHEN 'hospital' THEN
      hospital_id = (SELECT app_rls.current_hospital_id())
      OR app_rls.has_controlled_category_access_ctx((SELECT app_rls.current_user_id()), patient_id, hospital_id, 'labs')
    ELSE false
  END);

CREATE POLICY lab_orders_deny_patient_scope ON public.lab_orders
  AS RESTRICTIVE FOR ALL
  USING ((SELECT app_rls.scope()) IS DISTINCT FROM 'patient')
  WITH CHECK ((SELECT app_rls.scope()) IS DISTINCT FROM 'patient');

COMMIT;
