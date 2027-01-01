-- Rollback of 20261231100300_notification_hospital (ADR-065).
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Seldom needed: an earlier build works with the migration installed, and the
-- older rollback files do not ask for this one.
--
-- Stop all traffic and jobs first. Changes no row. After it an account reads
-- every notice addressed to it again, those of a hospital it has left included,
-- as far as the application does not hide them. So it REFUSES while there is
-- such a notice. Either keep the migration, or have the privacy owner decide
-- what happens to those notices, do that, and run this again. An account that
-- is locked or suspended but still works there is no reason to refuse.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Before the check, so that nothing changes after it. All three at once, in
-- the order in which the jobs use them.
LOCK TABLE public.lab_orders, public.notifications, public.notification_deliveries IN ACCESS EXCLUSIVE MODE;

-- A role that Row-Level Security filters would count no row and pass.
SET LOCAL row_security = off;

DO $guard$
DECLARE
  n bigint;
BEGIN
  SELECT count(*) INTO n
    FROM (SELECT DISTINCT x.recipient_id, x.hospital_id FROM public.notifications x
           WHERE x.hospital_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM public.patients p WHERE p.id = x.patient_id AND p.user_id = x.recipient_id)) x
   WHERE NOT EXISTS (SELECT 1 FROM public.doctors s JOIN public.doctor_employments w ON w.doctor_id = s.id
                      WHERE s.user_id = x.recipient_id AND s.deleted_at IS NULL AND w.hospital_id = x.hospital_id AND w.ended_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.staff_members s JOIN public.hospital_staff_affiliations w ON w.staff_id = s.id
                      WHERE s.user_id = x.recipient_id AND s.deleted_at IS NULL AND w.hospital_id = x.hospital_id AND w.ended_at IS NULL)
     AND NOT EXISTS (SELECT 1 FROM public.hospital_role_assignments w
                      WHERE w.user_id = x.recipient_id AND w.hospital_id = x.hospital_id AND w.revoked_at IS NULL);
  IF n > 0 THEN
    RAISE EXCEPTION '% account(s) would be shown notices of a hospital where they do not work again', n
      USING ERRCODE = '55000';
  END IF;
END
$guard$;

DROP POLICY notification_deliveries_own_hospital ON public.notification_deliveries;
DROP POLICY notifications_own_hospital ON public.notifications;
DROP INDEX public.notifications_lab_order_idx;
DROP INDEX public.lab_orders_critical_idx;
COMMIT;
