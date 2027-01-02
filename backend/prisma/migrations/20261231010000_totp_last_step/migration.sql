-- migration-risk: reviewed
-- risk: adds one nullable column with no default to user_credentials and one CHECK on it (every row is NULL, so validation reads nothing that can fail); no existing column, constraint, index, policy or row is changed or backfilled
-- duplicates: none possible: no unique key or index is added
-- lock-impact: ACCESS EXCLUSIVE on user_credentials for the catalog change (nullable, no default: no table rewrite) and one scan to validate the new CHECK; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (fresh install; upgrade of a seeded database; rollback)
--
-- #413: an authenticator code is accepted once per account.
--
--   * totp_last_step is the 30-second time step (RFC 6238) of the last code the
--     account used. A code is accepted only for a later step, in one conditional
--     UPDATE, so of two requests with one code only one succeeds.
--   * NULL means that no code has been used with the current secret. The
--     application sets it back to NULL when it stores a new secret.
--   * It is a counter, not a secret: no code is stored.
--   * An older application version ignores the column.
--   * RLS: the table's existing policies cover the new column unchanged.
--
-- Rollback: prisma/rollbacks/20261231010000_totp_last_step.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "user_credentials" ADD COLUMN     "totp_last_step" INTEGER;

ALTER TABLE "user_credentials"
  ADD CONSTRAINT "user_credentials_totp_last_step_non_negative"
  CHECK ("totp_last_step" >= 0);

COMMIT;
