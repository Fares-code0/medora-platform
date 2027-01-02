-- Rollback of 20261231080000_lab_order_critical_flag_lock.
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the previous function body, and with it the lost update it had.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.refresh_lab_order_critical_flag() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_order uuid := COALESCE(NEW.lab_order_id, OLD.lab_order_id);
BEGIN
  UPDATE "lab_orders"
  SET "has_critical_result" = EXISTS (
    SELECT 1 FROM "lab_results"
    WHERE "lab_order_id" = target_order
      AND "flag" IN ('critical-low', 'critical-high')
      AND "deleted_at" IS NULL
  )
  WHERE "id" = target_order;

  RETURN NULL;
END;
$$;

COMMIT;
