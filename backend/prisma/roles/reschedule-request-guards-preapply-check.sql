-- ════════════════════════════════════════════════════════════════════════
-- Pre-apply check: run BEFORE migration
-- 20261208110000_reschedule_request_patient_guards (#86) in every environment.
-- ════════════════════════════════════════════════════════════════════════
--
-- Read-only. Run as the owner/migration role:
--
--   psql "<owner connection>" -v ON_ERROR_STOP=1 \
--     -f prisma/roles/reschedule-request-guards-preapply-check.sql
--
-- Raises (psql exits non-zero) if the migration's preconditions fail: the
-- table and the insert policy must exist, and neither guard may exist yet.
-- It then REPORTS (never fails on) how many rows were written under the loose
-- policies and look forged, so an operator can review them; the migration
-- does not rewrite data. The guards constrain future writes only.
--   * the figures below are the rows the old policy let a patient forge:
--       - pending rows carrying decided_by or decision_reason;
--       - approved / rejected rows with no decided_by (a staff decision always
--         records its decider; a null here may also be an erased user, so this
--         is informational);
--       - withdrawn rows carrying decided_by or a reason;
--       - superseded rows whose reason is neither NULL nor 'expired'.

DO $reschedule_guards_check$
DECLARE
  n bigint;
BEGIN
  IF to_regclass('public.appointment_reschedule_requests') IS NULL THEN
    RAISE EXCEPTION 'appointment_reschedule_requests does not exist' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.appointment_reschedule_requests'::regclass
                  AND polname = 'appointment_reschedule_requests_insert') THEN
    RAISE EXCEPTION 'appointment_reschedule_requests_insert is missing' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.appointment_reschedule_requests'::regclass
              AND tgname IN ('appointment_reschedule_requests_a_patient_guard',
                             'appointment_reschedule_requests_b_transition_guard'))
     OR to_regprocedure('app_rls.appointment_reschedule_requests_patient_guard()') IS NOT NULL
     OR to_regprocedure('app_rls.appointment_reschedule_requests_transition_guard()') IS NOT NULL THEN
    RAISE EXCEPTION 'the reschedule-request guards already exist' USING ERRCODE = '55000';
  END IF;

  SELECT count(*) INTO n FROM public.appointment_reschedule_requests
   WHERE status = 'pending' AND (decided_by IS NOT NULL OR decision_reason IS NOT NULL);
  RAISE NOTICE 'pending requests carrying decided_by / decision_reason: %', n;
  SELECT count(*) INTO n FROM public.appointment_reschedule_requests
   WHERE status IN ('approved', 'rejected') AND decided_by IS NULL;
  RAISE NOTICE 'approved / rejected requests with no decider (informational): %', n;
  SELECT count(*) INTO n FROM public.appointment_reschedule_requests
   WHERE status = 'withdrawn' AND (decided_by IS NOT NULL OR decision_reason IS NOT NULL);
  RAISE NOTICE 'withdrawn requests carrying a decider or reason: %', n;
  SELECT count(*) INTO n FROM public.appointment_reschedule_requests
   WHERE status = 'superseded' AND (decided_by IS NOT NULL OR decision_reason IS DISTINCT FROM 'expired' AND decision_reason IS NOT NULL);
  RAISE NOTICE 'superseded requests with a decider or a reason other than expired: %', n;

  RAISE NOTICE 'reschedule-request guards pre-apply checks passed';
END
$reschedule_guards_check$;
