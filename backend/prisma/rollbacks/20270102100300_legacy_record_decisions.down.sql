-- Rollback of 20270102100300_legacy_record_decisions.
--
-- NOT a migration: Prisma never reads this folder (see
-- docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- REFUSES once a person has decided about a row: who decided, and why, is kept
-- nowhere else. Export `legacy_record_decisions` first, and then empty it on
-- purpose. Rows that were given to a hospital stay with it.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;
DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.legacy_record_decisions;
  IF n > 0 THEN
    RAISE EXCEPTION '% decision(s) would be lost', n USING ERRCODE = '55000';
  END IF;
END
$guard$;
DROP FUNCTION app_rls_private.withdraw_legacy_conversation(text, text, text, text);
DROP FUNCTION app_rls_private.leave_legacy_record(text, text, text, text, text);
DROP FUNCTION app_rls_private.assign_legacy_record(text, text, uuid, text, text, text);
DROP VIEW app_rls_private.legacy_records;
DROP TABLE public.legacy_record_decisions;
DROP FUNCTION public.legacy_record_decisions_append_only();
COMMIT;
