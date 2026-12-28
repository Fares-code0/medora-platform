-- prescription-text-inventory.sql (#483): existing prescriptions whose dose or
-- frequency text a rule would refuse. READ ONLY: a transaction that is rolled
-- back. Prints counts per hospital; no patient, doctor or prescription.
--
--   psql "$OWNER_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f prescription-text-inventory.sql
--   ... -v detail=1     also lists the prescription references, for the hospital's follow-up
--
-- "Dose rule": the dose is the chosen strength. Applied to new prescriptions
-- only; the counts say what applying it to existing ones would stop.
-- "Frequency rule": the frequency is one of the medicine's in the catalogue.
-- In force since #486 when a prescription is created, signed and renewed.
--
-- It compares text. It does not say whether a dose is safe or was intended.
\if :{?detail}
\else
  \set detail 0
\endif
\set QUIET on
BEGIN TRANSACTION READ ONLY;

-- Under Row-Level Security the counts would silently be too low.
DO $$ BEGIN
  IF row_security_active('public.prescriptions') OR row_security_active('public.hospitals') THEN
    RAISE EXCEPTION 'run this as a role that sees every row: Row-Level Security applies to %', current_user;
  END IF;
END $$;

\echo '== 1. Prescriptions a rule would refuse, by hospital'
WITH rx AS (
  SELECT coalesce(h.public_id, '(no hospital: legacy row)') AS hospital,
         p.status::text = 'draft' AS is_draft,
         p.dosage IS DISTINCT FROM p.strength AS dose_differs,
         lower(regexp_replace(p.dosage, '\s', '', 'g')) = lower(regexp_replace(p.strength, '\s', '', 'g')) AS spelling_only,
         NOT (p.frequency = ANY (m.frequencies)) AS frequency_unlisted
    FROM public.prescriptions p
    JOIN public.medications m ON m.id = p.medication_id
    LEFT JOIN public.hospitals h ON h.id = p.hospital_id
   WHERE p.deleted_at IS NULL
)
SELECT hospital,
       count(*) AS prescriptions,
       count(*) FILTER (WHERE dose_differs AND is_draft) AS dose_drafts_not_signable,
       count(*) FILTER (WHERE dose_differs AND NOT is_draft) AS dose_not_renewable,
       count(*) FILTER (WHERE dose_differs AND spelling_only) AS of_these_only_spacing_or_capitals,
       count(*) FILTER (WHERE frequency_unlisted AND is_draft) AS frequency_drafts_blocked_today,
       count(*) FILTER (WHERE frequency_unlisted AND NOT is_draft) AS frequency_renewals_blocked_today
  FROM rx GROUP BY ROLLUP (hospital) ORDER BY hospital NULLS LAST;

\echo '== 2. By status and last change (which are still in use)'
SELECT p.status::text AS status, date_trunc('month', p.updated_at)::date AS last_changed, count(*) AS dose_differs
  FROM public.prescriptions p
 WHERE p.deleted_at IS NULL AND p.dosage IS DISTINCT FROM p.strength
 GROUP BY 1, 2 ORDER BY 1, 2;

\if :detail
\echo '== 3. References (identifies prescriptions: handle as patient data)'
SELECT p.public_id, p.status::text AS status, p.strength, p.dosage, p.frequency,
       p.dosage IS DISTINCT FROM p.strength AS dose_differs,
       NOT (p.frequency = ANY (m.frequencies)) AS frequency_unlisted
  FROM public.prescriptions p JOIN public.medications m ON m.id = p.medication_id
 WHERE p.deleted_at IS NULL
   AND (p.dosage IS DISTINCT FROM p.strength OR NOT (p.frequency = ANY (m.frequencies)))
 ORDER BY 1;
\endif

ROLLBACK;
