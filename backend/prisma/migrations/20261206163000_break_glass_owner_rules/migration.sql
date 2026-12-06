-- ADR-059, owner-approved Break-Glass rules (Round 3), in the database.
--
-- These rules are approved for BREAK-GLASS = the Emergency Override
-- (kind = 'EMERGENCY') ONLY. Exceptional Access (kind = 'EXCEPTIONAL', approval
-- by the target hospital's admin; ADR-047, ADR-053) keeps its pre-Round-3
-- behaviour: requesters doctor | Hospital Admin (own hospital) | Platform
-- Admin, duration 1..1440, its approval flow. Every new CHECK is therefore
-- kind-conditional, and the guard mirrors the API per kind.
--
-- Added on top of 20261206161000 (category-aware reads) and 20261206162000
-- (lifecycle guard); neither is edited. Everything here is RESTRICTIVE:
--
--  1. EMERGENCY: maximum window 30 minutes, enforced by the guard trigger (NOT
--     by CHECK constraints, so an existing row can never become unrevocable,
--     unreviewable or un-expirable because of its legacy duration or reason):
--     on INSERT, `duration_minutes` 1..30 and a window <= LEAST(duration, 30);
--     on the decision that sets a window, the same and
--     `expires_at <= decided_at + 30 min`; on any UPDATE, only a change that
--     LENGTHENS `expires_at` or alters duration / reason / patient / hospital /
--     categories is refused (20261206162000, unchanged) — revoke, expire and
--     review of an existing row always work. The guard already refuses a start /
--     decision that is not "now" (statement_timestamp() +/- 5 min clock-skew
--     tolerance), a later `expires_at`, an open window and a renewal: a
--     renewal is a NEW request. The guard binds RLS-bound roles (the runtime
--     role); the table owner (migrations, operator tooling) is exempt, as from RLS.
--  2. EMERGENCY: reason of at least 12 NON-WHITESPACE characters, on INSERT
--     (guard). The existing minimum for both kinds, 12 trimmed characters
--     (CHECK), is unchanged for EXCEPTIONAL. Adjustable, not owner-validated.
--  3. EMERGENCY: only a doctor in clinical standing may create the grant
--     (`controlled_access_actor_ctx` = 'clinical_doctor'); the read helper
--     also requires an EMERGENCY grant's requester to still be one (the API
--     re-checks on every read). An approved EXCEPTIONAL grant reads exactly as
--     before, whoever holds it. Information requests are unchanged.
--  4. No mandatory second approval for an Emergency Override (unchanged).
--     Post-event review: `review_status` (PENDING | REVIEWED) and
--     `review_due_at` (= start + 24 h) on Emergency Overrides, set by the
--     database on insert (never by the caller), immutable; the review is made
--     once by an active Hospital Admin of the grant's hospital who is not the
--     requester AND holds the existing `logs.view` permission (the only audit
--     permission in the model; owner decision recorded in ADR-059).
--     A late review is still recorded (REVIEWED); overdue = PENDING past due.
--
-- The one new CHECK (review consistency) is validated after the backfill below;
-- a violation fails the migration.
BEGIN;

-- ── permission lookup (role bundle + per-user overrides, as the resolver) ──
CREATE OR REPLACE FUNCTION app_rls.user_holds_permission(p_user uuid, p_code text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND p_code IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.user_permissions up JOIN public.permissions p ON p.id = up.permission_id
                      WHERE up.user_id = p_user AND p.code = p_code AND NOT up.allowed)
     AND (EXISTS (SELECT 1 FROM public.user_permissions up JOIN public.permissions p ON p.id = up.permission_id
                   WHERE up.user_id = p_user AND p.code = p_code AND up.allowed)
          OR EXISTS (SELECT 1 FROM public.users u
                       JOIN public.role_permissions rp ON rp.role_id = u.role_id
                       JOIN public.permissions p ON p.id = rp.permission_id
                      WHERE u.id = p_user AND p.code = p_code))
$fn$;
REVOKE ALL ON FUNCTION app_rls.user_holds_permission(uuid, text) FROM PUBLIC;

-- A doctor in clinical standing anywhere (read-time eligibility of a grant's
-- requester; the API's `standingFor(...) = 'clinical'`).
CREATE OR REPLACE FUNCTION app_rls.break_glass_requester_standing(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT p_user IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.users u
      JOIN public.roles r ON r.id = u.role_id AND r.is_system AND r.code = 'doctor'
      JOIN public.doctors d ON d.user_id = u.id AND d.deleted_at IS NULL
                           AND d.verification_status = 'verified' AND d.practice_status IN ('active', 'vacation')
      JOIN public.doctor_employments e ON e.doctor_id = d.id AND e.ended_at IS NULL
      JOIN public.hospitals h ON h.id = e.hospital_id AND h.status = 'ACTIVE' AND h.deleted_at IS NULL
     WHERE u.id = p_user AND u.status = 'active' AND u.deleted_at IS NULL)
$fn$;
REVOKE ALL ON FUNCTION app_rls.break_glass_requester_standing(uuid) FROM PUBLIC;

-- The category-aware read helper (20261206161000), same signature, with the
-- grant branch also requiring the requester to still be an eligible doctor.
-- Expiry is evaluated here at the database: nothing is readable at or after
-- `expires_at`, whether or not any job has marked the row EXPIRED.
CREATE OR REPLACE FUNCTION app_rls.has_controlled_category_access_ctx(
  ctx_user uuid, p_patient uuid, p_hospital uuid, p_category text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT ctx_user IS NOT NULL AND p_patient IS NOT NULL AND p_hospital IS NOT NULL AND p_category IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.exceptional_access_grants g
       WHERE g.requester_user_id = ctx_user
         AND g.patient_id = p_patient
         AND g.hospital_id = p_hospital
         AND g.status = 'ACTIVE'
         AND g.revoked_at IS NULL
         AND g.starts_at <= statement_timestamp()
         AND g.expires_at > statement_timestamp()
         -- an Emergency Override reads for at most 30 minutes from its start, whatever
         -- window a legacy or owner-written row carries (it stays revocable and reviewable)
         AND (g.kind <> 'EMERGENCY' OR statement_timestamp() < g.starts_at + interval '30 minutes')
         AND p_category = ANY (g.categories::text[])
         AND (g.kind <> 'EMERGENCY' OR app_rls.break_glass_requester_standing(g.requester_user_id)))
    OR EXISTS (
      SELECT 1 FROM public.information_requests r
       WHERE r.requester_user_id = ctx_user
         AND r.patient_id = p_patient
         AND r.target_hospital_id = p_hospital
         AND r.status = 'APPROVED'
         AND r.revoked_at IS NULL
         AND r.share_expires_at > statement_timestamp()
         AND p_category = ANY (r.approved_items::text[])))
$fn$;
REVOKE ALL ON FUNCTION app_rls.has_controlled_category_access_ctx(uuid, uuid, uuid, text) FROM PUBLIC;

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
    EXECUTE format('GRANT EXECUTE ON FUNCTION app_rls.user_holds_permission(uuid, text), '
                   'app_rls.break_glass_requester_standing(uuid), '
                   'app_rls.has_controlled_category_access_ctx(uuid, uuid, uuid, text) TO %s', g.role);
  END LOOP;
END
$grant_existing$;

-- ── review columns ─────────────────────────────────────────────────────────
ALTER TABLE public.exceptional_access_grants
  ADD COLUMN IF NOT EXISTS review_status varchar(20),
  ADD COLUMN IF NOT EXISTS review_due_at timestamptz(3);

-- Existing Emergency Overrides (owner session: the guard does not apply).
UPDATE public.exceptional_access_grants
   SET review_status = CASE WHEN reviewed_at IS NOT NULL THEN 'REVIEWED' ELSE 'PENDING' END,
       review_due_at = COALESCE(starts_at, created_at) + interval '24 hours'
 WHERE kind = 'EMERGENCY' AND review_status IS NULL;

-- The database, never the caller, opens the review: PENDING, due 24 h after
-- the start. Fires after `b0_lifecycle_guard`, which refuses a caller-supplied
-- value.
CREATE OR REPLACE FUNCTION public.exceptional_access_grants_review_defaults() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF NEW.kind = 'EMERGENCY' THEN
    NEW.review_status := 'PENDING';
    NEW.review_due_at := COALESCE(NEW.starts_at, statement_timestamp()) + interval '24 hours';
  ELSE
    NEW.review_status := NULL;
    NEW.review_due_at := NULL;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.exceptional_access_grants_review_defaults() FROM PUBLIC;
DROP TRIGGER IF EXISTS b1_review_defaults ON public.exceptional_access_grants;
CREATE TRIGGER b1_review_defaults BEFORE INSERT ON public.exceptional_access_grants
  FOR EACH ROW EXECUTE FUNCTION public.exceptional_access_grants_review_defaults();

-- ── constraints ────────────────────────────────────────────────────────────
-- (A development database may carry the emergency CHECKs of an earlier draft of
-- this migration; they are removed — enforcement is in the guard below.)
ALTER TABLE public.exceptional_access_grants
  DROP CONSTRAINT IF EXISTS exceptional_access_grants_emergency_duration_check,
  DROP CONSTRAINT IF EXISTS exceptional_access_grants_emergency_reason_check,
  DROP CONSTRAINT IF EXISTS exceptional_access_grants_emergency_window_cap_check,
  DROP CONSTRAINT IF EXISTS exceptional_access_grants_emergency_decision_window_cap_check,
  DROP CONSTRAINT IF EXISTS exceptional_access_grants_review_check;
ALTER TABLE public.exceptional_access_grants
  ADD CONSTRAINT exceptional_access_grants_review_check CHECK (
    (review_status IS NULL) = (review_due_at IS NULL)
    AND (review_status IS NULL OR (kind = 'EMERGENCY' AND review_status IN ('PENDING', 'REVIEWED')
                                   AND (review_status = 'REVIEWED') = (reviewed_at IS NOT NULL)))
    AND (kind <> 'EMERGENCY' OR review_status IS NOT NULL)) NOT VALID;

-- Must hold after the backfill; a violation fails the migration.
ALTER TABLE public.exceptional_access_grants VALIDATE CONSTRAINT exceptional_access_grants_review_check;

-- ── lifecycle guard (20261206162000's, amended) ───────────────────────────
CREATE OR REPLACE FUNCTION public.exceptional_access_grants_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  is_system boolean;
  actor uuid;
  actor_kind text;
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
    IF NOT is_system THEN
      -- Eligibility, as the API decides it. Emergency Override (owner-approved,
      -- ADR-059): a doctor in clinical standing ONLY. Exceptional Access
      -- (unchanged): such a doctor, a Hospital Admin for its own hospital, or a
      -- Platform Admin.
      actor_kind := app_rls.controlled_access_actor_ctx(app_rls.scope(), app_rls.current_hospital_id(), actor);
      IF actor_kind IS NULL
         OR NOT (actor_kind = 'clinical_doctor'
                 OR (NEW.kind = 'EXCEPTIONAL' AND actor_kind = 'platform_admin')
                 OR (NEW.kind = 'EXCEPTIONAL' AND actor_kind = 'hospital_admin'
                     AND NEW.hospital_id = app_rls.current_hospital_id())) THEN
        RAISE EXCEPTION 'exceptional_access_grants: the acting user is not eligible for % access', NEW.kind
          USING ERRCODE = '42501';
      END IF;
      -- Re-authentication happens in the request that creates the grant.
      IF NOT app_rls.controlled_access_is_now(NEW.reauthenticated_at) THEN
        RAISE EXCEPTION 'exceptional_access_grants: re-authentication must be current' USING ERRCODE = '23514';
      END IF;
    END IF;
    -- Emergency Override (owner-approved, ADR-059): at most 30 minutes and a
    -- reason of 12 non-whitespace characters. In the guard, not in CHECKs, so
    -- that an existing row is never blocked from revocation, expiry or review.
    IF NEW.kind = 'EMERGENCY' THEN
      IF NEW.duration_minutes NOT BETWEEN 1 AND 30 THEN
        RAISE EXCEPTION 'exceptional_access_grants: an Emergency Override lasts 1 to 30 minutes' USING ERRCODE = '23514';
      END IF;
      IF length(regexp_replace(NEW.reason, E'[[:space:]\u0085\u00a0\u1680\u2000-\u200d\u2028\u2029\u202f\u205f\u2060\u3000\ufeff]', '', 'g')) < 12 THEN
        RAISE EXCEPTION 'exceptional_access_grants: an Emergency Override needs a reason of at least 12 non-whitespace characters'
          USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NEW.approver_user_id IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL
       OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL
       OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.review_outcome IS NOT NULL
       OR NEW.review_note IS NOT NULL OR NEW.review_status IS NOT NULL OR NEW.review_due_at IS NOT NULL THEN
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
      IF NEW.expires_at > NEW.starts_at + make_interval(mins => CASE WHEN NEW.kind = 'EMERGENCY' THEN LEAST(NEW.duration_minutes, 30) ELSE NEW.duration_minutes END) THEN
        RAISE EXCEPTION 'exceptional_access_grants: the window exceeds the requested duration' USING ERRCODE = '23514';
      END IF;
      IF NOT is_system AND NOT app_rls.controlled_access_is_now(NEW.starts_at) THEN
        RAISE EXCEPTION 'exceptional_access_grants: an Emergency Override starts now (no dormant grant)'
          USING ERRCODE = '23514';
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
     OR NEW.review_due_at IS DISTINCT FROM OLD.review_due_at
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'exceptional_access_grants: the grant''s kind, requester, patient, hospital, reason and duration are immutable'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.categories IS NULL OR NOT (NEW.categories <@ OLD.categories) THEN
    RAISE EXCEPTION 'exceptional_access_grants: categories may only narrow' USING ERRCODE = '23514';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REJECTED', 'REVOKED'))
    OR (OLD.status = 'ACTIVE' AND NEW.status IN ('REVOKED', 'EXPIRED'))) THEN
    RAISE EXCEPTION 'exceptional_access_grants: % → % is not a grant transition', OLD.status, NEW.status
      USING ERRCODE = '23514';
  END IF;

  -- Shortening is a privilege (ADR-059): the FOR ALL tenant policy lets any
  -- hospital-scope user reach this row, so any narrowing, any earlier expiry and
  -- any change to EXPIRED needs the requester or the hospital's admin; EXPIRED
  -- is only the passing of expires_at, never an early end (revoke instead); and
  -- a window is only ever set by the approval (ACTIVE), never on a row that
  -- stays PENDING (that would block the approval). System scope is exempt.
  IF NOT is_system THEN
    IF (NEW.categories IS DISTINCT FROM OLD.categories
        OR (OLD.expires_at IS NOT NULL AND NEW.expires_at < OLD.expires_at)
        OR (NEW.status = 'EXPIRED' AND OLD.status <> 'EXPIRED'))
       AND NOT (actor = NEW.requester_user_id OR app_rls.is_active_hospital_admin(actor, NEW.hospital_id)) THEN
      RAISE EXCEPTION 'exceptional_access_grants: only the requester or the hospital''s admin narrows or shortens a grant'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'EXPIRED' AND OLD.status <> 'EXPIRED'
       AND (OLD.expires_at IS NULL OR OLD.expires_at > statement_timestamp()) THEN
      RAISE EXCEPTION 'exceptional_access_grants: a grant expires only after expires_at; revoke it to end it early'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD.starts_at IS NULL AND OLD.expires_at IS NULL AND (NEW.starts_at IS NOT NULL OR NEW.expires_at IS NOT NULL)
     AND NEW.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'exceptional_access_grants: a window is set only by an approval' USING ERRCODE = '23514';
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
    -- A decision is made now; an approval's window starts now (no dormant or back-dated grant).
    IF NOT is_system AND (NOT app_rls.controlled_access_is_now(NEW.decided_at)
                          OR (NEW.status = 'ACTIVE' AND NOT app_rls.controlled_access_is_now(NEW.starts_at))) THEN
      RAISE EXCEPTION 'exceptional_access_grants: a decision, and an approved window, start now' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'PENDING' AND NEW.status IN ('ACTIVE', 'REJECTED') THEN
    RAISE EXCEPTION 'exceptional_access_grants: a decision names its decider' USING ERRCODE = '23514';
  END IF;

  -- an Emergency Override's decided window is also within 30 minutes of the decision
  IF NEW.kind = 'EMERGENCY' AND OLD.expires_at IS NULL AND NEW.expires_at IS NOT NULL
     AND NEW.decided_at IS NOT NULL AND NEW.expires_at > NEW.decided_at + interval '30 minutes' THEN
    RAISE EXCEPTION 'exceptional_access_grants: the window exceeds the requested duration' USING ERRCODE = '23514';
  END IF;

  -- the window: set once; never later, never open
  IF OLD.starts_at IS NOT NULL AND NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN
    RAISE EXCEPTION 'exceptional_access_grants: the start of a window is final' USING ERRCODE = '23514';
  END IF;
  IF OLD.expires_at IS NOT NULL AND (NEW.expires_at IS NULL OR NEW.expires_at > OLD.expires_at) THEN
    RAISE EXCEPTION 'exceptional_access_grants: a grant is never extended or renewed' USING ERRCODE = '23514';
  END IF;
  IF OLD.expires_at IS NULL AND NEW.expires_at IS NOT NULL
     AND (NEW.starts_at IS NULL OR NEW.expires_at > NEW.starts_at + make_interval(mins => CASE WHEN NEW.kind = 'EMERGENCY' THEN LEAST(NEW.duration_minutes, 30) ELSE NEW.duration_minutes END)) THEN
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
    IF NOT is_system AND NOT app_rls.controlled_access_is_now(NEW.revoked_at) THEN
      RAISE EXCEPTION 'exceptional_access_grants: a revocation is made now' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- retrospective review (ADR-059): once, on an Emergency Override whose review
  -- is PENDING, by an active Hospital Admin of the grant's hospital who is
  -- not the requester and holds `logs.view`; REVIEWED goes with it, and the
  -- due time never moves.
  IF OLD.reviewed_at IS NOT NULL OR OLD.reviewed_by IS NOT NULL THEN
    IF NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by
       OR NEW.review_outcome IS DISTINCT FROM OLD.review_outcome OR NEW.review_note IS DISTINCT FROM OLD.review_note
       OR NEW.review_status IS DISTINCT FROM OLD.review_status THEN
      RAISE EXCEPTION 'exceptional_access_grants: a review is final' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.reviewed_at IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.review_outcome IS NOT NULL
        OR NEW.review_note IS NOT NULL OR NEW.review_status IS DISTINCT FROM OLD.review_status THEN
    IF NEW.kind <> 'EMERGENCY' OR NEW.reviewed_at IS NULL OR NEW.reviewed_by IS NULL OR NEW.review_outcome IS NULL
       OR OLD.review_status IS DISTINCT FROM 'PENDING' OR NEW.review_status IS DISTINCT FROM 'REVIEWED' THEN
      RAISE EXCEPTION 'exceptional_access_grants: a review closes a pending Emergency Override review and names reviewer, time and outcome'
        USING ERRCODE = '23514';
    END IF;
    IF NEW.reviewed_by = NEW.requester_user_id THEN
      RAISE EXCEPTION 'exceptional_access_grants: the requester cannot review their own override' USING ERRCODE = '42501';
    END IF;
    -- a post-EVENT review: not of a request still pending, nor of an override still live
    IF OLD.status = 'PENDING' OR (OLD.status = 'ACTIVE' AND OLD.expires_at > statement_timestamp()) THEN
      RAISE EXCEPTION 'exceptional_access_grants: an override is reviewed after the event (revoked, expired or past expires_at)'
        USING ERRCODE = '23514';
    END IF;
    IF NOT is_system AND (NEW.reviewed_by IS DISTINCT FROM actor
                          OR NOT app_rls.is_active_hospital_admin(actor, NEW.hospital_id)
                          OR NOT app_rls.user_holds_permission(actor, 'logs.view')) THEN
      RAISE EXCEPTION 'exceptional_access_grants: only the hospital''s own Hospital Admin holding logs.view reviews, as themselves'
        USING ERRCODE = '42501';
    END IF;
    IF NOT is_system AND NOT app_rls.controlled_access_is_now(NEW.reviewed_at) THEN
      RAISE EXCEPTION 'exceptional_access_grants: a review is made now' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.exceptional_access_grants_lifecycle_guard() FROM PUBLIC;

-- ── information_requests lifecycle guard (20261206162000's, amended) ───────
CREATE OR REPLACE FUNCTION public.information_requests_lifecycle_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  is_system boolean;
  actor uuid;
  actor_kind text;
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
    IF NOT is_system THEN
      -- As `requesterHospital()`: a doctor in standing or a Hospital Admin asks
      -- from its context hospital; a Platform Admin from no hospital.
      actor_kind := app_rls.controlled_access_actor_ctx(app_rls.scope(), app_rls.current_hospital_id(), actor);
      IF actor_kind IS NULL THEN
        RAISE EXCEPTION 'information_requests: the acting user is not eligible to request information'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.requester_hospital_id IS DISTINCT FROM
         (CASE WHEN actor_kind = 'platform_admin' THEN NULL ELSE app_rls.current_hospital_id() END) THEN
        RAISE EXCEPTION 'information_requests: the requesting hospital is the acting context''s' USING ERRCODE = '42501';
      END IF;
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

  -- Shortening is a privilege (ADR-059): narrowing, an earlier share end or a
  -- change to EXPIRED needs the requester or the owning hospital's admin, and
  -- EXPIRED is only the passing of share_expires_at.
  IF NOT is_system THEN
    IF ((OLD.status <> 'PENDING' AND NEW.approved_items IS DISTINCT FROM OLD.approved_items)
        OR (OLD.share_expires_at IS NOT NULL AND NEW.share_expires_at < OLD.share_expires_at)
        OR (NEW.status = 'EXPIRED' AND OLD.status <> 'EXPIRED'))
       AND NOT (actor = NEW.requester_user_id OR app_rls.is_active_hospital_admin(actor, NEW.target_hospital_id)) THEN
      RAISE EXCEPTION 'information_requests: only the requester or the owning hospital''s admin narrows or shortens a share'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.status = 'EXPIRED' AND OLD.status <> 'EXPIRED'
       AND (OLD.share_expires_at IS NULL OR OLD.share_expires_at > statement_timestamp()) THEN
      RAISE EXCEPTION 'information_requests: a share expires only after share_expires_at; revoke it to end it early'
        USING ERRCODE = '23514';
    END IF;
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
    IF NOT is_system AND NOT app_rls.controlled_access_is_now(NEW.decided_at) THEN
      RAISE EXCEPTION 'information_requests: a decision is made now' USING ERRCODE = '23514';
    END IF;
  ELSIF OLD.status = 'PENDING' AND NEW.status IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'information_requests: a decision names its decider' USING ERRCODE = '23514';
  END IF;

  IF OLD.status <> 'PENDING' AND (NEW.approved_items IS NULL OR NOT (NEW.approved_items <@ OLD.approved_items)) THEN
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

COMMIT;
