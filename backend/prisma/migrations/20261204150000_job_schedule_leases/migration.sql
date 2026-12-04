-- Execution leases for inline schedules (#138, ADR-052; RM M30.1).
--
-- Inline timers are process-local, so every replica with JOBS_ENABLED=true
-- fires every schedule. Each fire now claims its occurrence first:
-- `INSERT … ON CONFLICT (job_name, slot_start) DO NOTHING RETURNING`, and
-- only the replica whose insert returned a row runs the job. Every replica
-- computes the same `slot_start` from the epoch grid (`nextRunAfter`), so a
-- slot has exactly one winner, including across a rolling deploy.
--
-- Platform operations data, not hospital data: a job name, a slot time and
-- an instance label (host name, pid, random suffix). No hospital_id and no
-- RLS policy, classified like `job_dead_letters` (RLS_DESIGN.md, Appendix A
-- — Internal/system). The restricted runtime role reaches it through the
-- schema's default privileges (SELECT, INSERT, UPDATE, DELETE on new
-- tables), which are exactly the four it uses: INSERT … RETURNING (claim;
-- RETURNING needs SELECT), UPDATE (renew, finish) and DELETE (retention
-- sweep). No grant is added here.
-- Generated DDL first, then hand-written constraints Prisma cannot express.

-- CreateTable
CREATE TABLE "job_schedule_leases" (
    "job_name" VARCHAR(100) NOT NULL,
    "slot_start" TIMESTAMPTZ(3) NOT NULL,
    "owner_instance" VARCHAR(128) NOT NULL,
    "acquired_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "job_schedule_leases_pkey" PRIMARY KEY ("job_name","slot_start")
);

-- CreateIndex
CREATE INDEX "job_schedule_leases_slot_start_idx" ON "job_schedule_leases"("slot_start");


-- ── Hand-written ─────────────────────────────────────────────────────────

-- Every timestamp is the database's own `now()`, so these hold whatever the
-- replicas' clocks say.
ALTER TABLE "job_schedule_leases"
  ADD CONSTRAINT "job_schedule_leases_expiry_check" CHECK (expires_at >= acquired_at),
  ADD CONSTRAINT "job_schedule_leases_finished_check" CHECK (finished_at IS NULL OR finished_at >= acquired_at);
