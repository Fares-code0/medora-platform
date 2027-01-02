-- After the migrations 20261231100000 to 20261231100200 and 20270102100300: what
-- became of every older chronic condition, emergency contact, conversation
-- between colleagues and medical note, and which of them still have no hospital
-- and are therefore shown to none.
--
--   psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f backend/prisma/ops/rows-without-hospital.sql
--
-- As the owner. Reads only; prints ids and numbers, no names and no text. Ends
-- with an error (psql exit status 3) while a row waits for a decision. How to
-- decide, and what each state means: docs/multi-hospital/LEGACY_RECORDS.md.
\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;
-- A role that Row-Level Security filters would find nothing: refuse instead.
SET LOCAL row_security = off;

-- The account: every row once, so the numbers add up to the rows there are.
SELECT source, state, count(*) AS rows FROM app_rls_private.legacy_records GROUP BY source, state ORDER BY source, state;

-- The rows somebody has to decide about.
SELECT source, row_key, patient_id, written_by, created_at
  FROM app_rls_private.legacy_records WHERE state = 'waiting' ORDER BY source, created_at, row_key;

-- For information only: a care assignment still open although the employment it
-- was made under has ended. The application passes over them; one that is
-- assigned again is ended first.
SELECT count(*) AS open_assignments_of_ended_employments
  FROM public.patient_doctor_assignments a JOIN public.doctor_employments e ON e.id = a.doctor_employment_id
 WHERE a.revoked_at IS NULL AND e.ended_at IS NOT NULL;

DO $check$
DECLARE
  waiting text;
BEGIN
  SELECT string_agg(format('%s %s', n, replace(source, '_', ' ')), ', ' ORDER BY source) INTO waiting
    FROM (SELECT source, count(*) AS n FROM app_rls_private.legacy_records WHERE state = 'waiting' GROUP BY source) s;
  IF waiting IS NOT NULL THEN
    RAISE EXCEPTION 'rows without a hospital, shown to none: %', waiting USING ERRCODE = '55000';
  END IF;
  RAISE NOTICE 'every older row has its hospital or a decision';
END
$check$;
COMMIT;
