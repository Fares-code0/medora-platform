-- migration-risk: reviewed
-- risk: adds one table and names it in one row of retention_policies; no other row changes. The previous release edits a message without writing to the table, so an edit it makes keeps no earlier text
-- lock-impact: SHARE ROW EXCLUSIVE on messages and users for the two foreign keys of a new, empty table (no scan); lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 and 16: fresh install, upgrade with an edited message, rollback clean and refused, re-apply (test/db-derived-state.e2e-spec.ts)
--
-- "Full history is retained for audit" (frontend/UX_ARCHITECTURE.md 2.8): an
-- edit within the five minutes replaced the text of the message. From now on
-- the edit also keeps the text it replaces, in `message_revisions`, in the same
-- transaction. Texts replaced before this migration cannot be recovered.
--
-- What the database holds, for a role that Row-Level Security binds:
--
--  * INSERT: the author of the message, for their own account, with the text the
--    message has at that moment, and only in a conversation that the author may
--    open and that is still open. These are the rules of an edit
--    (`messages_care_thread_open`, `messages_care_thread_guard`).
--  * No UPDATE and no DELETE policy: an earlier text stays as it was. A row goes
--    only together with its message.
--  * No SELECT policy, for any scope: no function of the application reads the
--    earlier texts, and who may read them would need a decision and a migration.
--    So an INSERT must not ask for the row back (no RETURNING).
--
-- Default privileges give the runtime role the table like any other; without a
-- policy those privileges return and change nothing.
--
-- Rollback: prisma/rollbacks/20261231110300_message_revisions.down.sql
-- (refuses while an earlier text is stored).
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.message_revisions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL,
  body text NOT NULL,
  replaced_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  replaced_by uuid,
  CONSTRAINT message_revisions_pkey PRIMARY KEY (id),
  CONSTRAINT message_revisions_message_id_fkey
    FOREIGN KEY (message_id) REFERENCES public.messages (id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT message_revisions_replaced_by_fkey
    FOREIGN KEY (replaced_by) REFERENCES public.users (id) ON UPDATE CASCADE ON DELETE SET NULL
);
CREATE INDEX message_revisions_message_id_replaced_at_idx ON public.message_revisions (message_id, replaced_at);

ALTER TABLE public.message_revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY signed_tenant_context ON public.message_revisions AS RESTRICTIVE
  USING ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL)
  WITH CHECK ((SELECT NULLIF(app_rls.context_ok(), false)) IS NOT NULL);
CREATE POLICY message_revisions_insert ON public.message_revisions FOR INSERT WITH CHECK (
  replaced_by = (SELECT app_rls.current_user_id())
  AND EXISTS (
    SELECT 1 FROM public.messages m
     WHERE m.id = message_revisions.message_id
       AND m.author_id = message_revisions.replaced_by
       AND m.deleted_at IS NULL
       AND m.body = message_revisions.body
       AND app_rls.care_thread_open(m.conversation_id)
       AND EXISTS (SELECT 1 FROM app_rls.readable_threads_ctx((SELECT app_rls.scope()),
                     (SELECT app_rls.current_user_id()), (SELECT app_rls.current_hospital_id()),
                     (SELECT app_rls.current_patient_id()), ARRAY[m.conversation_id]))));

UPDATE public.retention_policies
   SET data_location = replace(data_location, 'conversations, messages,', 'conversations, messages, message_revisions,')
 WHERE category = 'messages';

COMMIT;
