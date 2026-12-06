-- ADR-059 (privacy, pre-existing on main): a Break-Glass requester must never
-- see the patient's ACCOUNT (`users` row) because of a grant.
--
-- `app_rls.identity_user_visible` (20261205120000, kept by 20261205126000)
-- admitted the patient's `users` row to any hospital-scope context that had
-- CREATED a grant for that patient — in any state (pending, approved,
-- rejected, revoked, expired): the clause
--   g.requester_user_id = <ctx user> AND EXISTS (patients p WHERE
--   p.id = g.patient_id AND p.user_id = p_user)
-- Account data (email, phone, status, role, ...) is not one of the grant's
-- categories, and a request nobody approved must disclose nothing. The path
-- is removed. The other grant clauses (a hospital sees the staff who
-- requested, approved, reviewed or revoked a grant at it; a requester sees
-- the approver / reviewer / revoker) are unchanged, and so is every other
-- source of visibility: any independent authorization to view an account
-- (own account, conversation partner, own hospital's patients, platform
-- scope, ...) is evaluated by its own clause, not through the grant.
--
-- The identical clause for `information_requests` (a requester reading the
-- patient's account because they created a request, in any state) is removed
-- the same way: the pattern matches both (`g.` and `r.`).
--
-- The policy `users_read` calls the `_ctx` twin (20261205192000), so BOTH the
-- function and its twin are rewritten.
--
-- Order independence: each definition is rewritten in place (the one clause
-- removed by a whitespace-tolerant pattern), not replaced wholesale, so
-- another migration that also edits the other clauses composes with this one
-- in either order. A post-condition proves the clause is gone from both.
BEGIN;

DO $fix$
DECLARE
  f regprocedure;
  def text;
  fixed text;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'app_rls' AND p.proname IN ('identity_user_visible', 'identity_user_visible_ctx')
  LOOP
    def := pg_get_functiondef(f);
    fixed := regexp_replace(
      def,
      'OR\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+public\.patients\s+p\s+WHERE\s+p\.id\s*=\s*[gr]\.patient_id\s+AND\s+p\.user_id\s*=\s*p_user\s*\)',
      '',
      'g');
    -- CREATE OR REPLACE keeps the owner and the ACL.
    IF fixed <> def THEN EXECUTE fixed; END IF;
    IF pg_get_functiondef(f) ~ 'p\.id\s*=\s*[gr]\.patient_id' THEN
      RAISE EXCEPTION '% still admits a grant requester to the patient account', f;
    END IF;
  END LOOP;
END
$fix$;

COMMIT;
