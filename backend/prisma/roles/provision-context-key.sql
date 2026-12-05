-- ════════════════════════════════════════════════════════════════════════
-- Tenant-context signing key — install / rotate (operator step, not a
-- migration). Owner decision D-01; docs/multi-hospital/DATABASE_ROLES.md §6.
-- ════════════════════════════════════════════════════════════════════════
--
-- The application signs its Row-Level Security context with
-- DATABASE_CONTEXT_KEY; the database verifies with the copy installed here,
-- in the owner-only app_rls_private.context_key (migration
-- 20261205190000_signed_tenant_context). Until a key is installed the
-- database does NOT enforce signing, and a production application refuses
-- to boot (src/shared/database/prisma.service.ts). Once one is installed,
-- every unsigned or forged context sees and writes nothing.
--
-- Run as the migration/owner role, AFTER `npm run db:deploy`, with psql.
-- The key is passed as a psql variable — from the secret store, never typed
-- into a file or committed — and must be the very value the application's
-- DATABASE_CONTEXT_KEY holds (base64, >= 32 bytes):
--
--   psql "<owner connection>" -v ON_ERROR_STOP=1 \
--        -v context_key="$DATABASE_CONTEXT_KEY" -f provision-context-key.sql
--
-- It prints the key id (hex of the first 8 bytes of SHA-256(key)); the
-- application logs the same id at boot. Idempotent: installing an installed
-- key changes nothing.
--
-- ROTATION (no downtime; two keys verify during the overlap):
--   1. Install the NEW key with this script (old and new now both verify).
--   2. Roll every application instance to DATABASE_CONTEXT_KEY = new key.
--   3. Retire the OLD key by id (a retired key never verifies again and can
--      never be reinstated):
--        psql "<owner connection>" -v ON_ERROR_STOP=1 \
--             -v context_key="$NEW_KEY" -v retire_key_id=<old key id> -f provision-context-key.sql
-- Every install and retirement is recorded in
-- app_rls_private.privileged_operations (who, when, from where, which key id).
-- Revoking enforcement is not an operation this script offers: deleting
-- every row of app_rls_private.context_key would, and needs the owner.

\set ON_ERROR_STOP 1

SELECT app_rls_private.install_context_key(decode(:'context_key', 'base64')) AS installed_key_id;

\if :{?retire_key_id}
SELECT app_rls_private.retire_context_key(:'retire_key_id');
\endif

SELECT key_id, installed_at, installed_by, retired_at
  FROM app_rls_private.context_key ORDER BY installed_at;
