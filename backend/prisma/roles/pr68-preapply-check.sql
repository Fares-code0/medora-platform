-- ════════════════════════════════════════════════════════════════════════
-- R-14 duplicate preflight: run BEFORE migration
-- 20261126100000_patient_appointment_actions in every environment.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role, e.g.:
--
--   psql "<owner connection>" -v ON_ERROR_STOP=1 -f pr68-preapply-check.sql
--
-- (It has no role tokens: it reads one table and writes nothing.) It raises
-- when any published slot already has more than one live appointment, so psql
-- exits non-zero, and prints "PR-68 R-14 pre-apply check passed" otherwise.
-- A failure means STOP: do not run `db:deploy`, and do not edit the check to
-- pass. Resolve the duplicates with the clinical owner first.
--
-- Why it matters: that migration has NO BEGIN/COMMIT and Prisma does not wrap
-- it. If `appointments_one_live_booking_per_slot` fails on duplicate data, the
-- table and indexes created before it stay committed, and a retry fails on
-- CREATE TABLE. See docs/multi-hospital/DATABASE_ROLES.md §5 (PR-68 order).
--
-- The predicate below is the exact predicate of that index, copied from the
-- migration (`WHERE published_slot_id IS NOT NULL AND status <> ALL
-- (ARRAY['cancelled','completed','no-show'])`). "rescheduled" and every other
-- status that is not one of those three is a LIVE booking. The migration's
-- other unique index, appointments_id_hospital_key, cannot fail: `id` is the
-- primary key.

DO $pr68_check$
DECLARE
  found text;
BEGIN
  SELECT string_agg(published_slot_id::text || ' (' || n || ' live appointments)', ', ' ORDER BY published_slot_id)
    INTO found
    FROM (
      SELECT published_slot_id, count(*) AS n
        FROM public.appointments
       WHERE published_slot_id IS NOT NULL
         AND status NOT IN ('cancelled', 'completed', 'no-show')
       GROUP BY published_slot_id
      HAVING count(*) > 1
    ) d;
  IF found IS NOT NULL THEN
    RAISE EXCEPTION 'PR-68 R-14 check failed: published slots with more than one live appointment: %', found;
  END IF;

  RAISE NOTICE 'PR-68 R-14 pre-apply check passed';
END
$pr68_check$;
