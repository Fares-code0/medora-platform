-- ADR-048 account linking without exposing link codes (follow-up to
-- 20261205120000_identity_table_protection, D-02).
--
-- 20261205120000 had to let ANY hospital scope read every unexpired
-- `patient_account_link_codes` row (and the account behind a live one, via
-- `identity_user_visible`) for up to 15 minutes, because reception redeems a
-- code by hash inside its own transaction. The hashes are bare SHA-256 of a
-- short code, so a reader could brute-force live codes and link an account
-- to the wrong record. Redemption now goes through two narrow SECURITY
-- DEFINER functions, and the interim read/update policies and the live-code
-- clause of `identity_user_visible` are removed:
--
--   app_rls.lock_patient_link_code(code_hash)  → the code's id, account,
--       account role, expiry and use, locked FOR UPDATE for the caller's
--       transaction. Nothing for an unknown, used or expired code.
--   app_rls.consume_patient_link_code(code_id, now) → marks a still-live,
--       unused code used; false otherwise.
--
-- Both refuse (42501) outside a `hospital` scope with an acting user — the
-- only caller is reception's link flow. A hospital scope can no longer list,
-- read or enumerate codes. The redeem guard trigger is kept (it still
-- restricts any non-owner UPDATE to `used_at`).
BEGIN;

-- The one exemption: a session whose login role is (a member of) the owner
-- of the link-code table. That connection is RLS-exempt and can already
-- read and update the table directly, so the functions give it nothing new;
-- it is how the application runs when DATABASE_TENANT_CONTEXT is off (the
-- owner connection, no context set). `session_user`, not `current_user`:
-- inside SECURITY DEFINER current_user is always the owner. The runtime role
-- is never a member of the owner (src/shared/database/runtime-role.check.ts
-- refuses to boot otherwise), so it is still refused outside a hospital scope.
CREATE OR REPLACE FUNCTION app_rls_private.link_code_session_is_owner() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT pg_has_role(session_user,
                     (SELECT c.relowner FROM pg_class c WHERE c.oid = 'public.patient_account_link_codes'::regclass),
                     'MEMBER')
$fn$;
REVOKE ALL ON FUNCTION app_rls_private.link_code_session_is_owner() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app_rls.lock_patient_link_code(p_code_hash text)
RETURNS TABLE (code_id uuid, user_id uuid, role_code text, expires_at timestamptz, used_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
BEGIN
  IF (app_rls.scope() IS DISTINCT FROM 'hospital' OR app_rls.current_user_id() IS NULL)
     AND NOT app_rls_private.link_code_session_is_owner() THEN
    RAISE EXCEPTION 'a link code is redeemed only by a hospital user' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT c.id, c.user_id, r.code::text, c.expires_at, c.used_at
      FROM public.patient_account_link_codes c
      LEFT JOIN public.users u ON u.id = c.user_id AND u.deleted_at IS NULL
      LEFT JOIN public.roles r ON r.id = u.role_id
     WHERE c.code_hash = p_code_hash
       -- Only a live, unused code answers: a used or expired one returns
       -- nothing, so guessing codes online learns no account (review LOW).
       AND c.used_at IS NULL
       AND c.expires_at > statement_timestamp()
       FOR UPDATE OF c;
END
$fn$;

CREATE OR REPLACE FUNCTION app_rls.consume_patient_link_code(p_code_id uuid, p_now timestamptz)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE n integer;
BEGIN
  IF (app_rls.scope() IS DISTINCT FROM 'hospital' OR app_rls.current_user_id() IS NULL)
     AND NOT app_rls_private.link_code_session_is_owner() THEN
    RAISE EXCEPTION 'a link code is redeemed only by a hospital user' USING ERRCODE = '42501';
  END IF;
  UPDATE public.patient_account_link_codes
     SET used_at = p_now
   WHERE id = p_code_id AND used_at IS NULL AND expires_at > p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$fn$;

REVOKE ALL ON FUNCTION app_rls.lock_patient_link_code(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_rls.consume_patient_link_code(uuid, timestamptz) FROM PUBLIC;

-- The runtime role (every role that can evaluate the context helpers) calls them.
DO $grant_existing$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.lock_patient_link_code(text) TO %s', g.role);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.consume_patient_link_code(uuid, timestamptz) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

DROP POLICY IF EXISTS patient_account_link_codes_redeem_read ON public.patient_account_link_codes;
DROP POLICY IF EXISTS patient_account_link_codes_redeem_update ON public.patient_account_link_codes;

-- identity_user_visible, exactly as 20261205120000 defined it, minus the
-- INTERIM live-link-code clause.
CREATE OR REPLACE FUNCTION app_rls.identity_user_visible(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT CASE
    WHEN p_user IS NULL THEN false
    WHEN app_rls.scope() IN ('system', 'platform') THEN true
    WHEN app_rls.current_user_id() IS NULL THEN false
    ELSE
         p_user = app_rls.current_user_id()
      OR EXISTS (SELECT 1 FROM public.platform_admin_grants g WHERE g.user_id = p_user)
      OR EXISTS (SELECT 1 FROM public.conversation_participants mine
                   JOIN public.conversation_participants theirs ON theirs.conversation_id = mine.conversation_id
                  WHERE mine.user_id = app_rls.current_user_id() AND theirs.user_id = p_user)
      OR (app_rls.scope() = 'hospital' AND (
            app_rls.identity_staff_of_hospital(p_user, app_rls.current_hospital_id())
         -- the professional directory: a Hospital Admin employs a doctor who
         -- is not (yet) its staff, and `doctors` itself is a global directory
         OR EXISTS (SELECT 1 FROM public.doctors d WHERE d.user_id = p_user)
         OR EXISTS (SELECT 1 FROM public.patients p
                      JOIN public.hospital_medical_records h ON h.patient_id = p.id
                     WHERE p.user_id = p_user AND h.hospital_id = app_rls.current_hospital_id())
         OR EXISTS (SELECT 1 FROM public.exceptional_access_grants g
                     WHERE (g.hospital_id = app_rls.current_hospital_id()
                            AND p_user IN (g.requester_user_id, g.approver_user_id, g.reviewed_by, g.revoked_by))
                        OR (g.requester_user_id = app_rls.current_user_id()
                            AND (p_user IN (g.approver_user_id, g.reviewed_by, g.revoked_by)
                                 OR EXISTS (SELECT 1 FROM public.patients p
                                             WHERE p.id = g.patient_id AND p.user_id = p_user))))
         OR EXISTS (SELECT 1 FROM public.information_requests r
                     WHERE (r.target_hospital_id = app_rls.current_hospital_id()
                            AND p_user IN (r.requester_user_id, r.decided_by))
                        OR (r.requester_user_id = app_rls.current_user_id()
                            AND (p_user = r.decided_by
                                 OR EXISTS (SELECT 1 FROM public.patients p
                                             WHERE p.id = r.patient_id AND p.user_id = p_user))))))
      OR (app_rls.scope() = 'patient' AND EXISTS (
            SELECT 1 FROM public.hospital_medical_records h
             WHERE h.patient_id = app_rls.current_patient_id()
               AND app_rls.identity_staff_of_hospital(p_user, h.hospital_id)))
  END
$fn$;

COMMIT;
