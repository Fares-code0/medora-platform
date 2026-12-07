-- ADR-059 (owner decision 3, Break-Glass): the retrospective review of an
-- Emergency Override keeps the reviewer's note. `POST /exceptional-access/
-- :id/review` has always accepted a `note`, but nothing stored it, so the
-- review recorded an outcome with no reasoning. Nullable, written once with
-- `reviewed_at` (enforced by 20261206162000's lifecycle guard). No backfill.
BEGIN;

ALTER TABLE "exceptional_access_grants" ADD COLUMN "review_note" TEXT;

COMMIT;
