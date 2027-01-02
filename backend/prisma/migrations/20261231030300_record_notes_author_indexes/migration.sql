-- migration-risk: reviewed
-- risk: two plain indexes on record_notes; no row, constraint or policy changes, and dropping them loses nothing
-- lock-impact: SHARE on record_notes for both builds: note inserts and updates wait, reads continue; lock_timeout 5s, so it fails instead of queueing. On a large table build them first with CREATE INDEX CONCURRENTLY IF NOT EXISTS, outside a transaction; this migration then does nothing
-- rehearsal: disposable PostgreSQL 19 and 16, 400,000 synthetic notes: 385 ms and 430 ms
--
-- #19 (cost of the row policies on list endpoints): the doctor dashboard reads
-- `record_notes` by its author, which had no index, so each load read the whole
-- table. With row policies on, PostgreSQL also checked every medical record of
-- the database first.
--   * the action queue: the author's unsigned notes, oldest first;
--   * recent activity: the author's last signed notes.
-- Restricted role, 200,000 records and 400,000 notes, PostgreSQL 19: 440 ms and
-- 471 ms before, 8 ms each after.
--
-- Rollback: prisma/rollbacks/20261231030300_record_notes_author_indexes.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX IF NOT EXISTS record_notes_author_unsigned_idx
  ON public.record_notes (author_id, authored_at) WHERE signed = false AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS record_notes_author_id_signed_at_idx
  ON public.record_notes (author_id, signed_at);

-- IF NOT EXISTS would accept an index left INVALID by an interrupted
-- CREATE INDEX CONCURRENTLY. Fail instead.
DO $assert$
BEGIN
  IF (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
       WHERE i.indrelid = 'public.record_notes'::regclass AND i.indisvalid AND i.indisready
         AND c.relname IN ('record_notes_author_unsigned_idx', 'record_notes_author_id_signed_at_idx')) <> 2 THEN
    RAISE EXCEPTION 'a record_notes author index exists but is not valid: DROP INDEX CONCURRENTLY it and re-run'
      USING ERRCODE = '55000';
  END IF;
END
$assert$;

COMMIT;
