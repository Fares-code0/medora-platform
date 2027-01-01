-- Rollback of 20261231110000_badge_counts_signed (#576).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Roll back the application first: the newer build asks this function for the
-- badge. Changes no row; the earlier build counts under the policies.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION app_rls.my_badge_counts(uuid);
COMMIT;
