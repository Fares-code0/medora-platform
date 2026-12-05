-- D-11 (owner-approved) — a patient's primary doctor is per hospital.
-- EXPAND step of an expand-and-contract change; 20261205140100 is the CONTRACT.
--
-- Before: `patient_doctor_assignments_one_live_primary` allowed ONE live
-- primary per patient across ALL hospitals, so a patient registered at a
-- second hospital could never be given a primary doctor there.
--
-- After:
--   * `..._one_live_primary_per_hospital`: at most one live (revoked_at IS NULL)
--     primary per (patient, hospital) for attributed rows. Different hospitals
--     are independent; history (revoked rows) is unconstrained and preserved.
--   * `..._one_live_legacy_primary`: rows without a hospital (legacy, §2.12) keep
--     exactly the old rule among themselves — at most one live legacy primary per
--     patient. No hospital is guessed for them; they stay isolated under RLS.
--
-- The new rules are strictly weaker than the old global one, so no existing row
-- can violate them; the detection block below proves it anyway and aborts
-- rather than build a half-valid index.
--
-- Built in-transaction (SHARE lock, blocks writes to this table for the build
-- only). The table is small (one row per care relationship). For a very large
-- table, build each index with CREATE UNIQUE INDEX CONCURRENTLY in its own
-- migration instead (no transaction), then apply 20261205140100.
BEGIN;

DO $detect$
DECLARE dup_hospital bigint; dup_legacy bigint;
BEGIN
  SELECT count(*) INTO dup_hospital FROM (
    SELECT patient_id, hospital_id FROM public.patient_doctor_assignments
     WHERE role = 'primary' AND revoked_at IS NULL AND hospital_id IS NOT NULL
     GROUP BY 1, 2 HAVING count(*) > 1) d;
  SELECT count(*) INTO dup_legacy FROM (
    SELECT patient_id FROM public.patient_doctor_assignments
     WHERE role = 'primary' AND revoked_at IS NULL AND hospital_id IS NULL
     GROUP BY 1 HAVING count(*) > 1) d;
  RAISE NOTICE 'D-11 detection: % (patient, hospital) pairs and % legacy patients with >1 live primary', dup_hospital, dup_legacy;
  IF dup_hospital > 0 OR dup_legacy > 0 THEN
    RAISE EXCEPTION 'D-11: live duplicate primary assignments exist; resolve them (revoke all but one) before applying this migration';
  END IF;
END
$detect$;

CREATE UNIQUE INDEX IF NOT EXISTS patient_doctor_assignments_one_live_primary_per_hospital
  ON public.patient_doctor_assignments (patient_id, hospital_id)
  WHERE role = 'primary' AND revoked_at IS NULL AND hospital_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS patient_doctor_assignments_one_live_legacy_primary
  ON public.patient_doctor_assignments (patient_id)
  WHERE role = 'primary' AND revoked_at IS NULL AND hospital_id IS NULL;

COMMIT;
