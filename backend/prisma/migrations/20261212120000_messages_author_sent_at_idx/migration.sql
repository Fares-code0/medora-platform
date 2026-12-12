-- #273: messages (author_id, sent_at) for the report snapshot's messages metric.
--
-- `SnapshotRepository.messagesByWeekday` runs
--   WHERE author_id = $1 AND sent_at >= $2 AND sent_at < $3
-- Until now `messages` had no index on author_id, so the planner walked
-- messages_conversation_id_sent_at_idx and filtered on author_id (every
-- conversation's rows were read and discarded). This index serves the query
-- directly. The application's soft-delete extension adds `deleted_at IS NULL`
-- to the query; it stays a cheap filter on the few rows the index returns, so
-- the index is not partial. EXPLAIN evidence: backend/docs/PERFORMANCE.md
-- (2026-12-12 section).
--
-- Write cost: one more btree (uuid + timestamptz) maintained on every message
-- insert and on author_id / sent_at updates.
--
-- LOCKING: CREATE INDEX (non-concurrent) takes a SHARE lock on `messages` for
-- the whole build, so message inserts/updates/deletes wait (reads continue).
-- lock_timeout makes this migration fail fast rather than queue behind a long
-- writer (which would itself block every later writer). On a large production
-- table the operator may instead build it without blocking writers, OUTSIDE a
-- transaction and BEFORE deploying this migration:
--     CREATE INDEX CONCURRENTLY IF NOT EXISTS "messages_author_id_sent_at_idx"
--       ON "messages" ("author_id", "sent_at");
-- Trade-off: slower, two table scans, and an interrupted build leaves an
-- INVALID index (DROP INDEX CONCURRENTLY it and re-run). The IF NOT EXISTS
-- below then makes this migration a no-op. The repository keeps this migration
-- transactional so a failure leaves nothing behind (cf. 20261205160000, which
-- is CONCURRENTLY and must stand alone).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS "messages_author_id_sent_at_idx" ON "messages" ("author_id", "sent_at");

-- IF NOT EXISTS would silently accept an index left INVALID by an interrupted
-- CREATE INDEX CONCURRENTLY run by an operator (see above). Fail instead.
DO $assert$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'messages_author_id_sent_at_idx'
       AND c.relnamespace = 'public'::regnamespace
       AND i.indisvalid AND i.indisready
  ) THEN
    RAISE EXCEPTION 'messages_author_id_sent_at_idx exists but is not valid (interrupted CREATE INDEX CONCURRENTLY?): DROP INDEX CONCURRENTLY it and re-run'
      USING ERRCODE = '55000';
  END IF;
END
$assert$;

COMMIT;
