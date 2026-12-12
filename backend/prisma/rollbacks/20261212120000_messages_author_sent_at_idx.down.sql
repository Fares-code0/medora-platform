-- Rollback of 20261212120000_messages_author_sent_at_idx (#273).
-- Safe at any time: only a derived index is removed.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS "messages_author_id_sent_at_idx";
COMMIT;
