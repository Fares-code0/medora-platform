-- migration-risk: reviewed
-- risk: narrows reads only. Replaces the body of one view (same columns, same options), leaves SELECT as its only grant, adds one function and 14 RESTRICTIVE policies; no table, column, index, constraint or row is touched
-- lock-impact: ACCESS EXCLUSIVE on lab_orders, its four child tables and files, taken together at the start, for the catalogue change only (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, both install orders of the runtime role, rollback and re-apply (test/lab-order-isolation.e2e-spec.ts)
--
-- Lab orders: isolation by patient, hospital and staff category (#236, ADR-054).
--
--  1. View `patient_lab_order_status`. Its WHERE is now the whole rule for
--     EVERY role. It used to return every patient's rows to a role that
--     Row-Level Security does not bind on `lab_orders` (its owner, a BYPASSRLS
--     role). Now only a verified context of scope `patient` returns rows: that
--     patient's own, with a hospital (#17) and not deleted. No context, any
--     other scope, or a context that does not verify returns none.
--     The view still reads `lab_orders` with its owner's rights. With
--     `security_invoker` the caller's own policies would apply, so scope
--     `patient` would need its arm on `lab_orders` back, and a row policy
--     cannot hide a column: the clinical columns would be readable again.
--  2. Grants on the view: SELECT and nothing else, for every role. The default
--     privileges of `provision-runtime-role.sql` cover views as well, so a role
--     provisioned before the view existed held the write privileges too.
--  3. Staff category. A `hospital` scope could read its hospital's lab orders
--     whatever the account's job was, except administrators and reception. Only
--     the categories that may hold `labs.review` (authz-policy.ts), `doctor`
--     and `laboratory`, pass now; a custom role counts as its base role. The
--     account must also be active and not deleted, as the application requires
--     of every session; a missing or unknown one passes nothing. A live controlled-access grant
--     for `labs` still reads (ADR-053), and only reads. Results, specimens,
--     attachments and the timeline are read with their order, because their
--     policies look it up under these rules; to write them the account itself
--     must be of such a category. The file of a lab attachment follows the same categories, and
--     stays readable to the account that uploaded it.
--     This is a restriction only. "Assigned orders only" for laboratory staff
--     (ADR-054 O7) needs an assignment record that does not exist yet.
--
-- Deploy with the application version that sets a patient context for these
-- reads when DATABASE_TENANT_CONTEXT is off (development only). Production and
-- staging require it on and are not affected.
-- Rollback: prisma/rollbacks/20261231090000_lab_order_isolation.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- All locks at once, lab_orders and its children in the order migration
-- 20261208100000 takes them.
LOCK TABLE public.lab_orders, public.lab_results, public.lab_specimens, public.lab_attachments,
  public.lab_timeline_events, public.files IN ACCESS EXCLUSIVE MODE;

-- ── 1. The patient's view ────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.patient_lab_order_status WITH (security_barrier = true) AS
  SELECT o.id, o.public_id, o.patient_id, o.hospital_id, o.status,
         o.requested_at, o.collected_at, o.completed_at,
         t.name AS test_name, t.category AS test_category, t.specimen_type
    FROM public.lab_orders o
    JOIN public.lab_test_catalogue t ON t.id = o.test_id
   WHERE o.deleted_at IS NULL
     AND o.hospital_id IS NOT NULL
     AND (SELECT app_rls.context_ok())
     AND (SELECT app_rls.scope()) = 'patient'
     AND o.patient_id = (SELECT app_rls.current_patient_id());

-- ── 2. SELECT only ───────────────────────────────────────────────────────
DO $grants$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT a.grantee, bool_or(a.privilege_type = 'SELECT') AS reads
      FROM pg_class c, LATERAL aclexplode(c.relacl) a
     WHERE c.oid = 'public.patient_lab_order_status'::regclass AND a.grantee <> c.relowner
     GROUP BY a.grantee
  LOOP
    IF r.grantee = 0 THEN
      REVOKE ALL ON public.patient_lab_order_status FROM PUBLIC;
    ELSE
      EXECUTE format('REVOKE ALL ON public.patient_lab_order_status FROM %s', r.grantee::regrole);
      IF r.reads THEN
        EXECUTE format('GRANT SELECT ON public.patient_lab_order_status TO %s', r.grantee::regrole);
      END IF;
    END IF;
  END LOOP;
END
$grants$;

-- ── 3. Staff category ────────────────────────────────────────────────────
-- True outside `hospital` scope, where the other policies decide. SECURITY
-- DEFINER because the caller may not read every account's role.
CREATE FUNCTION app_rls.lab_actor_ctx(ctx_scope text, ctx_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT ctx_scope IS DISTINCT FROM 'hospital' OR EXISTS (
    SELECT 1 FROM public.users u
      JOIN public.roles r ON r.id = u.role_id
      LEFT JOIN public.roles b ON b.id = r.base_role_id
     WHERE u.id = ctx_user AND u.status = 'active' AND u.deleted_at IS NULL
       AND (CASE WHEN r.is_system THEN r.code ELSE b.code END) IN ('doctor', 'laboratory'))
$$;
COMMENT ON FUNCTION app_rls.lab_actor_ctx(text, uuid) IS
  '#236: may this account work with lab orders in a hospital scope. It must be active and not deleted. The categories are those whose ceiling holds labs.review (src/shared/authz/authz-policy.ts).';

REVOKE ALL ON FUNCTION app_rls.lab_actor_ctx(text, uuid) FROM PUBLIC;
DO $execute$
DECLARE
  g record;
BEGIN
  -- The same roles that already run the policies' other category helper.
  FOR g IN
    SELECT a.grantee::regrole AS role
      FROM pg_proc p, LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.non_clinical_actor_ctx(text, uuid)'::regprocedure
       AND a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.lab_actor_ctx(text, uuid) TO %s', g.role);
  END LOOP;
END
$execute$;

CREATE POLICY lab_orders_staff_category ON public.lab_orders
  AS RESTRICTIVE FOR ALL
  USING ((SELECT app_rls.lab_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id())))
         OR app_rls.has_controlled_category_access_ctx((SELECT app_rls.current_user_id()), patient_id, hospital_id, 'labs'))
  WITH CHECK ((SELECT app_rls.lab_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id()))));

-- The child tables, for writing. Reading needs no policy of its own here: a
-- child is visible with its order. An access grant is for reading only.
DO $children$
DECLARE
  t text;
  actor constant text := '(SELECT app_rls.lab_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id())))';
BEGIN
  FOREACH t IN ARRAY ARRAY['lab_results', 'lab_specimens', 'lab_attachments', 'lab_timeline_events'] LOOP
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR INSERT WITH CHECK (%s)', t || '_staff_category_insert', t, actor);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR UPDATE USING (%s) WITH CHECK (%s)', t || '_staff_category_update', t, actor, actor);
    EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (%s)', t || '_staff_category_delete', t, actor);
  END LOOP;
END
$children$;

CREATE POLICY files_lab_attachment_category ON public.files
  AS RESTRICTIVE FOR ALL
  USING (kind::text <> 'lab_attachment'
         OR (SELECT app_rls.scope()) = 'system'
         OR uploaded_by = (SELECT app_rls.current_user_id())
         OR ((SELECT app_rls.scope()) = 'hospital'
             AND (SELECT app_rls.lab_actor_ctx((SELECT app_rls.scope()), (SELECT app_rls.current_user_id())))));

COMMIT;
