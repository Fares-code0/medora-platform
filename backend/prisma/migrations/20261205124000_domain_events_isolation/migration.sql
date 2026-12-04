-- domain_events (the transactional outbox): runtime access limited to what
-- the publisher and the relay need (D-09; RLS_DESIGN §9 open item #24).
--
-- Traced use:
--   * publish   PrismaOutbox.publish / publishWithin — INSERT … ON CONFLICT
--               DO NOTHING (`createMany skipDuplicates`), no RETURNING, from
--               request scopes (hospital, patient, platform, `self`) and jobs
--               (system: license-expiry).
--   * relay     NotificationDispatchService.drain — the claim UPDATE …
--               RETURNING, `recordFailure`, `pendingCount` — only from the
--               `notifications.dispatch` job, under `system`.
-- Nothing else reads the table.
--
-- 1. Requests may only append: no SELECT, UPDATE or DELETE outside system,
--    so a request (or SQL injected into one) cannot read another hospital's
--    pending payloads, replay, re-route or drop events.
-- 2. Hospital attribution: `hospital_id` (nullable since 20261124100000) was
--    never set by the publisher. A BEFORE INSERT trigger stamps a hospital
--    scope's own hospital when the writer leaves it NULL; the policy refuses
--    an event a hospital scope attributes to another hospital, and a patient
--    scope may attribute only to a hospital where it holds a record.
-- 3. Without any context nothing may be appended.
-- Payload trimming (no consumer reads drug names, test codes or the critical
-- flag) is in the application writer: src/shared/outbox/prisma-outbox.ts.
--
-- Rollback: DROP POLICY domain_events_*; DISABLE ROW LEVEL SECURITY;
-- DROP TRIGGER domain_events_stamp_hospital.

BEGIN;

CREATE OR REPLACE FUNCTION public.domain_events_stamp_hospital() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NEW.hospital_id IS NULL AND app_rls.scope() = 'hospital' THEN
    NEW.hospital_id := app_rls.current_hospital_id();
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.domain_events_stamp_hospital() FROM PUBLIC;

DROP TRIGGER IF EXISTS domain_events_stamp_hospital ON public.domain_events;
CREATE TRIGGER domain_events_stamp_hospital
  BEFORE INSERT ON public.domain_events
  FOR EACH ROW EXECUTE FUNCTION public.domain_events_stamp_hospital();

ALTER TABLE public.domain_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY domain_events_relay ON public.domain_events FOR SELECT
  USING ((SELECT app_rls.scope()) = 'system');

CREATE POLICY domain_events_publish ON public.domain_events FOR INSERT WITH CHECK (
  CASE (SELECT app_rls.scope())
    WHEN 'system'   THEN true
    WHEN 'platform' THEN true
    WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
    WHEN 'patient'  THEN hospital_id IS NULL OR EXISTS (
                           SELECT 1 FROM public.hospital_medical_records h
                            WHERE h.patient_id = (SELECT app_rls.current_patient_id())
                              AND h.hospital_id = domain_events.hospital_id)
    ELSE (SELECT app_rls.current_user_id()) IS NOT NULL AND hospital_id IS NULL
  END);

CREATE POLICY domain_events_relay_update ON public.domain_events FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');

CREATE POLICY domain_events_relay_delete ON public.domain_events FOR DELETE
  USING ((SELECT app_rls.scope()) = 'system');

COMMIT;
