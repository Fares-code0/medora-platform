-- WS4-H1 — make the date CHECKs independent of the session TimeZone.
--
-- `timestamptz::date` and CURRENT_DATE are evaluated in the session's
-- TimeZone. `medical_records_follow_up_after_visit` therefore accepted a row
-- under UTC that the same server rejected under Europe/Bucharest, and a
-- pg_restore under a non-UTC session dropped the whole medical_records table
-- (COPY is all-or-nothing). The application already treats both dates as UTC
-- calendar dates:
--   * follow-up: record.service.ts compares `toISOString().slice(0, 10)`;
--   * date of birth: patient.schema.ts `pastDate` = `YYYY-MM-DDT00:00:00Z < now`.
-- The new CHECKs state exactly that, explicitly in UTC.
--
-- Grep of every migration for other session-TZ-dependent rules:
--   * queue_entries_ticket_per_day already uses (enqueued_at AT TIME ZONE 'UTC')::date — OK;
--   * audit partition helpers use date_trunc/to_char on `date` values (no timestamptz cast
--     in a CHECK or index) — out of scope, reported to WS-B;
--   * patients_date_of_birth_past (CURRENT_DATE) — fixed here like H1.
--
-- Each constraint is re-added NOT VALID (no table scan under ACCESS EXCLUSIVE)
-- and VALIDATEd (SHARE UPDATE EXCLUSIVE, in 20261205141100) only when a detection query finds no
-- violating row. If one exists the constraint is left NOT VALID — still
-- enforced for every new or updated row — and a NOTICE names the count; an
-- operator resolves the rows (query in the NOTICE) and validates by hand.
BEGIN;

ALTER TABLE public.medical_records
  DROP CONSTRAINT IF EXISTS medical_records_follow_up_after_visit;
ALTER TABLE public.medical_records
  ADD CONSTRAINT medical_records_follow_up_after_visit
  CHECK (follow_up_date IS NULL OR follow_up_date >= (visit_date AT TIME ZONE 'UTC')::date) NOT VALID;

ALTER TABLE public.patients
  DROP CONSTRAINT IF EXISTS patients_date_of_birth_past;
ALTER TABLE public.patients
  ADD CONSTRAINT patients_date_of_birth_past
  CHECK (date_of_birth <= (now() AT TIME ZONE 'UTC')::date) NOT VALID;

-- Validation runs in the next migration (20261205141100), in its own
-- transaction: re-adding the constraints takes ACCESS EXCLUSIVE, and holding
-- it through the detection scans and VALIDATE would block every read and
-- write of both tables for two full scans (independent review MEDIUM-1).

COMMIT;
