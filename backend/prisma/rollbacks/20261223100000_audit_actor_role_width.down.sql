-- Rollback of 20261223100000_audit_actor_role_width (#414).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Accounts whose role code is longer than 20 characters stop working again
-- afterwards, including any that have not been audited yet: check `roles.code`
-- first.
--
-- Refuses while the ledger holds a role code longer than 20 characters: the
-- ledger is append-only, so a stored code is never shortened to fit. Narrowing
-- rewrites every partition under ACCESS EXCLUSIVE, so run it in a quiet window.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.audit_events IN ACCESS EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.audit_events WHERE length(actor_role) > 20) THEN
    RAISE EXCEPTION 'audit_events.actor_role holds codes longer than 20 characters; narrowing would alter the ledger';
  END IF;
END
$guard$;

ALTER TABLE public.audit_events ALTER COLUMN actor_role TYPE varchar(20);

COMMIT;
