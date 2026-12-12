-- Rollback of migration 20261212110000_queue_ticket_per_hospital_day (#275).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Restores the global UTC-day index from 20260825165807_m5_6_scheduling and
-- drops the legacy-row index, the trigger, functions and column. It FAILS (23505) if two hospitals
-- already hold the same ticket on one UTC day, which the old index cannot
-- represent; resolve those rows first.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP INDEX public.queue_entries_ticket_per_day;
DROP INDEX public.queue_entries_ticket_per_day_legacy;
DROP TRIGGER queue_entries_service_day_trg ON public.queue_entries;
DROP FUNCTION public.set_queue_entry_service_day();
DROP FUNCTION app_rls.hospital_timezone(uuid);
ALTER TABLE public.queue_entries DROP COLUMN service_day;
CREATE UNIQUE INDEX "queue_entries_ticket_per_day"
  ON "queue_entries" ("ticket", (("enqueued_at" AT TIME ZONE 'UTC')::date))
  WHERE "deleted_at" IS NULL;

COMMIT;
