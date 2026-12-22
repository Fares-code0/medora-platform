-- migration-risk: reviewed
-- risk: adds a nullable column, a FK, two partial unique indexes (replacing holidays_name_date_key with the same rule for every existing row), a trigger and RLS on holidays; no row is read, rewritten or backfilled
-- lock-impact: ACCESS EXCLUSIVE on holidays for the catalog changes and the small index builds (a few rows); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (localhost:5433): fresh install, upgrade, restricted-role spec, administration-center e2e
--
-- #261 (D-02, ADR-061 §10 item 40): holidays are hospital-owned operational
-- records — a Hospital Admin manages only its own hospital's, a Platform Admin
-- may read across hospitals. `holidays` had no hospital_id, so no route could
-- scope its rows. This adds the column and the database rules; the backend
-- adoption (#260 pattern) is a separate, backend-owned change.
--
-- Additive, and identical in behaviour for every row that exists today
-- (all are hospital-less, "legacy"):
--
--   * hospital_id uuid NULL, FK hospitals ON DELETE RESTRICT. No backfill and
--     no inference (#17): a legacy row gains a hospital only through the
--     existing evidence rule (prevent_tenant_scope_reassignment requires an
--     ownership_assignments row), and an assigned hospital never changes.
--   * Uniqueness. `holidays_name_date_key` keeps its name and its rule for
--     legacy rows: UNIQUE (name, date) WHERE hospital_id IS NULL. It is NOT
--     partial on deleted_at, on purpose: OperationsService.createHoliday
--     documents that a soft-deleted holiday still occupies the key (409 on
--     re-adding), and the e2e suite relies on it. A hospital's own holidays
--     get the same rule per hospital: UNIQUE (hospital_id, name, date)
--     WHERE hospital_id IS NOT NULL. Two hospitals may hold the same holiday.
--   * RLS, exactly the rooms / resources pattern (holidays_tenant +
--     signed_tenant_context): system and platform scope see and write every
--     row; hospital scope sees and writes only its own hospital's rows (legacy
--     rows are not a hospital's, as for rooms); every other scope sees
--     nothing. The holiday routes are platform-tier today (no @HospitalScope),
--     so every current request runs in platform scope and is unaffected.
--
-- Rollback: prisma/rollbacks/20261218100000_holidays_hospital_ownership.down.sql
-- (refuses while any holiday has a hospital).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.holidays ADD COLUMN hospital_id uuid;

ALTER TABLE public.holidays
  ADD CONSTRAINT holidays_hospital_id_fkey FOREIGN KEY (hospital_id)
  REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT;

-- The legacy rule, unchanged for every existing row, under the same name.
DROP INDEX public.holidays_name_date_key;
CREATE UNIQUE INDEX holidays_name_date_key
  ON public.holidays (name, date) WHERE hospital_id IS NULL;
CREATE UNIQUE INDEX holidays_hospital_name_date_key
  ON public.holidays (hospital_id, name, date) WHERE hospital_id IS NOT NULL;

CREATE TRIGGER hospitalscope_holiday_trg
  BEFORE UPDATE OF hospital_id ON public.holidays
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('hospital_id');

ALTER TABLE public.holidays ENABLE ROW LEVEL SECURITY;

CREATE POLICY holidays_tenant ON public.holidays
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

CREATE POLICY signed_tenant_context ON public.holidays AS RESTRICTIVE FOR ALL
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);

COMMIT;
