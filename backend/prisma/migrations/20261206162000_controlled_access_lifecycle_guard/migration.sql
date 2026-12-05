-- ADR-059 (owner decision 3, Break-Glass): the database enforces the grant
-- and information-request lifecycle, so no runtime-role write can create,
-- widen, extend (renew), re-attribute or erase controlled access.
--
-- The gap: `exceptional_access_grants_tenant` / `information_requests_tenant`
-- are FOR ALL policies that let the requester (and the target hospital's
-- context) INSERT and UPDATE their rows freely. Only CHECK constraints stood
-- behind the API's rules, so a runtime-role statement could, e.g., insert an
-- ACTIVE EXCEPTIONAL grant naming any other user as approver, push
-- `expires_at` forward (an unapproved renewal), add categories after
-- approval, turn a PENDING request into an EMERGENCY one, rewrite the
-- requester/patient/hospital, insert a grant attributed to another user,
-- clear a revocation or a review, or DELETE the evidence.
--
-- Every rule below is what the API already does (ControlledAccessService,
-- ControlledAccessRepository, hospital-staffing revocation); the database now
-- refuses anything else. RESTRICTIVE only — no path the application uses is
-- removed, and no policy value (roles, categories, durations, approvals) is
-- decided here.
--
-- Scope: roles that Row-Level Security binds (`row_security_active`, as in
-- 20261205194000). The table owner (migrations, seeds, operator tooling,
-- test fixtures) is exempt, exactly as it is exempt from RLS.
--
-- exceptional_access_grants
--   INSERT  status PENDING, or ACTIVE only for an EMERGENCY that requires no
--           approval (OD-04: "without waiting for approval"); never REJECTED /
--           REVOKED / EXPIRED. No decision, revocation or review fields. An
--           ACTIVE window never exceeds `duration_minutes`. The requester is
--           the signed context user (attribution) unless scope = system.
--   UPDATE  identity of the grant is immutable (kind, requester, hospital,
--           patient, record, reason, requires_approval, duration,
--           reauthenticated_at, created_at). `categories` may only narrow.
--           Status: PENDING → ACTIVE | REJECTED | REVOKED; ACTIVE → REVOKED |
--           EXPIRED; REJECTED / REVOKED / EXPIRED are final. Approval/rejection
--           only from PENDING, by the signed context user, who must hold an
--           active Hospital Admin assignment at the grant's hospital (ADR-047
--           §5), and an approved window ≤ duration_minutes. Once set,
--           starts_at, approver, decided_at and decision_note never change and
--           expires_at never moves later (no renewal) nor becomes NULL.
--           A revocation is set once, with status REVOKED, by the signed user
--           who is the requester or the hospital's admin. A review is set once,
--           on an EMERGENCY grant, by the hospital's admin (not the requester —
--           already a CHECK), and is then final.
--   DELETE  refused (the rows are the evidence of access).
-- information_requests
--   INSERT  PENDING only, nothing decided, requester = signed user unless system.
--   UPDATE  identity immutable (requester, both hospitals, patient, record,
--           requested_items, reason, created_at). PENDING → APPROVED | REJECTED
--           | REVOKED; APPROVED → REVOKED | EXPIRED; others final. Decision by
--           the signed user holding an active Hospital Admin assignment at the
--           target hospital, set once. Once approved, approved_items only
--           narrow and share_expires_at never moves later nor becomes NULL.
--           revoked_at is set once, with status REVOKED.
--   DELETE  refused.
--
-- These triggers read the tenant context, so each table also gets
-- 20261205194000's `a0_require_verified_tenant_context` guard (fires first).
BEGIN;

-- Active Hospital Admin assignment of a user at a hospital. SECURITY DEFINER:
-- read from a trigger running as the runtime role, whose own RLS view of
-- roles / assignments must not decide it.
CREATE OR REPLACE FUNCTION app_rls.is_active_hospital_admin(p_user uuid, p_hospital uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_hospital IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.hospital_role_assignments a
      JOIN public.roles r ON r.id = a.role_id
     WHERE a.user_id = p_user AND a.hospital_id = p_hospital AND a.revoked_at IS NULL AND r.code = 'admin')
$fn$;
REVOKE ALL ON FUNCTION app_rls.is_active_hospital_admin(uuid, uuid) FROM PUBLIC;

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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.is_active_hospital_admin(uuid, uuid) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

-- ── exceptional_access_grants ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.exceptional_access_grants_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  is_system boolean;
  actor uuid;
BEGIN
  IF NOT row_security_active(TG_RELID) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'exceptional_access_grants: a grant is never deleted' USING ERRCODE = '42501';
  END IF;
  is_system := app_rls.scope() IS NOT DISTINCT FROM 'system';
  actor := app_rls.current_user_id();

  IF TG_OP = 'INSERT' THEN
    IF NOT is_system AND NEW.requester_user_id IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'exceptional_access_grants: the requester must be the acting user' USING ERRCODE = '42501';
    END IF;
    IF NEW.approver_user_id IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL
       OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL
       OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.review_outcome IS NOT NULL
       OR NEW.review_note IS NOT NULL THEN
      RAISE EXCEPTION 'exceptional_access_grants: a new grant carries no decision, revocation or review'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.status = 'PENDING' THEN
      IF NEW.starts_at IS NOT NULL OR NEW.expires_at IS NOT NULL THEN
        RAISE EXCEPTION 'exceptional_access_grants: a pending grant has no window' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.status = 'ACTIVE' THEN
      IF NEW.kind <> 'EMERGENCY' OR NEW.requires_approval THEN
        RAISE EXCEPTION 'exceptional_access_grants: only an Emergency Override starts ACTIVE; Exceptional Access waits for approval'
          USING ERRCODE = '23514';
      END IF;
      IF NEW.expires_at > NEW.starts_at + make_interval(mins => NEW.duration_minutes) THEN
        RAISE EXCEPTION 'exceptional_access_grants: the window exceeds the requested duration' USING ERRCODE = '23514';
      END IF;
    ELSE
      RAISE EXCEPTION 'exceptional_access_grants: a grant is created PENDING (or ACTIVE for an Emergency Override)'
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.requester_user_id IS DISTINCT FROM OLD.requester_user_id
     OR NEW.hospital_id IS DISTINCT FROM OLD.hospital_id OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.hospital_medical_record_id IS DISTINCT FROM OLD.hospital_medical_record_id
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.requires_approval IS DISTINCT FROM OLD.requires_approval
     OR NEW.duration_minutes IS DISTINCT FROM OLD.duration_minutes
     OR NEW.reauthenticated_at IS DISTINCT FROM OLD.reauthenticated_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'exceptional_access_grants: the grant''s kind, requester, patient, hospital, reason and duration are immutable'
      USING ERRCODE = '23514';
  END IF;
  IF NOT (NEW.categories <@ OLD.categories) THEN
    RAISE EXCEPTION 'exceptional_access_grants: categories may only narrow' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REJECTED', 'REVOKED'))
    OR (OLD.status = 'ACTIVE' AND NEW.status IN ('REVOKED', 'EXPIRED'))) THEN
    RAISE EXCEPTION 'exceptional_access_grants: % → % is not a grant transition', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  -- decision (approval / rejection): once, from PENDING, by the hospital's admin
  IF OLD.approver_user_id IS NOT NULL OR OLD.decided_at IS NOT NULL THEN
    IF NEW.approver_user_id IS DISTINCT FROM OLD.approver_user_id OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_note IS DISTINCT FROM OLD.decision_note THEN
      RAISE EXCEPTION 'exceptional_access_grants: a decision is final' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.approver_user_id IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
    IF OLD.status <> 'PENDING' OR NEW.status NOT IN ('ACTIVE', 'REJECTED') THEN
      RAISE EXCEPTION 'exceptional_access_grants: only a pending request is decided' USING ERRCODE = '23514';
    END IF;
    IF NOT is_system AND (NEW.approver_user_id IS DISTINCT FROM actor
                          OR NOT app_rls.is_active_hospital_admin(actor, NEW.hospital_id)) THEN
      RAISE EXCEPTION 'exceptional_access_grants: only the hospital''s own Hospital Admin decides, as themselves'
        USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REJECTED') THEN
    RAISE EXCEPTION 'exceptional_access_grants: a decision names its decider' USING ERRCODE = '23514';
  END IF;

  -- the window: set once; never later, never open
  IF OLD.starts_at IS NOT NULL AND NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN
    RAISE EXCEPTION 'exceptional_access_grants: the start of a window is final' USING ERRCODE = '23514';
  END IF;
  IF OLD.expires_at IS NOT NULL AND (NEW.expires_at IS NULL OR NEW.expires_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'exceptional_access_grants: a grant is never extended or renewed' USING ERRCODE = '23514';
  END IF;
  IF OLD.expires_at IS NULL AND NEW.expires_at IS NOT NULL
     AND (NEW.starts_at IS NULL OR NEW.expires_at > NEW.starts_at + make_interval(mins => NEW.duration_minutes)) THEN
    RAISE EXCEPTION 'exceptional_access_grants: the window exceeds the requested duration' USING ERRCODE = '23514';
  END IF;

  -- revocation: once, with REVOKED, by the requester or the hospital's admin
  IF OLD.revoked_at IS NOT NULL THEN
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_by IS DISTINCT FROM OLD.revoked_by THEN
      RAISE EXCEPTION 'exceptional_access_grants: a revocation is final' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL OR NEW.status = 'REVOKED' THEN
    IF NEW.status <> 'REVOKED' OR NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'exceptional_access_grants: a revocation sets status REVOKED and revoked_at together'
        USING ERRCODE = '23514';
    END IF;
    IF NOT is_system AND (NEW.revoked_by IS DISTINCT FROM actor
                          OR NOT (actor = NEW.requester_user_id OR app_rls.is_active_hospital_admin(actor, NEW.hospital_id))) THEN
      RAISE EXCEPTION 'exceptional_access_grants: only the requester or the hospital''s admin revokes, as themselves'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- retrospective review: once, on an Emergency Override, by the hospital's admin
  IF OLD.reviewed_at IS NOT NULL OR OLD.reviewed_by IS NOT NULL THEN
    IF NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
       OR NEW.review_outcome IS DISTINCT FROM OLD.review_outcome OR NEW.review_note IS DISTINCT FROM OLD.review_note THEN
      RAISE EXCEPTION 'exceptional_access_grants: a review is final' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.reviewed_at IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.review_outcome IS NOT NULL
        OR NEW.review_note IS NOT NULL THEN
    IF NEW.kind <> 'EMERGENCY' OR NEW.reviewed_at IS NULL OR NEW.reviewed_by IS NULL OR NEW.review_outcome IS NULL THEN
      RAISE EXCEPTION 'exceptional_access_grants: a review is of an Emergency Override and names reviewer, time and outcome'
        USING ERRCODE = '23514';
    END IF;
    IF NOT is_system AND (NEW.reviewed_by IS DISTINCT FROM actor
                          OR NOT app_rls.is_active_hospital_admin(actor, NEW.hospital_id)) THEN
      RAISE EXCEPTION 'exceptional_access_grants: only the hospital''s own Hospital Admin reviews, as themselves'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.exceptional_access_grants_lifecycle_guard() FROM PUBLIC;

-- ── information_requests ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.information_requests_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  is_system boolean;
  actor uuid;
BEGIN
  IF NOT row_security_active(TG_RELID) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'information_requests: a request is never deleted' USING ERRCODE = '42501';
  END IF;
  is_system := app_rls.scope() IS NOT DISTINCT FROM 'system';
  actor := app_rls.current_user_id();

  IF TG_OP = 'INSERT' THEN
    IF NOT is_system AND NEW.requester_user_id IS DISTINCT FROM actor THEN
      RAISE EXCEPTION 'information_requests: the requester must be the acting user' USING ERRCODE = '42501';
    END IF;
    IF NEW.status <> 'PENDING' OR cardinality(NEW.approved_items) > 0 OR NEW.decided_by IS NOT NULL
       OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL OR NEW.share_expires_at IS NOT NULL
       OR NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'information_requests: a request is created PENDING, undecided' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.requester_user_id IS DISTINCT FROM OLD.requester_user_id
     OR NEW.requester_hospital_id IS DISTINCT FROM OLD.requester_hospital_id
     OR NEW.target_hospital_id IS DISTINCT FROM OLD.target_hospital_id
     OR NEW.patient_id IS DISTINCT FROM OLD.patient_id
     OR NEW.hospital_medical_record_id IS DISTINCT FROM OLD.hospital_medical_record_id
     OR NEW.requested_items IS DISTINCT FROM OLD.requested_items OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'information_requests: requester, hospitals, patient, items and reason are immutable'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REJECTED', 'REVOKED'))
    OR (OLD.status = 'APPROVED' AND NEW.status IN ('REVOKED', 'EXPIRED'))) THEN
    RAISE EXCEPTION 'information_requests: % → % is not a request transition', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  IF OLD.decided_by IS NOT NULL OR OLD.decided_at IS NOT NULL THEN
    IF NEW.decided_by IS DISTINCT FROM OLD.decided_by OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_note IS DISTINCT FROM OLD.decision_note THEN
      RAISE EXCEPTION 'information_requests: a decision is final' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL THEN
    IF OLD.status <> 'PENDING' OR NEW.status NOT IN ('APPROVED', 'REJECTED') THEN
      RAISE EXCEPTION 'information_requests: only a pending request is decided' USING ERRCODE = '23514';
    END IF;
    IF NOT is_system AND (NEW.decided_by IS DISTINCT FROM actor
                          OR NOT app_rls.is_active_hospital_admin(actor, NEW.target_hospital_id)) THEN
      RAISE EXCEPTION 'information_requests: only the owning hospital''s Hospital Admin decides, as themselves'
        USING ERRCODE = '42501';
    END IF;
  ELSIF OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'information_requests: a decision names its decider' USING ERRCODE = '23514';
  END IF;

  IF OLD.status <> 'PENDING' AND NOT (NEW.approved_items <@ OLD.approved_items) THEN
    RAISE EXCEPTION 'information_requests: approved items may only narrow' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'PENDING' AND NEW.status IN ('PENDING', 'REJECTED', 'REVOKED') AND cardinality(NEW.approved_items) > 0 THEN
    RAISE EXCEPTION 'information_requests: only an approval names approved items' USING ERRCODE = '23514';
  END IF;
  IF OLD.share_expires_at IS NOT NULL AND (NEW.share_expires_at IS NULL OR NEW.share_expires_at > OLD.share_expires_at) THEN
    RAISE EXCEPTION 'information_requests: a share is never extended or renewed' USING ERRCODE = '23514';
  END IF;
  IF OLD.share_expires_at IS NULL AND NEW.share_expires_at IS NOT NULL AND NOT (OLD.status = 'PENDING' AND NEW.status = 'APPROVED') THEN
    RAISE EXCEPTION 'information_requests: only an approval sets the share window' USING ERRCODE = '23514';
  END IF;

  IF OLD.revoked_at IS NOT NULL THEN
    IF NEW.revoked_at IS DISTINCT FROM OLD.revoked_at THEN
      RAISE EXCEPTION 'information_requests: a revocation is final' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.revoked_at IS NOT NULL OR NEW.status = 'REVOKED' THEN
    IF NEW.status <> 'REVOKED' OR NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'information_requests: a revocation sets status REVOKED and revoked_at together'
        USING ERRCODE = '23514';
    END IF;
    IF NOT is_system AND NOT (actor = NEW.requester_user_id OR app_rls.is_active_hospital_admin(actor, NEW.target_hospital_id)) THEN
      RAISE EXCEPTION 'information_requests: only the requester or the owning hospital''s admin revokes'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.information_requests_lifecycle_guard() FROM PUBLIC;

DO $triggers$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['exceptional_access_grants', 'information_requests'] LOOP
    -- 20261205194000: a trigger that reads the context first refuses an unverified one.
    EXECUTE format('DROP TRIGGER IF EXISTS a0_require_verified_tenant_context ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER a0_require_verified_tenant_context BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.require_verified_tenant_context()', t);
    EXECUTE format('DROP TRIGGER IF EXISTS b0_lifecycle_guard ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER b0_lifecycle_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I '
      'FOR EACH ROW EXECUTE FUNCTION public.%I()', t, t || '_lifecycle_guard');
  END LOOP;
END
$triggers$;

COMMIT;
