-- Rollback of 20261231010000_totp_last_step (#413).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Deploy the application version from before the column FIRST: the version that
-- knows it writes it at every sign-in with a code. What is lost is only which
-- code was used last; codes are then reusable inside their 90 seconds again.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.user_credentials DROP CONSTRAINT IF EXISTS user_credentials_totp_last_step_non_negative;
ALTER TABLE public.user_credentials DROP COLUMN IF EXISTS totp_last_step;

COMMIT;
