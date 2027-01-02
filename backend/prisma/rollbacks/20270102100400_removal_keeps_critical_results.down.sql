-- Rollback of 20270102100400_removal_keeps_critical_results.
--
-- NOT a migration: Prisma never reads this folder (see
-- docs/multi-hospital/DATABASE_ROLES.md §5). No row is lost. Only while the
-- application refuses every removal: nothing else protects the result then.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TRIGGER hospital_medical_records_removal_guard ON public.hospital_medical_records;
DROP FUNCTION public.hospital_medical_records_removal_guard();
COMMIT;
