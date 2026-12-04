-- Rollback of migration 20261204150000_appointment_events_one_patient_cancel (#174).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5). Remove the matching
-- `@@unique(..., map: "appointment_events_one_patient_cancel")` from
-- prisma/schema/07-scheduling.prisma in the same change, or `db:check` reports
-- a difference.
--
-- Drops the index only; it granted nothing and created no other object. It
-- reopens #174: two concurrent patient inserts, or one multi-row insert, can
-- again record more than one patient CANCEL event for an appointment (the RLS
-- policy of 20261204140000 still refuses a sequential second one).

BEGIN;

DROP INDEX public.appointment_events_one_patient_cancel;

COMMIT;
