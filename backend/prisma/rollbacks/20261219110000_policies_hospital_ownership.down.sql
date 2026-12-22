-- Rollback of 20261219110000_policies_hospital_ownership (#261, D-261-02).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the platform-wide UNIQUE (title, version) and drops RLS, the
-- trigger, the FK and the column. It REFUSES while any policy (soft-deleted
-- included) belongs to a hospital: dropping the column would erase that
-- ownership, and two hospitals' policies could collide under the global key.
-- Resolve those rows first.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.policies WHERE hospital_id IS NOT NULL) THEN
    RAISE EXCEPTION 'policies rows already belong to a hospital; resolve them before rolling back'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY IF EXISTS signed_tenant_context ON public.policies;
DROP POLICY IF EXISTS policies_tenant ON public.policies;
ALTER TABLE public.policies DISABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS hospitalscope_policy_trg ON public.policies;
DROP INDEX IF EXISTS public.policies_hospital_title_version_key;
DROP INDEX IF EXISTS public.policies_title_version_key;
CREATE UNIQUE INDEX policies_title_version_key ON public.policies (title, version);
ALTER TABLE public.policies DROP CONSTRAINT IF EXISTS policies_hospital_id_fkey;
ALTER TABLE public.policies DROP COLUMN IF EXISTS hospital_id;

COMMIT;
