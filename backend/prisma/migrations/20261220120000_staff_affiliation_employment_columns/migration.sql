-- migration-risk: reviewed
-- risk: adds four nullable columns with no default to hospital_staff_affiliations and one CHECK on the new permission_labels column (every row is NULL, so validation reads nothing that can fail); no existing column, constraint, index, policy or row is changed, renamed, rewritten or backfilled
-- duplicates: none possible: no unique key or index is added
-- lock-impact: ACCESS EXCLUSIVE on hospital_staff_affiliations for the catalog changes (nullable, no default: no table rewrite) and one scan to validate the new CHECK against rows that are all NULL; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (localhost:5433): fresh install; upgrade of a database migrated to main (relfilenode unchanged: no rewrite); rollback (columns dropped, RLS and its 2 policies intact)
--
-- #383 Part A (D-261-05; owner decisions D2, D4, D5, D6 of 2026-12-20): the
-- per-hospital home for a staff member's employment details. Additive only.
--
--   * title varchar(80), presence_status presence_status, working_hours
--     varchar(80), permission_labels jsonb: all NULL, no default.
--   * NULL fallback: NULL means "not set for this hospital yet"; readers use
--     the matching staff_members column (title, status, working_hours,
--     permissions). Every existing affiliation stays NULL, so what any
--     screen shows is unchanged. New affiliations also start NULL (D4).
--   * The department is NOT added here: it is the existing
--     hospital_department_id (D2).
--   * permission_labels is display-only. It is not a permissions.code list
--     and nothing may authorize from it (authorization is user_permissions
--     and hospital role assignments).
--   * permission_labels is jsonb, not text[]: Prisma Client 7.10.1 reads a
--     NULL text[] as [] and cannot write NULL to a list, which would erase
--     "not set" (NULL) vs "set, no labels" ([]). Pinned by
--     test/staff-affiliation-permission-labels.e2e-spec.ts. The CHECK admits
--     only SQL NULL or a JSON array whose elements are all strings; the JSON
--     literal null, objects, scalars and non-string elements (nested arrays
--     included: the path is strict, since lax mode would unwrap them) are
--     refused.
--   * Nothing writes these columns yet, and no value is copied from
--     staff_members: the evidence-based copy (Part B) and removal of the old
--     columns (Part E) are blocked. Doctor-role staff rows are out of scope.
--   * RLS: the table's existing policies cover the new columns unchanged.
--
-- Rollback: prisma/rollbacks/20261220120000_staff_affiliation_employment_columns.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "hospital_staff_affiliations" ADD COLUMN     "permission_labels" JSONB,
ADD COLUMN     "presence_status" "presence_status",
ADD COLUMN     "title" VARCHAR(80),
ADD COLUMN     "working_hours" VARCHAR(80);

ALTER TABLE "hospital_staff_affiliations"
  ADD CONSTRAINT "hospital_staff_affiliations_permission_labels_check"
  CHECK (
    "permission_labels" IS NULL
    OR (
      jsonb_typeof("permission_labels") = 'array'
      AND NOT jsonb_path_exists("permission_labels", 'strict $[*] ? (@.type() != "string")')
    )
  );

COMMIT;
