-- A push token moves to the account that registers it last (WS-H; D-02).
--
-- The product rule (`AccountSecurityRepository.addTrustedDevice`): one
-- device holds a given push token, so a handset re-registered by another
-- account (it changed hands) stops receiving for whoever held the token
-- before, in the same transaction that gives it to the new row.
--
-- D-02 (20261128120000) made `trusted_devices` readable and writable only by
-- the account itself or `system`, so the app's `updateMany({ where: {
-- pushToken } })` now silently clears only the caller's own rows and the
-- previous holder keeps receiving the new holder's pushes.
--
-- The fix is one narrow SECURITY DEFINER function rather than a wider
-- policy: it clears the token wherever it is held and does nothing else. It
-- returns nothing (no row count, no ids), so it cannot be used to learn
-- whether a token, a device or another account exists, and it cannot read
-- or change any other column. It acts only for an authenticated account
-- under a verified context (otherwise it is a no-op): the user id is read once through the verified
-- getter `app_rls.current_user_id()` (20261128192000) at the start of the
-- call — the function is not used in any policy, so it needs no `_ctx`
-- twin and the catalog asserts of 20261128192000 are unaffected.
--
-- Rollback: DROP FUNCTION app_rls.release_push_token(text);

BEGIN;

CREATE OR REPLACE FUNCTION app_rls.release_push_token(p_token text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
DECLARE
  v_user uuid := app_rls.current_user_id();
BEGIN
  -- No verified account, no effect (fail closed without raising): with
  -- DATABASE_TENANT_CONTEXT off the app connects as the owner and its own
  -- unrestricted UPDATE already cleared the token; under the runtime role an
  -- unauthenticated or forged context must not reach other accounts' rows.
  IF v_user IS NULL OR p_token IS NULL OR p_token = '' THEN
    RETURN;
  END IF;
  UPDATE public.trusted_devices
     SET push_token = NULL
   WHERE push_token = p_token;
END
$fn$;

REVOKE ALL ON FUNCTION app_rls.release_push_token(text) FROM PUBLIC;

-- The roles that already execute app_rls.scope() (the runtime role), as
-- 20261128100000 / 20261128126000 do.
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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.release_push_token(text) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

COMMIT;
