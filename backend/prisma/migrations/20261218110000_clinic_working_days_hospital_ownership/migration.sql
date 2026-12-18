-- migration-risk: reviewed
-- risk: replaces the primary key (day) with a surrogate id, adds a nullable hospital_id with a FK, two unique indexes, a trigger and RLS on clinic_working_days; every existing row keeps its values and stays hospital-less; nothing is backfilled or inferred
-- duplicates: none possible: every id is freshly generated, (day) among hospital-less rows was the primary key, and (hospital_id, day) is all-NULL hospital_id at apply time (NULLs are distinct)
-- lock-impact: ACCESS EXCLUSIVE on clinic_working_days (at most seven legacy rows) for the column rewrite, key swap and index builds; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (localhost:5433): fresh install, upgrade with the seven legacy rows, rollback, administration e2e as the runtime role
--
-- #261 (D-02, ADR-061 §10): the working week is a hospital's own schedule.
-- `clinic_working_days` was keyed by `day` alone, so only one week could
-- exist. Each hospital now keeps its own seven rows, unique on
-- (hospital_id, day).
--
-- Existing rows are not assigned to any hospital (#17: ownership is never
-- inferred). They remain the platform-wide default week that the schema
-- already describes ("the legacy clinic_working_days table remains the
-- platform-wide schedule", 14-multihospital.prisma): unique on day among
-- hospital-less rows, readable by every hospital as the default until that
-- hospital saves its own week, writable only by platform or system scope.
--
-- (hospital_id, day) cannot be the primary key itself, because a primary key
-- column cannot hold the NULL of a hospital-less row. The table gets a
-- surrogate `id` (the same shape as every other hospital-owned table, and
-- what the ownership-evidence rule looks rows up by); the per-hospital key is
-- a UNIQUE index, in which NULLs are distinct, so it never constrains the
-- hospital-less rows.
--
-- Rollback: prisma/rollbacks/20261218110000_clinic_working_days_hospital_ownership.down.sql
-- (refuses while any row has a hospital).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.clinic_working_days ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE public.clinic_working_days DROP CONSTRAINT clinic_working_days_pkey;
ALTER TABLE public.clinic_working_days ADD CONSTRAINT clinic_working_days_pkey PRIMARY KEY (id);

ALTER TABLE public.clinic_working_days ADD COLUMN hospital_id uuid;
ALTER TABLE public.clinic_working_days
  ADD CONSTRAINT clinic_working_days_hospital_id_fkey FOREIGN KEY (hospital_id)
  REFERENCES public.hospitals (id) ON UPDATE CASCADE ON DELETE RESTRICT;

-- The platform-wide default week: one row per day, as before.
CREATE UNIQUE INDEX clinic_working_days_legacy_day_key
  ON public.clinic_working_days (day) WHERE hospital_id IS NULL;
-- Each hospital's week: one row per (hospital, day).
CREATE UNIQUE INDEX clinic_working_days_hospital_day_key
  ON public.clinic_working_days (hospital_id, day);

CREATE TRIGGER hospitalscope_working_day_trg
  BEFORE UPDATE OF hospital_id ON public.clinic_working_days
  FOR EACH ROW EXECUTE FUNCTION public.prevent_tenant_scope_reassignment('hospital_id');

ALTER TABLE public.clinic_working_days ENABLE ROW LEVEL SECURITY;

-- Read: system and platform read every row; a hospital reads its own week
-- and the platform-wide default (hospital_id IS NULL); other scopes nothing.
CREATE POLICY clinic_working_days_read ON public.clinic_working_days FOR SELECT
  USING (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN true
      WHEN 'hospital' THEN hospital_id IS NULL OR hospital_id = (SELECT app_rls.current_hospital_id())
      ELSE false
    END
  );

-- Write: system and platform write every row; a hospital writes only its own
-- week, never the default and never another hospital's.
CREATE POLICY clinic_working_days_insert ON public.clinic_working_days FOR INSERT
  WITH CHECK (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN true
      WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
      ELSE false
    END
  );

CREATE POLICY clinic_working_days_update ON public.clinic_working_days FOR UPDATE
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

CREATE POLICY clinic_working_days_delete ON public.clinic_working_days FOR DELETE
  USING (
    CASE (SELECT app_rls.scope())
      WHEN 'system' THEN true
      WHEN 'platform' THEN true
      WHEN 'hospital' THEN hospital_id = (SELECT app_rls.current_hospital_id())
      ELSE false
    END
  );

CREATE POLICY signed_tenant_context ON public.clinic_working_days AS RESTRICTIVE FOR ALL
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);

COMMIT;
