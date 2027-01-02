-- prescription-text-inventory.sql (#483): how many existing prescriptions OF ONE
-- HOSPITAL have a dose or frequency text that a rule would refuse.
--
-- READ ONLY: one transaction that cannot write and is rolled back.
-- AGGREGATE COUNTS ONLY: it prints no patient, doctor, prescription, medicine,
-- dose or frequency text, and has no option that does.
--
-- Run by an authorised database owner or administrator, once per hospital, for
-- a hospital that they are authorised for:
--   psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 -v hospital=<public id> \
--     -f prisma/ops/prescription-text-inventory.sql
-- -v hospital=none counts the rows that no hospital owns. It does not guess an owner.
--
-- "Dose rule": the dose is the chosen strength. "Frequency rule": the frequency
-- is one the catalogue lists for the medicine. Both are meant for new
-- prescriptions; the counts say what applying them to existing ones would stop.
-- It compares text. It does not say whether a dose is safe or was intended.
\if :{?hospital}
\else
  DO $$ BEGIN RAISE EXCEPTION 'set the hospital: -v hospital=<public id>, or -v hospital=none'; END $$;
  \quit
\endif
\set QUIET on
BEGIN TRANSACTION READ ONLY;

-- Under Row-Level Security the counts would silently be too low.
DO $$ BEGIN
  IF row_security_active('public.prescriptions') OR row_security_active('public.hospitals') THEN
    RAISE EXCEPTION 'run this as a role that sees every row: Row-Level Security applies to %', current_user;
  END IF;
END $$;

SELECT :'hospital' = 'none' OR EXISTS (SELECT 1 FROM public.hospitals WHERE public_id = :'hospital') AS known \gset
\if :known
\else
  DO $$ BEGIN RAISE EXCEPTION 'unknown hospital: nothing was counted'; END $$;
  \quit
\endif

\echo 'Hospital:' :hospital
WITH rx AS (
  SELECT CASE WHEN p.status = 'draft' THEN 'draft'
              WHEN p.status IN ('active', 'pending-approval', 'dispensed') THEN 'in use'
              ELSE 'ended' END AS state,
         p.dosage IS DISTINCT FROM p.strength AS dose_refused,
         lower(regexp_replace(p.dosage, '\s', '', 'g')) = lower(regexp_replace(p.strength, '\s', '', 'g')) AS same_apart_from_spelling,
         NOT (p.frequency = ANY (m.frequencies)) AS frequency_refused
    FROM public.prescriptions p
    JOIN public.medications m ON m.id = p.medication_id
   WHERE p.deleted_at IS NULL
     AND p.hospital_id IS NOT DISTINCT FROM (SELECT h.id FROM public.hospitals h WHERE h.public_id = :'hospital')
)
SELECT s.state,
       count(rx.state) AS prescriptions,
       count(*) FILTER (WHERE dose_refused) AS dose_rule_would_refuse,
       count(*) FILTER (WHERE dose_refused AND same_apart_from_spelling) AS of_these_only_spacing_or_capitals,
       count(*) FILTER (WHERE frequency_refused) AS frequency_rule_would_refuse
  FROM (VALUES (1, 'draft'), (2, 'in use'), (3, 'ended')) AS s(position, state)
  LEFT JOIN rx ON rx.state = s.state
 GROUP BY s.position, s.state ORDER BY s.position;

ROLLBACK;
