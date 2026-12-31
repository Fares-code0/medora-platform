-- migration-risk: reviewed
-- risk: recreates one trigger on platform_settings with a WHEN condition; no column, row, constraint, index or policy is changed. Every update that changes a value, or that names an editor, is stamped as before
-- lock-impact: ACCESS EXCLUSIVE on platform_settings (at most 11 rows) for a catalogue change; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, rollback, last editor deleted (test/db-derived-state.e2e-spec.ts)
--
-- #389: updated_at is the slice's revision, which PATCH /platform-settings
-- compares to refuse a stale edit. Deleting the account that last wrote a slice
-- sets updated_by to NULL (ON DELETE SET NULL); that is an UPDATE, so the
-- trigger moved the revision and the next administrator to save got a conflict
-- for a change nobody had made.
--
-- The trigger now ignores exactly that update: the editor becomes NULL and the
-- value is the same.
--
-- Rollback: prisma/rollbacks/20261231080300_platform_settings_revision_on_erasure.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER platform_settings_set_updated_at ON public.platform_settings;
CREATE TRIGGER platform_settings_set_updated_at
  BEFORE UPDATE ON public.platform_settings
  FOR EACH ROW
  WHEN (NOT (
    OLD.updated_by IS NOT NULL
    AND NEW.updated_by IS NULL
    AND NEW.value IS NOT DISTINCT FROM OLD.value
  ))
  EXECUTE FUNCTION public.set_updated_at();

COMMIT;
