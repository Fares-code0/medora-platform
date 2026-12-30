-- migration-risk: reviewed
-- risk: replaces the body of refresh_lab_order_critical_flag() only; its signature, owner, trigger and search path are unchanged, and no table, row, index, constraint, policy or grant is touched
-- lock-impact: a catalogue change on one function; no table lock. At run time the function takes the order's row lock one statement earlier than it already did
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback, and two overlapping result writes (test/db-derived-state.e2e-spec.ts)
--
-- lab_orders.has_critical_result is derived from the order's results by a
-- trigger. Two results of one order written at the same time could leave it
-- false although one of them is critical: the second UPDATE waited for the
-- first, but the EXISTS it wrote had been answered from the snapshot taken
-- before the wait, which does not hold the first transaction's result.
--
-- Taking the order's row lock in a statement of its own first means the UPDATE
-- starts, and takes its snapshot, after the other writer has committed. The
-- lock is the one the UPDATE takes anyway, so the lock order is unchanged.
--
-- Existing rows are not recomputed here: a wrong flag, if there is one, is
-- found with
--   SELECT o.id FROM public.lab_orders o
--    WHERE o.has_critical_result IS DISTINCT FROM EXISTS (
--      SELECT 1 FROM public.lab_results r
--       WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL
--         AND r.flag IN ('critical-low', 'critical-high'));
-- and corrected by an operator who has reviewed the rows.
--
-- Rollback: prisma/rollbacks/20261230090000_lab_order_critical_flag_lock.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.refresh_lab_order_critical_flag() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  target_order uuid := COALESCE(NEW.lab_order_id, OLD.lab_order_id);
BEGIN
  PERFORM 1 FROM "lab_orders" WHERE "id" = target_order FOR NO KEY UPDATE;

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
