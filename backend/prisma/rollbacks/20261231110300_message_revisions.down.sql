-- Rollback of 20261231110300_message_revisions.
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- The previous release does not use the table, so the application can be rolled
-- back without this script. It REFUSES while an earlier text of a message is
-- stored: dropping the table would lose the history of that message.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.message_revisions IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n FROM public.message_revisions;
  IF n > 0 THEN
    RAISE EXCEPTION 'message_revisions holds % earlier text(s) of messages; dropping it would lose them', n
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP TABLE public.message_revisions;

UPDATE public.retention_policies
   SET data_location = replace(data_location, 'message_revisions, ', '')
 WHERE category = 'messages';

COMMIT;
