-- Clinical roots and their history are never hard-deleted by the application
-- (data-integrity audit 2026-11-28, WS4-H2; D-01).
--
-- The runtime role holds DELETE on every table, and the DELETE policies of
-- the clinical roots admit the row's own hospital (and, before
-- 20261205100000, the patient). One DELETE on medical_records, lab_orders,
-- prescriptions or appointments then CASCADEs away the record's version
-- history and timelines. No application path does this — every one of these
-- rows is retired with `deleted_at` / a status, never removed (grep of
-- `.delete(` / `.deleteMany(` / `DELETE FROM` in src/: none on these tables).
--
-- Design: one RESTRICTIVE DELETE policy per table with `USING (false)`.
--   * It is ANDed with every permissive policy, so no scope — hospital,
--     patient, platform, and `system` included — removes a row as a role
--     bound by RLS. It reads no context setting at all, so it holds whatever
--     a caller puts into its tenant context (it does not depend on the
--     signed-context work, and survives it unchanged).
--   * The table owner (migrations, the erasure / maintenance tooling an
--     operator runs as the owner) is not bound by RLS and is exempt, as are
--     FK referential actions, which PostgreSQL runs as the table owner — so
--     user erasure (users → … ON DELETE SET NULL) is unchanged.
--   * A blocked DELETE affects 0 rows rather than raising, the same contract
--     the existing `*_patient_no_delete` guards (20261205100000) have.
--   * Soft-delete (UPDATE … SET deleted_at) is untouched.
-- A REVOKE DELETE in the runtime template was considered and not used: it
-- would also have to be repeated on every re-provisioning, raises 42501
-- where the existing guard contract is "0 rows", and adds nothing for a role
-- RLS binds, since this policy cannot be satisfied by any context.
--
-- Purely additive; rollback is DROP POLICY <table>_no_hard_delete.

BEGIN;

DO $no_hard_delete$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    -- clinical roots
    'medical_records','lab_orders','lab_results','prescriptions','appointments',
    'hospital_medical_records','patients',
    -- their history
    'record_versions','appointment_events','lab_timeline_events',
    'prescription_history_entries','prescription_timeline_events','record_timeline_events']
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'public' AND c.relname = t AND c.relrowsecurity) THEN
      RAISE EXCEPTION 'clinical_hard_delete_guard: public.% has no Row-Level Security', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = format('public.%I', t)::regclass
                                             AND polname = t || '_no_hard_delete') THEN
      EXECUTE format('CREATE POLICY %I ON public.%I AS RESTRICTIVE FOR DELETE USING (false)',
                     t || '_no_hard_delete', t);
    END IF;
  END LOOP;
END
$no_hard_delete$;

COMMIT;
