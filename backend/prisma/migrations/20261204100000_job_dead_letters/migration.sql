-- Durable dead letters (ADR-051, #137; RM M30.1).
--
-- A run that exhausted its retry policy used to live in a per-process list
-- capped at 100, invisible to every other replica and gone on restart. It is
-- now a row, so every API instance sees the same records and a restart
-- loses none.
--
-- Platform operations data, not hospital data: no hospital_id and no RLS
-- policy, classified like `platform_settings` (RLS_DESIGN.md, Appendix A —
-- Internal/system). The restricted runtime role reaches it through the
-- schema's default privileges (SELECT, INSERT, UPDATE, DELETE on new
-- tables), as it reaches `platform_settings`; no grant is added here. A
-- defence-in-depth platform/system-scope policy is an open follow-up
-- (ADR-051) that needs a database-owner decision.
-- Generated DDL first, then hand-written constraints Prisma cannot express.

-- CreateTable
CREATE TABLE "job_dead_letters" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "job" VARCHAR(100) NOT NULL,
    "trigger" VARCHAR(16) NOT NULL,
    "attempts" INTEGER NOT NULL,
    "error" VARCHAR(1000) NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "failed_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replayed_at" TIMESTAMPTZ(3),
    "replayed_by" UUID,
    "replay_correlation_id" VARCHAR(128),

    CONSTRAINT "job_dead_letters_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "job_dead_letters_failed_at_idx" ON "job_dead_letters"("failed_at");

-- CreateIndex
CREATE INDEX "job_dead_letters_job_failed_at_idx" ON "job_dead_letters"("job", "failed_at");

-- AddForeignKey
ALTER TABLE "job_dead_letters" ADD CONSTRAINT "job_dead_letters_replayed_by_fkey" FOREIGN KEY ("replayed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ── Hand-written ─────────────────────────────────────────────────────────

-- Vocabulary and bounds the application already promises, restated where a
-- direct write cannot bypass them. `error` holds a classification (error
-- class, code, constraint names — classifyFailure), never message text; the
-- column type bounds it.
ALTER TABLE "job_dead_letters"
  ADD CONSTRAINT "job_dead_letters_trigger_check" CHECK (trigger IN ('schedule', 'manual', 'replay')),
  ADD CONSTRAINT "job_dead_letters_attempts_check" CHECK (attempts >= 1),
  -- A claim sets the time and the correlation id together, and a release
  -- clears them together; `replayed_by` may become NULL later (user deleted).
  ADD CONSTRAINT "job_dead_letters_replay_check"
    CHECK ((replayed_at IS NULL) = (replay_correlation_id IS NULL));
