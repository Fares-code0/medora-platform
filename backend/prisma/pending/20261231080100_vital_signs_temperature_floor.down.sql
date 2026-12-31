-- Rollback of 20261231080100_vital_signs_temperature_floor and
-- 20261231080200_vital_signs_temperature_floor_validate.
--
-- NOT a migration: Prisma never reads this folder. To roll back, an operator
-- copies this file into a NEW migration (a later timestamp) and deploys it, or
-- runs it as the owner with `psql -v ON_ERROR_STOP=1` and then records the
-- change (see docs/multi-hospital/DATABASE_ROLES.md §5).
--
-- Refuses while a reading below 30 degrees C exists: a clinical measurement is
-- never altered or removed to make a rollback pass.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.patient_vital_signs IN ACCESS EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.patient_vital_signs WHERE temperature_c < 30) THEN
    RAISE EXCEPTION 'patient_vital_signs holds readings below 30 degrees C; the narrower range would refuse them';
  END IF;
END
$guard$;

ALTER TABLE public.patient_vital_signs
  DROP CONSTRAINT patient_vital_signs_temperature_range,
  ADD CONSTRAINT patient_vital_signs_temperature_range
  CHECK (temperature_c >= 30 AND temperature_c <= 45);

COMMIT;
