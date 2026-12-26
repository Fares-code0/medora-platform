-- Rollback of 20261223100000_audit_actor_role_width (#414).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Refuses while a role code longer than 20 characters exists:
--  - in the ledger, which is append-only: a stored code is never shortened;
--  - in `roles`: its holders could no longer be audited, so their audited
--    requests would fail again. Give those roles a shorter code first, and
--    create none longer than 20 afterwards.
-- Narrowing rewrites every partition under ACCESS EXCLUSIVE, so run it in a
-- quiet window.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.audit_events IN ACCESS EXCLUSIVE MODE;
-- No role may be created or renamed between the check and the commit.
LOCK TABLE public.roles IN SHARE MODE;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.audit_events WHERE length(actor_role) > 20) THEN
    RAISE EXCEPTION 'audit_events.actor_role holds codes longer than 20 characters; narrowing would alter the ledger';
  END IF;
  IF EXISTS (SELECT 1 FROM public.roles WHERE length(code) > 20) THEN
    RAISE EXCEPTION 'roles.code holds codes longer than 20 characters; their holders could no longer be audited';
  END IF;
END
$guard$;

ALTER TABLE public.audit_events ALTER COLUMN actor_role TYPE varchar(20);

COMMIT;
