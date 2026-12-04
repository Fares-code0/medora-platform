-- Audit ledger: trusted actor and timestamp (D-03; database security audit
-- 2026-11-28 F-06).
--
-- The ledger was already append-only for the runtime role (no UPDATE, DELETE
-- or TRUNCATE privilege; partitions owner-only). What it accepted on INSERT
-- was anything: another user's `actor_id`, any `actor_role`, a `session_id`
-- of someone else's session, an `occurred_at` twenty days in the past — with
-- no tenant context at all — and a hospital attribution backed by a grant or
-- information request that was never approved.
--
-- 1. BEFORE INSERT trigger `audit_events_trusted_attribution` (fires on every
--    partition, including ones created later). For the RLS-bound runtime role
--    outside `system` scope:
--      * `actor_id` must be the context user (`app.user_id`); with no user in
--        context it must be NULL. The application's unauthenticated events
--        (sign-in, refresh, recovery) run under `system` — they decide who the
--        caller is — so they are unaffected; system jobs and operator tools
--        likewise.
--      * `actor_role` is stamped from the actor's current role, so the
--        snapshot cannot be forged; NULL when there is no actor.
--      * `session_id`, when given, must be a session of the actor.
--      * `occurred_at` must be the server's time: within 2 minutes of
--        `statement_timestamp()` (application/database clock skew), else the
--        row is refused. It is not silently re-stamped, because a BEFORE ROW
--        trigger on a partition may not move a row to another partition, and a
--        re-stamp straddling a month boundary would then fail the insert
--        anyway. The writer (src/shared/audit/audit-row.ts) leaves the
--        timestamp to the column default unless a caller states one, and the
--        Prisma model declares that default `dbgenerated`, so the client no
--        longer fills it from the application clock. The default value
--        (`now()`, the transaction start) is always accepted.
--    `system` scope keeps full control (imports, back-dated system events).
--    The owner role is exempt, as for every policy (row_security_active).
--    SECURITY INVOKER on purpose: row_security_active() must be evaluated as
--    the caller; the two lookups go through definer helpers.
-- 2. Hospital attribution in hospital scope toward ANOTHER hospital now needs
--    a grant / information request of the caller toward it that is either
--      * one that was ever ACTIVE / APPROVED (`starts_at` / `share_expires_at`
--        set — kept after revocation or expiry, so the revocation itself and
--        the reads made while it was live are audited), or
--      * still PENDING (the request event itself), or
--      * changed in the last 10 minutes (the requester's own cancellation of
--        a pending request, the event written right after it).
--    A rejected, cancelled or never-activated request stops attributing ten
--    minutes after it ended; before, any row in any state counted forever.
--    The existing `app_rls.audit_attribution_allowed` is left untouched (WS-A
--    owns the app_rls context helpers); the policy now calls a successor.
--
-- Rollback: DROP TRIGGER audit_events_trusted_attribution ON audit_events;
-- recreate audit_events_append with app_rls.audit_attribution_allowed(hospital_id).

BEGIN;

CREATE OR REPLACE FUNCTION app_rls.audit_actor_role(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT r.code::text FROM public.users u JOIN public.roles r ON r.id = u.role_id WHERE u.id = p_user
$fn$;

CREATE OR REPLACE FUNCTION app_rls.audit_session_of(p_session uuid, p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_session IS NOT NULL AND p_user IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = p_session AND s.user_id = p_user)
$fn$;

CREATE OR REPLACE FUNCTION app_rls.audit_attribution_allowed_v2(p_hospital uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT CASE
    WHEN app_rls.scope() IN ('system', 'platform') THEN true
    WHEN p_hospital IS NULL THEN true
    WHEN app_rls.scope() = 'hospital' THEN
         p_hospital = app_rls.current_hospital_id()
      OR EXISTS (SELECT 1 FROM public.exceptional_access_grants g
                  WHERE g.requester_user_id = app_rls.current_user_id()
                    AND g.hospital_id = p_hospital
                    AND (g.starts_at IS NOT NULL
                         OR g.status = 'PENDING'
                         OR g.updated_at > now() - interval '10 minutes'))
      OR EXISTS (SELECT 1 FROM public.information_requests r
                  WHERE r.requester_user_id = app_rls.current_user_id()
                    AND r.target_hospital_id = p_hospital
                    AND (r.share_expires_at IS NOT NULL
                         OR r.status = 'PENDING'
                         OR r.updated_at > now() - interval '10 minutes'))
    WHEN app_rls.scope() = 'patient' THEN
      EXISTS (SELECT 1 FROM public.hospital_medical_records h
               WHERE h.patient_id = app_rls.current_patient_id() AND h.hospital_id = p_hospital)
    ELSE false
  END
$fn$;

REVOKE ALL ON FUNCTION app_rls.audit_actor_role(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_rls.audit_session_of(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_rls.audit_attribution_allowed_v2(uuid) FROM PUBLIC;

DO $grant_existing$
DECLARE g record; f text;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    FOREACH f IN ARRAY ARRAY['app_rls.audit_actor_role(uuid)', 'app_rls.audit_session_of(uuid, uuid)',
                             'app_rls.audit_attribution_allowed_v2(uuid)']
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', f, g.role);
    END LOOP;
  END LOOP;
END
$grant_existing$;

CREATE OR REPLACE FUNCTION public.audit_events_trusted_attribution() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  v_user uuid;
BEGIN
  IF NOT row_security_active('public.audit_events'::regclass) THEN
    RETURN NEW;
  END IF;
  IF app_rls.scope() IS NOT DISTINCT FROM 'system' THEN
    RETURN NEW;
  END IF;

  v_user := app_rls.current_user_id();
  IF NEW.actor_id IS DISTINCT FROM v_user THEN
    RAISE EXCEPTION 'audit_events: actor_id must be the acting user of this context'
      USING ERRCODE = '42501';
  END IF;

  NEW.actor_role := CASE WHEN v_user IS NULL THEN NULL ELSE app_rls.audit_actor_role(v_user) END;

  IF NEW.session_id IS NOT NULL AND NOT app_rls.audit_session_of(NEW.session_id, v_user) THEN
    RAISE EXCEPTION 'audit_events: session_id must be a session of the acting user'
      USING ERRCODE = '42501';
  END IF;

  -- The column default is the transaction's start (`now()`), always accepted.
  IF NEW.occurred_at IS DISTINCT FROM now()::timestamptz(3)
     AND (NEW.occurred_at < statement_timestamp() - interval '2 minutes'
          OR NEW.occurred_at > statement_timestamp() + interval '2 minutes') THEN
    RAISE EXCEPTION 'audit_events: occurred_at must be the server time'
      USING ERRCODE = '42501',
            DETAIL = format('occurred_at %s, server %s', NEW.occurred_at, statement_timestamp());
  END IF;

  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.audit_events_trusted_attribution() FROM PUBLIC;

DROP TRIGGER IF EXISTS audit_events_trusted_attribution ON public.audit_events;
CREATE TRIGGER audit_events_trusted_attribution
  BEFORE INSERT ON public.audit_events
  FOR EACH ROW EXECUTE FUNCTION public.audit_events_trusted_attribution();

DROP POLICY audit_events_append ON public.audit_events;
CREATE POLICY audit_events_append ON public.audit_events FOR INSERT
  WITH CHECK (app_rls.audit_attribution_allowed_v2(hospital_id));

COMMIT;
