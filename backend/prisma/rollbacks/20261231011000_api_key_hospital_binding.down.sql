-- Rollback of 20261231011000_api_key_hospital_binding (#411).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Deploy the application version from before the columns FIRST: the version that
-- knows them reads them. Refuses while any key is bound to a hospital: without
-- its binding, a key could no longer be told from one that belongs to nobody.
-- A binding never changes, so from the first bound key on this file cannot be
-- used. The way on is then to roll forward: revoke the keys if that is needed
-- and correct the problem in a new migration. Do not delete rows to get past
-- the check.
-- The rule that a revoked key stays revoked goes with the trigger; every
-- `revoked_at` keeps its value.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check: a key issued by an instance still running could otherwise
-- be committed between the check and DROP COLUMN.
LOCK TABLE public.api_keys IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $check$
BEGIN
  IF EXISTS (SELECT 1 FROM public.api_keys WHERE hospital_id IS NOT NULL) THEN
    RAISE EXCEPTION 'api_keys holds keys bound to a hospital: roll forward (revoke keys if needed); do not delete rows to pass this check';
  END IF;
END
$check$;

DROP TRIGGER IF EXISTS api_keys_binding_guard ON public.api_keys;
DROP FUNCTION IF EXISTS public.api_keys_binding_guard();
ALTER TABLE public.api_keys
  DROP CONSTRAINT IF EXISTS api_keys_binding_complete,
  DROP CONSTRAINT IF EXISTS api_keys_scopes_not_empty,
  DROP COLUMN IF EXISTS rotated_from_id,
  DROP COLUMN IF EXISTS scopes,
  DROP COLUMN IF EXISTS owner_id,
  DROP COLUMN IF EXISTS hospital_id,
  DROP COLUMN IF EXISTS expires_at;

COMMIT;
