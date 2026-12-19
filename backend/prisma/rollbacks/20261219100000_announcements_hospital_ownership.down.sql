-- Rollback of 20261219100000_announcements_hospital_ownership (#261, D-261-01).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Drops RLS, the trigger, the index, the FK and the column. It REFUSES while
-- any announcement (soft-deleted included) belongs to a hospital: dropping the
-- column would erase that ownership and expose the row to every hospital's
-- reader again. Resolve those rows first.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.announcements WHERE hospital_id IS NOT NULL) THEN
    RAISE EXCEPTION 'announcements rows already belong to a hospital; resolve them before rolling back'
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY IF EXISTS signed_tenant_context ON public.announcements;
DROP POLICY IF EXISTS announcements_tenant ON public.announcements;
ALTER TABLE public.announcements DISABLE ROW LEVEL SECURITY;
DROP TRIGGER IF EXISTS hospitalscope_announcement_trg ON public.announcements;
DROP INDEX IF EXISTS public.announcements_hospital_idx;
ALTER TABLE public.announcements DROP CONSTRAINT IF EXISTS announcements_hospital_id_fkey;
ALTER TABLE public.announcements DROP COLUMN IF EXISTS hospital_id;

COMMIT;
