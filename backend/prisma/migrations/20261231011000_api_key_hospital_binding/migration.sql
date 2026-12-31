-- migration-risk: reviewed
-- risk: adds five nullable columns to api_keys, two CHECKs every existing row meets (all five are NULL), three foreign keys, two indexes and one trigger; no existing column, policy or row is changed or backfilled
-- duplicates: none possible: the one unique index is on a new column that is NULL in every row
-- lock-impact: ACCESS EXCLUSIVE on api_keys (an administration table of a few rows; no rewrite) and SHARE ROW EXCLUSIVE on hospitals and users while the foreign keys are added; lock_timeout 5s
-- rehearsal: disposable PostgreSQL 19 (fresh install; upgrade of a seeded database; rollback)
--
-- #411 (OD-003): every API key belongs to one hospital and has an owner, scopes
-- and an end date. This is the storage and the rule the database keeps.
--
--   * A key has all four of hospital_id, owner_id, scopes and expires_at, or
--     none. A key with none was issued before this change: it can be listed and
--     revoked, and the application never accepts it.
--   * What a key is cannot change after it is issued: its hospital, owner,
--     scopes, secret and the key it replaces. Its end date can only move
--     earlier, which is what the overlap of a rotation needs. To give a key
--     more, issue another.
--   * A revoked key stays revoked. This holds for every key, also one issued
--     before this change.
--   * rotated_from_id is the key a rotation replaces: of the same hospital and
--     owner, and replaced once.
--   * The scope names, the longest lifetime, the overlap and the rate limits
--     are not decided yet, so nothing here states them. No route accepts a key.
--   * RLS: unchanged. The table stays readable for system and platform only.
--
-- Rollback: prisma/rollbacks/20261231011000_api_key_hospital_binding.down.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "api_keys" ADD COLUMN     "expires_at" TIMESTAMPTZ(3),
ADD COLUMN     "hospital_id" UUID,
ADD COLUMN     "owner_id" UUID,
ADD COLUMN     "rotated_from_id" UUID,
ADD COLUMN     "scopes" TEXT[];

ALTER TABLE "api_keys"
  ADD CONSTRAINT "api_keys_binding_complete" CHECK (
    num_nulls(hospital_id, owner_id, scopes, expires_at) IN (0, 4)
    AND (rotated_from_id IS NULL OR hospital_id IS NOT NULL)
  ),
  ADD CONSTRAINT "api_keys_scopes_not_empty" CHECK (cardinality(scopes) > 0);

CREATE UNIQUE INDEX "api_keys_rotated_from_id_key" ON "api_keys"("rotated_from_id");
CREATE INDEX "api_keys_hospital_id_idx" ON "api_keys"("hospital_id");
CREATE INDEX "api_keys_owner_id_idx" ON "api_keys"("owner_id");

ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_hospital_id_fkey" FOREIGN KEY ("hospital_id") REFERENCES "hospitals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_rotated_from_id_fkey" FOREIGN KEY ("rotated_from_id") REFERENCES "api_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION public.api_keys_binding_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.rotated_from_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.api_keys k
       WHERE k.id = NEW.rotated_from_id
         AND k.hospital_id = NEW.hospital_id AND k.owner_id = NEW.owner_id
    ) THEN
      RAISE EXCEPTION 'api_keys: a key replaces a key of the same hospital and owner' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.hospital_id, NEW.owner_id, NEW.scopes, NEW.rotated_from_id, NEW.prefix, NEW.key_hash)
     IS DISTINCT FROM
     (OLD.hospital_id, OLD.owner_id, OLD.scopes, OLD.rotated_from_id, OLD.prefix, OLD.key_hash) THEN
    RAISE EXCEPTION 'api_keys: the binding and the secret of a key are fixed when it is issued' USING ERRCODE = '23514';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND (NEW.expires_at < OLD.expires_at) IS NOT TRUE THEN
    RAISE EXCEPTION 'api_keys: the end date of a key can only move earlier' USING ERRCODE = '23514';
  END IF;
  IF OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'api_keys: a revoked key stays revoked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION public.api_keys_binding_guard() FROM PUBLIC;

CREATE TRIGGER api_keys_binding_guard
  BEFORE INSERT OR UPDATE ON public.api_keys
  FOR EACH ROW EXECUTE FUNCTION public.api_keys_binding_guard();

COMMIT;
