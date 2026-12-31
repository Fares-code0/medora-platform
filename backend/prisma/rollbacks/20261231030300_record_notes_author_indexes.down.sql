-- Rollback of 20261231030300_record_notes_author_indexes (#19).
-- Safe at any time: only two derived indexes are removed.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP INDEX IF EXISTS public.record_notes_author_unsigned_idx;
DROP INDEX IF EXISTS public.record_notes_author_id_signed_at_idx;
COMMIT;
