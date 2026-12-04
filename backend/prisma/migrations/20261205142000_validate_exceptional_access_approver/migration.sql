-- WS4-L1 — `exceptional_access_grants_exceptional_approved_check` was added NOT
-- VALID by 20261125094000 and never validated. VALIDATE takes only SHARE UPDATE
-- EXCLUSIVE (reads and writes continue). It runs only if no ACTIVE EXCEPTIONAL
-- grant lacks an approver; otherwise the constraint stays NOT VALID (still
-- enforced for new/updated rows) and a NOTICE reports the rows to resolve.
-- Nothing is changed in the data: resolving an unapproved active grant (revoke
-- or record its approver) is an access-governance decision, not a migration's.
BEGIN;

DO $validate$
DECLARE bad bigint; is_valid boolean;
BEGIN
  SELECT convalidated INTO is_valid FROM pg_catalog.pg_constraint
   WHERE conrelid = 'public.exceptional_access_grants'::regclass
     AND conname = 'exceptional_access_grants_exceptional_approved_check';
  IF is_valid IS NULL THEN
    RAISE NOTICE 'L1: constraint not found; nothing to validate';
    RETURN;
  ELSIF is_valid THEN
    RETURN;
  END IF;

  SELECT count(*) INTO bad FROM public.exceptional_access_grants
   WHERE kind = 'EXCEPTIONAL' AND status = 'ACTIVE' AND approver_user_id IS NULL;
  IF bad = 0 THEN
    ALTER TABLE public.exceptional_access_grants
      VALIDATE CONSTRAINT exceptional_access_grants_exceptional_approved_check;
  ELSE
    RAISE NOTICE 'L1: % ACTIVE EXCEPTIONAL grants have no approver; constraint left NOT VALID. Find them with: SELECT id FROM public.exceptional_access_grants WHERE kind = ''EXCEPTIONAL'' AND status = ''ACTIVE'' AND approver_user_id IS NULL', bad;
  END IF;
END
$validate$;

COMMIT;
