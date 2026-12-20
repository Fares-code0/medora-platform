-- migration-risk: reviewed
-- risk: adds a nullable column, a FK, two partial unique indexes (replacing policies_title_version_key with the same rule for every existing row), a trigger and RLS on policies; no row is rewritten or backfilled
-- duplicates: none possible: every existing row has hospital_id NULL, and (title, version) was already unique across all of them under the index being replaced
-- lock-impact: ACCESS EXCLUSIVE on policies for the catalog changes and the two small index builds (an administration table of a few rows); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (localhost:5433): fresh install, upgrade with existing policies, rollback, restricted-role spec, administration e2e as the runtime role
--
-- #261, D-261-02 (ADR-062): policies are hospital-owned. Each hospital manages
-- its own; a Platform Admin reads across hospitals, audited, and does not
-- write (ADR-061 §10, D-02). The Publish / Revise / Retire lifecycle (create at
-- version 1, each edit bumps the version, soft delete) and updated_at are
-- unchanged.
--
--   * hospital_id uuid NULL, FK hospitals ON DELETE RESTRICT. No backfill and
--     no inference (#17); an assigned hospital never changes, and a legacy row
--     gains one only with an ownership_assignments evidence row.
--   * Uniqueness: the owner approved per-hospital (title, version) uniqueness
--     on 2026-12-19 (ADR-062 §8 Q-1). The rule itself is unchanged, only its
--     scope follows ownership:
--       - legacy rows keep it under the same name: policies_title_version_key
--         is UNIQUE (title, version) WHERE hospital_id IS NULL;
--       - a hospital's rows: policies_hospital_title_version_key is
--         UNIQUE (hospital_id, title, version) WHERE hospital_id IS NOT NULL.
--     Neither is partial on deleted_at: a soft-deleted policy still holds its
--     key, exactly as before (D-261-07).
--   * RLS, the rooms / resources shape (policies_tenant +
--     signed_tenant_context): system and platform scope see and write every
--     row; hospital scope sees and writes only its own hospital's rows;
--     every other scope sees nothing.
--
-- Rollback: prisma/rollbacks/20261219110000_policies_hospital_ownership.down.sql
-- (refuses while any policy has a hospital).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.policies ADD COLUMN hospital_id uuid;

ALTER TABLE public.policies
  ADD CONSTRAINT policies_hospital_id_fkey FOREIGN KEY (hospital_id)
  REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT;

-- The legacy rule, unchanged for every existing row, under the same name.
DROP INDEX public.policies_title_version_key;
CREATE UNIQUE INDEX policies_title_version_key
  ON public.policies (title, version) WHERE hospital_id IS NULL;
CREATE UNIQUE INDEX policies_hospital_title_version_key
  ON public.policies (hospital_id, title, version) WHERE hospital_id IS NOT NULL;

CREATE TRIGGER hospitalscope_policy_trg
  BEFORE UPDATE OF hospital_id ON public.policies
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('hospital_id');

ALTER TABLE public.policies ENABLE ROW LEVEL SECURITY;

CREATE POLICY policies_tenant ON public.policies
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

CREATE POLICY signed_tenant_context ON public.policies AS RESTRICTIVE FOR ALL
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);

COMMIT;
