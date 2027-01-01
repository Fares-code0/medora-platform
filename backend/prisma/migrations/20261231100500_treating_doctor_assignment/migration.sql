-- migration-risk: reviewed
-- risk: replaces one unique index on patient_doctor_assignments by two weaker ones and adds three restrictive policies and a trigger; changes no row, and no existing row can violate the new indexes. After it only a Hospital Admin, a registration or a job writes the table, so the application must be the version that ends assignments that way
-- lock-impact: ACCESS EXCLUSIVE on patient_doctor_assignments for the whole file, two index builds included: nobody reads it meanwhile (lock_timeout 5 s)
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with rows, rollback (clean and refused) and re-apply (test/hospital-isolation-migrations.e2e-spec.ts)
--
-- A doctor's place in a patient's care team belongs to one hospital (ADR-065, D-065-05).
--
-- 1. One live assignment per patient, doctor and hospital. It was one per
--    patient and doctor for all hospitals, so a live row at one hospital made
--    another refuse the same doctor, and told it that the row exists. Rows
--    without a hospital keep the old rule among themselves.
--
-- 2. Who writes the rows. The policies compared the hospital only, so anybody
--    signed in at a hospital could have written one. Now it is the Hospital
--    Admin of that hospital, for an additional doctor: they add one who works
--    there, in their own name, and end a live one, and can neither change an
--    ended row nor bring it back. The registering doctor still writes their
--    own primary assignment, for the patient whom the same transaction
--    registers. Ending everything because a patient was removed or a job ended
--    runs as `system`. Nobody else deletes.
--
-- 3. Ending is all that a caller can do to a row: a policy does not see the
--    old values, so a trigger refuses a change of any other column.
--
-- Rollback: prisma/rollbacks/20261231100500_treating_doctor_assignment.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- At once: a weaker lock raised later can deadlock with a writer.
LOCK TABLE public.patient_doctor_assignments IN ACCESS EXCLUSIVE MODE;

CREATE UNIQUE INDEX patient_doctor_assignments_one_live_per_hospital
  ON public.patient_doctor_assignments (patient_id, doctor_id, hospital_id)
  WHERE revoked_at IS NULL AND hospital_id IS NOT NULL;
CREATE UNIQUE INDEX patient_doctor_assignments_one_live_legacy_pair
  ON public.patient_doctor_assignments (patient_id, doctor_id)
  WHERE revoked_at IS NULL AND hospital_id IS NULL;
DROP INDEX public.patient_doctor_assignments_one_live_per_pair;

CREATE POLICY patient_doctor_assignments_who_assigns ON public.patient_doctor_assignments AS RESTRICTIVE
  FOR INSERT WITH CHECK (
    (SELECT app_rls.scope()) = 'system'
    OR (role = 'consulting' AND revoked_at IS NULL
        AND granted_by = (SELECT app_rls.current_user_id())
        AND app_rls.is_active_hospital_admin((SELECT app_rls.current_user_id()), hospital_id)
        AND EXISTS (SELECT 1 FROM public.doctor_employments e
                     WHERE e.id = doctor_employment_id AND e.ended_at IS NULL))
    OR (role = 'primary'
        AND app_rls.own_doctor_ctx((SELECT app_rls.current_user_id()), doctor_id)
        AND EXISTS (SELECT 1 FROM public.patients p
                     WHERE p.id = patient_id AND p.public_id = (SELECT app_rls.registering_patient()))));

CREATE POLICY patient_doctor_assignments_who_ends ON public.patient_doctor_assignments AS RESTRICTIVE
  FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system'
         OR (role = 'consulting' AND revoked_at IS NULL
             AND app_rls.is_active_hospital_admin((SELECT app_rls.current_user_id()), hospital_id)))
  WITH CHECK ((SELECT app_rls.scope()) = 'system'
         OR (role = 'consulting' AND revoked_at IS NOT NULL
             AND app_rls.is_active_hospital_admin((SELECT app_rls.current_user_id()), hospital_id)));

CREATE POLICY patient_doctor_assignments_who_deletes ON public.patient_doctor_assignments AS RESTRICTIVE
  FOR DELETE USING ((SELECT app_rls.scope()) = 'system');

CREATE FUNCTION app_rls.assignment_only_ends() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- As the other guards: not for the owner, whom no policy binds either.
  IF row_security_active(TG_RELID) AND app_rls.scope() IS DISTINCT FROM 'system'
     AND to_jsonb(NEW) - 'revoked_at' IS DISTINCT FROM to_jsonb(OLD) - 'revoked_at' THEN
    RAISE EXCEPTION 'an assignment can be ended and not changed' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION app_rls.assignment_only_ends() FROM PUBLIC;
CREATE TRIGGER patient_doctor_assignments_only_ends
  BEFORE UPDATE ON public.patient_doctor_assignments
  FOR EACH ROW EXECUTE FUNCTION app_rls.assignment_only_ends();

COMMIT;
