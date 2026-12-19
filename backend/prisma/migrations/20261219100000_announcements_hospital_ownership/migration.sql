-- migration-risk: reviewed
-- risk: adds a nullable column, a FK, one plain (non-unique) index, a trigger and RLS on announcements; no existing index or unique key changes, no row is rewritten or backfilled
-- lock-impact: ACCESS EXCLUSIVE on announcements for the catalog changes and the build of announcements_hospital_idx (no table rewrite; an administration table of a few rows); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (localhost:5433): fresh install, upgrade with existing announcements, rollback, restricted-role spec, administration e2e as the runtime role
--
-- #261, D-261-01 (ADR-062): announcements are hospital-owned. Each hospital
-- controls its own; a Platform Admin reads across hospitals, audited, and does
-- not write (ADR-061 §10, D-02).
--
--   * hospital_id uuid NULL, FK hospitals ON DELETE RESTRICT. No backfill and
--     no inference (#17): existing announcements stay hospital-less; one gains
--     a hospital only through the existing evidence rule
--     (prevent_tenant_scope_reassignment requires an ownership_assignments
--     row), and an assigned hospital never changes.
--   * No unique key exists on announcements, and none is added (the new index
--     is a plain lookup index on hospital_id): deletion and
--     name-reuse behaviour is unchanged (D-261-07). The soft delete is untouched.
--   * RLS, the rooms / resources shape (announcements_tenant +
--     signed_tenant_context): system and platform scope see and write every
--     row; hospital scope sees and writes only its own hospital's rows
--     (hospital-less rows are no hospital's); every other scope sees nothing.
--
-- Rollback: prisma/rollbacks/20261219100000_announcements_hospital_ownership.down.sql
-- (refuses while any announcement has a hospital).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.announcements ADD COLUMN hospital_id uuid;

ALTER TABLE public.announcements
  ADD CONSTRAINT announcements_hospital_id_fkey FOREIGN KEY (hospital_id)
  REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT;

-- The list reads one hospital's rows newest-pinned first; the existing
-- (pinned, created_at) index stays for the Platform Admin's all-hospital read.
CREATE INDEX announcements_hospital_idx ON public.announcements (hospital_id);

CREATE TRIGGER hospitalscope_announcement_trg
  BEFORE UPDATE OF hospital_id ON public.announcements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('hospital_id');

ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;

CREATE POLICY announcements_tenant ON public.announcements
  USING (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN true
      WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
      ELSE false
    END
  )
  WITH CHECK (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN true
      WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
      ELSE false
    END
  );

CREATE POLICY signed_tenant_context ON public.announcements AS RESTRICTIVE FOR ALL
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);

COMMIT;
