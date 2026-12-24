-- migration-risk: reviewed
-- risk: widens one nullable varchar from 20 to 30 on the partitioned audit_events; PostgreSQL changes the catalogue only (no table or index rewrite, no scan), and no index, policy, trigger or grant depends on the length
-- lock-impact: ACCESS EXCLUSIVE on audit_events and every partition for the catalogue change: audit reads and writes, and the requests that depend on them, wait for its duration; lock_timeout 5s per lock (parent and partitions are locked in turn), so it fails instead of queueing behind a long transaction; deploy in a quiet window
-- rehearsal: disposable PostgreSQL 19 and 16; on 19 with 400k synthetic rows (99 MB): 85 ms including psql start, every partition's relfilenode unchanged, policies, indexes, triggers and grants identical before and after; rollback on the same rows 1.8 s, and refused while a 30-character code is stored
--
-- #414: `roles.code` holds up to 30 characters and a custom role may use them
-- all, but `audit_events.actor_role`, which the attribution trigger
-- (20261205121000) fills from it, held 20. For an account with a longer role
-- code no audit row could be written, and an audited read or change refuses to
-- continue without one.
--
-- The column is widened to its source's width. The type of a partitioned table's
-- column changes on the parent and every partition together, and a partition
-- created later copies the parent. A partition that was detached before this
-- migration keeps 20 and must be widened before it is attached again. No value, index, policy, trigger or
-- privilege changes, and no value is shortened anywhere.
--
-- Rollback: prisma/rollbacks/20261223100000_audit_actor_role_width.down.sql
-- (refuses while any stored code is longer than 20).
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.audit_events ALTER COLUMN actor_role TYPE varchar(30);

COMMIT;
