-- Identity, login and account tables under Row-Level Security (D-02;
-- database security audit 2026-11-28 F-02). Classification and rationale:
-- docs/multi-hospital/IDENTITY_TABLE_PROTECTION.md.
--
-- Until now every table below had no RLS: the runtime role, with any tenant
-- context or none, could read every password hash, plant or revoke any
-- session, and promote any account to `admin`.
--
-- How the application reaches these tables (traced, and what the policies
-- admit — nothing more):
--
-- | path | context |
-- | --- | --- |
-- | login, refresh rotation, 2FA challenge / recovery code, password reset, email verification, registration, invitation accept / activate, admin bootstrap | `system` (`runAsSystem` in the auth services: they run before any caller is known and decide who the caller is) |
-- | access-token guard: session liveness / ownership | `self` with the verified token subject (own rows only) |
-- | `/me/*`, 2FA setup, step-up, own sessions, devices, settings | the request's context, which always carries `app.user_id` (own rows) |
-- | platform user administration, permission matrix, invitations, API keys | `platform` |
-- | hospital staffing (end an employment, revoke a staff member's sessions, bump their authz version) | `hospital`, for staff of that hospital only |
-- | permission resolution, tenant resolution, jobs | `system` (already) |
--
-- Policies read context through scalar sub-selects so the helper runs once
-- per statement (an InitPlan), not once per row. The owner role is exempt as
-- everywhere (no FORCE ROW LEVEL SECURITY), so migrations, seeds and
-- operator tooling are unaffected.
--
-- Rollback: DROP POLICY of the names created here, DISABLE ROW LEVEL
-- SECURITY on the tables enabled here, DROP the three functions and the
-- trigger, and ALTER the five trigger functions back to SECURITY INVOKER.

BEGIN;

-- ── Helpers ──────────────────────────────────────────────────────────────
-- SECURITY DEFINER: they read staffing and record tables the caller may not
-- see, and answer yes or no about one user id; they disclose no row.

-- Staff of a hospital, at any time: a doctor's employment, a staff
-- affiliation or an administrator assignment there, current or ended (a
-- record authored by a doctor who has since left still names them).
CREATE OR REPLACE FUNCTION app_rls.identity_staff_of_hospital(p_user uuid, p_hospital uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_hospital IS NOT NULL AND (
       EXISTS (SELECT 1 FROM public.doctors d
                 JOIN public.doctor_employments e ON e.doctor_id = d.id
                WHERE d.user_id = p_user AND e.hospital_id = p_hospital)
    OR EXISTS (SELECT 1 FROM public.staff_members s
                 JOIN public.hospital_staff_affiliations a ON a.staff_id = s.id
                WHERE s.user_id = p_user AND a.hospital_id = p_hospital)
    OR EXISTS (SELECT 1 FROM public.hospital_role_assignments r
                WHERE r.user_id = p_user AND r.hospital_id = p_hospital))
$fn$;

-- Whether the current context may see the account `p_user`:
--   system, platform  every account (platform administers accounts)
--   anyone signed in  themselves; Platform Administrators (they author
--                     announcements, policies and access decisions); the
--                     people they share a conversation with
--   hospital          its staff (any time), every doctor (the professional
--                     directory), its patients (a Hospital Medical
--                     Record there), the people on a controlled-access
--                     request toward it, and — for its own requests toward
--                     another hospital — that request's patient and decider
--   patient           staff of a hospital where the patient holds a record
--   no context        nobody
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
                                             WHERE p.id = r.patient_id AND p.user_id = p_user))))
         -- INTERIM (ADR-048): the account behind a live link code, while
         -- reception redeems it (see patient_account_link_codes below).
         OR EXISTS (SELECT 1 FROM public.patient_account_link_codes c
                     WHERE c.user_id = p_user AND c.used_at IS NULL AND c.expires_at > now())))
      OR (app_rls.scope() = 'patient' AND EXISTS (
            SELECT 1 FROM public.hospital_medical_records h
             WHERE h.patient_id = app_rls.current_patient_id()
               AND app_rls.identity_staff_of_hospital(p_user, h.hospital_id)))
  END
$fn$;

-- Whether the current context may administer the account `p_user` (revoke
-- its sessions, bump its authz version): system, platform, the account
-- itself, or a hospital for its own staff.
CREATE OR REPLACE FUNCTION app_rls.identity_user_manageable(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT CASE
    WHEN p_user IS NULL THEN false
    WHEN app_rls.scope() IN ('system', 'platform') THEN true
    WHEN app_rls.current_user_id() IS NULL THEN false
    WHEN p_user = app_rls.current_user_id() THEN true
    WHEN app_rls.scope() = 'hospital'
      THEN app_rls.identity_staff_of_hospital(p_user, app_rls.current_hospital_id())
    ELSE false
  END
$fn$;

REVOKE ALL ON FUNCTION app_rls.identity_staff_of_hospital(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_rls.identity_user_visible(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app_rls.identity_user_manageable(uuid) FROM PUBLIC;

-- Policies run with the caller's privileges: every role that can evaluate the
-- existing context helpers (the provisioned runtime role) needs these too.
-- prisma/roles/provision-runtime-role.sql grants them on fresh provisioning
-- (GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app_rls).
DO $grant_existing$
DECLARE g record; f text;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE'
       AND a.grantee <> 0
       AND a.grantee <> p.proowner
  LOOP
    FOREACH f IN ARRAY ARRAY[
      'app_rls.identity_staff_of_hospital(uuid, uuid)',
      'app_rls.identity_user_visible(uuid)',
      'app_rls.identity_user_manageable(uuid)']
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %s', f, g.role);
    END LOOP;
  END LOOP;
END
$grant_existing$;

-- ── Triggers that maintain identity rows on another table's behalf ───────
-- They were SECURITY INVOKER. Under RLS on `users` / `sessions` an invoker
-- would silently bump or revoke only the rows the caller can see — a stale
-- permission cache or a surviving session after a role change. They only
-- bump a monotonic version, revoke sessions, or check an invariant, so they
-- now run as the owner, with a pinned search_path (`public` is not writable
-- by the runtime role).
ALTER FUNCTION public.bump_authz_version_user_permissions() SECURITY DEFINER;
ALTER FUNCTION public.bump_authz_version_role_permissions() SECURITY DEFINER;
ALTER FUNCTION public.bump_authz_version_permission_code() SECURITY DEFINER;
ALTER FUNCTION public.users_role_change_revokes_sessions() SECURITY DEFINER SET search_path = pg_catalog, public;
ALTER FUNCTION public.platform_admin_grants_exclusive() SECURITY DEFINER SET search_path = pg_catalog, public;
ALTER FUNCTION public.platform_admin_grants_no_delete() SECURITY DEFINER SET search_path = pg_catalog, public;
REVOKE ALL ON FUNCTION public.bump_authz_version_user_permissions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bump_authz_version_role_permissions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bump_authz_version_permission_code() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.users_role_change_revokes_sessions() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_admin_grants_exclusive() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.platform_admin_grants_no_delete() FROM PUBLIC;

-- ── users (global identity) ──────────────────────────────────────────────
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

CREATE POLICY users_read ON public.users FOR SELECT USING (
     (SELECT app_rls.scope()) IN ('system', 'platform')
  OR id = (SELECT app_rls.current_user_id())
  OR app_rls.identity_user_visible(id));

-- Accounts are created by registration and invitation activation (system).
CREATE POLICY users_insert ON public.users FOR INSERT WITH CHECK ((SELECT app_rls.scope()) = 'system');

CREATE POLICY users_update ON public.users FOR UPDATE
  USING (
       (SELECT app_rls.scope()) IN ('system', 'platform')
    OR id = (SELECT app_rls.current_user_id())
    OR app_rls.identity_user_manageable(id))
  WITH CHECK (
       (SELECT app_rls.scope()) IN ('system', 'platform')
    OR id = (SELECT app_rls.current_user_id())
    OR app_rls.identity_user_manageable(id));

-- Accounts are deactivated, never deleted (DB §7); the one hard delete is
-- the bootstrap's abandoned-invitation cleanup (system).
CREATE POLICY users_delete ON public.users FOR DELETE USING ((SELECT app_rls.scope()) = 'system');

-- Row policies cannot see columns. Authorization-bearing columns change only
-- under `system` or `platform` (explicit administration); an account editing
-- itself keeps its profile fields; a hospital touching its staff member's row
-- may only bump the authz version. Applies to the RLS-bound runtime role only
-- (row_security_active is false for the owner, as for every policy).
CREATE OR REPLACE FUNCTION public.users_privileged_columns_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  v_scope text;
BEGIN
  IF NOT row_security_active('public.users'::regclass) THEN
    RETURN NEW;
  END IF;
  v_scope := app_rls.scope();
  IF v_scope IN ('system', 'platform') THEN
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.public_id IS DISTINCT FROM OLD.public_id
     OR NEW.role_id IS DISTINCT FROM OLD.role_id
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.deleted_at IS DISTINCT FROM OLD.deleted_at
     OR NEW.email IS DISTINCT FROM OLD.email
     OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
     OR NEW.terms_accepted_at IS DISTINCT FROM OLD.terms_accepted_at
     OR NEW.privacy_accepted_at IS DISTINCT FROM OLD.privacy_accepted_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'users: identity and authorization columns change only under system or platform administration'
      USING ERRCODE = '42501';
  END IF;
  IF OLD.id IS DISTINCT FROM app_rls.current_user_id() AND (
        NEW.first_name IS DISTINCT FROM OLD.first_name
     OR NEW.last_name IS DISTINCT FROM OLD.last_name
     OR NEW.display_name IS DISTINCT FROM OLD.display_name
     OR NEW.username IS DISTINCT FROM OLD.username
     OR NEW.phone IS DISTINCT FROM OLD.phone
     OR NEW.license_number IS DISTINCT FROM OLD.license_number
     OR NEW.two_factor_enabled IS DISTINCT FROM OLD.two_factor_enabled
     OR NEW.avatar_url IS DISTINCT FROM OLD.avatar_url) THEN
    RAISE EXCEPTION 'users: another account''s profile changes only under system or platform administration'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.users_privileged_columns_guard() FROM PUBLIC;

DROP TRIGGER IF EXISTS users_privileged_columns_guard ON public.users;
CREATE TRIGGER users_privileged_columns_guard
  BEFORE UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION public.users_privileged_columns_guard();

-- ── Security-sensitive per-account secrets ───────────────────────────────
-- The account's own rows, or system (the pre-authentication flows). Nobody
-- else — not platform, not a hospital — reads a password hash, a TOTP
-- secret, a token hash or a one-time code.
ALTER TABLE public.user_credentials ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_credentials_read ON public.user_credentials FOR SELECT USING (
  (SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id()));
CREATE POLICY user_credentials_update ON public.user_credentials FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id()))
  WITH CHECK ((SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id()));
CREATE POLICY user_credentials_insert ON public.user_credentials FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) = 'system');
CREATE POLICY user_credentials_delete ON public.user_credentials FOR DELETE
  USING ((SELECT app_rls.scope()) = 'system');

DO $own_secrets$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['verification_tokens', 'otp_codes', 'patient_account_link_codes', 'trusted_devices']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL '
      'USING ((SELECT app_rls.scope()) = ''system'' OR user_id = (SELECT app_rls.current_user_id())) '
      'WITH CHECK ((SELECT app_rls.scope()) = ''system'' OR user_id = (SELECT app_rls.current_user_id()))',
      t || '_owner', t);
  END LOOP;
END
$own_secrets$;

-- INTERIM (ADR-048 account linking). Reception redeems a patient's code under
-- its own `hospital` scope: PatientAccountLinkRepository.link() reads the
-- code by hash `FOR UPDATE`, reads the account's role and marks the code
-- used, in the same transaction as the record update. Until that read moves
-- behind a definer function (see the WS-B report, "changes needed"), a
-- hospital scope may read an UNEXPIRED code (15 minutes at most; the row it
-- just consumed must stay readable to the UPDATE), consume a live one, and
-- change nothing but `used_at`. Expired codes stay private to their account.
CREATE POLICY patient_account_link_codes_redeem_read ON public.patient_account_link_codes FOR SELECT USING (
  (SELECT app_rls.scope()) = 'hospital' AND expires_at > now());
CREATE POLICY patient_account_link_codes_redeem_update ON public.patient_account_link_codes FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'hospital' AND used_at IS NULL AND expires_at > now())
  WITH CHECK ((SELECT app_rls.scope()) = 'hospital' AND used_at IS NOT NULL);

CREATE OR REPLACE FUNCTION public.patient_account_link_codes_redeem_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF row_security_active('public.patient_account_link_codes'::regclass)
     AND app_rls.scope() IS DISTINCT FROM 'system'
     AND OLD.user_id IS DISTINCT FROM app_rls.current_user_id()
     AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
          OR NEW.code_hash IS DISTINCT FROM OLD.code_hash OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
          OR NEW.created_at IS DISTINCT FROM OLD.created_at) THEN
    RAISE EXCEPTION 'patient_account_link_codes: a redeeming hospital may only mark a code used'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.patient_account_link_codes_redeem_guard() FROM PUBLIC;
DROP TRIGGER IF EXISTS patient_account_link_codes_redeem_guard ON public.patient_account_link_codes;
CREATE TRIGGER patient_account_link_codes_redeem_guard
  BEFORE UPDATE ON public.patient_account_link_codes
  FOR EACH ROW EXECUTE FUNCTION public.patient_account_link_codes_redeem_guard();

-- Sessions: the account itself; platform administration (count and revoke an
-- account's sessions on a role or status change); a hospital for its own
-- staff (an ended employment revokes the doctor's sessions). Created by the
-- sign-in flows (system) or for oneself; deleted only by system retention.
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
CREATE POLICY sessions_read ON public.sessions FOR SELECT USING (
     (SELECT app_rls.scope()) IN ('system', 'platform')
  OR user_id = (SELECT app_rls.current_user_id())
  OR app_rls.identity_user_manageable(user_id));
CREATE POLICY sessions_insert ON public.sessions FOR INSERT WITH CHECK (
  (SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id()));
CREATE POLICY sessions_update ON public.sessions FOR UPDATE
  USING (
       (SELECT app_rls.scope()) IN ('system', 'platform')
    OR user_id = (SELECT app_rls.current_user_id())
    OR app_rls.identity_user_manageable(user_id))
  WITH CHECK (
       (SELECT app_rls.scope()) IN ('system', 'platform')
    OR user_id = (SELECT app_rls.current_user_id())
    OR app_rls.identity_user_manageable(user_id));
CREATE POLICY sessions_delete ON public.sessions FOR DELETE USING ((SELECT app_rls.scope()) = 'system');

-- ── User-owned preferences ───────────────────────────────────────────────
-- The account's own rows; system for the notification dispatcher and the
-- envelope re-encryption.
DO $own_prefs$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_settings', 'user_interface_preferences', 'notification_preferences',
                           'ai_user_settings', 'user_integrations']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL '
      'USING ((SELECT app_rls.scope()) = ''system'' OR user_id = (SELECT app_rls.current_user_id())) '
      'WITH CHECK ((SELECT app_rls.scope()) = ''system'' OR user_id = (SELECT app_rls.current_user_id()))',
      t || '_owner', t);
  END LOOP;
END
$own_prefs$;

-- ── Account history (append-only from the application's side) ───────────
-- Read by the account itself and by platform administration; written by the
-- flows that produce it; never rewritten except by system retention.
ALTER TABLE public.login_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY login_events_read ON public.login_events FOR SELECT USING (
  (SELECT app_rls.scope()) IN ('system', 'platform') OR user_id = (SELECT app_rls.current_user_id()));
CREATE POLICY login_events_insert ON public.login_events FOR INSERT WITH CHECK (
  (SELECT app_rls.scope()) = 'system' OR user_id = (SELECT app_rls.current_user_id()));
CREATE POLICY login_events_update ON public.login_events FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');
CREATE POLICY login_events_delete ON public.login_events FOR DELETE USING ((SELECT app_rls.scope()) = 'system');

ALTER TABLE public.user_activity_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_activity_log_read ON public.user_activity_log FOR SELECT USING (
  (SELECT app_rls.scope()) IN ('system', 'platform') OR user_id = (SELECT app_rls.current_user_id()));
-- Any signed-in context may append (an emergency override tells the target
-- hospital's administrators through their activity feed, from the
-- requester's own hospital scope); nobody may append without a context.
CREATE POLICY user_activity_log_insert ON public.user_activity_log FOR INSERT WITH CHECK (
  (SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
CREATE POLICY user_activity_log_update ON public.user_activity_log FOR UPDATE
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');
CREATE POLICY user_activity_log_delete ON public.user_activity_log FOR DELETE USING ((SELECT app_rls.scope()) = 'system');

-- ── Authorization model ──────────────────────────────────────────────────
-- Reference data every signed-in context resolves (a user row's `role` is a
-- required relation), never readable without a context. Changed by platform
-- administration; a hospital may create and populate its own custom roles.
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY roles_read ON public.roles FOR SELECT USING (
  (SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
CREATE POLICY roles_insert ON public.roles FOR INSERT WITH CHECK (
     (SELECT app_rls.scope()) IN ('system', 'platform')
  OR ((SELECT app_rls.scope()) = 'hospital' AND NOT is_system
      AND hospital_id = (SELECT app_rls.current_hospital_id())));
CREATE POLICY roles_update ON public.roles FOR UPDATE
  USING (
       (SELECT app_rls.scope()) IN ('system', 'platform')
    OR ((SELECT app_rls.scope()) = 'hospital' AND NOT is_system
        AND hospital_id = (SELECT app_rls.current_hospital_id())))
  WITH CHECK (
       (SELECT app_rls.scope()) IN ('system', 'platform')
    OR ((SELECT app_rls.scope()) = 'hospital' AND NOT is_system
        AND hospital_id = (SELECT app_rls.current_hospital_id())));
CREATE POLICY roles_delete ON public.roles FOR DELETE USING (
     (SELECT app_rls.scope()) IN ('system', 'platform')
  OR ((SELECT app_rls.scope()) = 'hospital' AND NOT is_system
      AND hospital_id = (SELECT app_rls.current_hospital_id())));

-- A hospital's custom role is one whose hospital_id is the context's.
CREATE OR REPLACE FUNCTION app_rls.identity_custom_role_of_current_hospital(p_role uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT app_rls.scope() = 'hospital' AND EXISTS (
    SELECT 1 FROM public.roles r
     WHERE r.id = p_role AND NOT r.is_system AND r.hospital_id = app_rls.current_hospital_id())
$fn$;
REVOKE ALL ON FUNCTION app_rls.identity_custom_role_of_current_hospital(uuid) FROM PUBLIC;
DO $grant_role_helper$
DECLARE g record;
BEGIN
  FOR g IN
    SELECT DISTINCT a.grantee::regrole::text AS role
      FROM pg_proc p
      CROSS JOIN LATERAL aclexplode(p.proacl) a
     WHERE p.oid = 'app_rls.scope()'::regprocedure
       AND a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.identity_custom_role_of_current_hospital(uuid) TO %s', g.role);
  END LOOP;
END
$grant_role_helper$;

ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY role_permissions_read ON public.role_permissions FOR SELECT USING (
  (SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
CREATE POLICY role_permissions_write ON public.role_permissions FOR INSERT WITH CHECK (
  (SELECT app_rls.scope()) IN ('system', 'platform') OR app_rls.identity_custom_role_of_current_hospital(role_id));
CREATE POLICY role_permissions_update ON public.role_permissions FOR UPDATE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform') OR app_rls.identity_custom_role_of_current_hospital(role_id))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform') OR app_rls.identity_custom_role_of_current_hospital(role_id));
CREATE POLICY role_permissions_delete ON public.role_permissions FOR DELETE USING (
  (SELECT app_rls.scope()) IN ('system', 'platform') OR app_rls.identity_custom_role_of_current_hospital(role_id));

-- The capability catalogue and the matrix revision: read by every context,
-- written by system (seed) and platform (the matrix editor).
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY permissions_read ON public.permissions FOR SELECT USING (
  (SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
CREATE POLICY permissions_write ON public.permissions FOR ALL
  USING ((SELECT app_rls.scope()) = 'system') WITH CHECK ((SELECT app_rls.scope()) = 'system');

ALTER TABLE public.permission_matrix_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY permission_matrix_state_read ON public.permission_matrix_state FOR SELECT USING (
  (SELECT app_rls.scope()) IS NOT NULL OR (SELECT app_rls.current_user_id()) IS NOT NULL);
CREATE POLICY permission_matrix_state_insert ON public.permission_matrix_state FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
CREATE POLICY permission_matrix_state_update ON public.permission_matrix_state FOR UPDATE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
CREATE POLICY permission_matrix_state_delete ON public.permission_matrix_state FOR DELETE
  USING ((SELECT app_rls.scope()) = 'system');

-- Per-account overrides: read by the account and by administration; written
-- by platform administration (and invitation activation, under system).
ALTER TABLE public.user_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY user_permissions_read ON public.user_permissions FOR SELECT USING (
  (SELECT app_rls.scope()) IN ('system', 'platform') OR user_id = (SELECT app_rls.current_user_id()));
CREATE POLICY user_permissions_write ON public.user_permissions FOR INSERT
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
CREATE POLICY user_permissions_update ON public.user_permissions FOR UPDATE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'))
  WITH CHECK ((SELECT app_rls.scope()) IN ('system', 'platform'));
CREATE POLICY user_permissions_delete ON public.user_permissions FOR DELETE
  USING ((SELECT app_rls.scope()) IN ('system', 'platform'));

-- ── Platform administration tables (security-sensitive internal) ────────
-- Invitations carry a token hash and the role an account will get; API keys
-- carry key hashes. Platform administration and system (invitation accept /
-- activate, bootstrap) only.
DO $platform_only$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['admin_invitations', 'api_keys']
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL '
      'USING ((SELECT app_rls.scope()) IN (''system'', ''platform'')) '
      'WITH CHECK ((SELECT app_rls.scope()) IN (''system'', ''platform''))',
      t || '_administration', t);
  END LOOP;
END
$platform_only$;

COMMIT;
