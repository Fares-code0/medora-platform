-- Rollback of 20261230092000_platform_settings_revision_on_erasure (#389).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER platform_settings_set_updated_at ON public.platform_settings;
CREATE TRIGGER platform_settings_set_updated_at
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

COMMIT;
