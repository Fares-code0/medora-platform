/**
 * `ScheduleLeaseStore` over `job_schedule_leases` (#138, ADR-052).
 *
 * Platform operations data (like `job_dead_letters`), readable and writable
 * only in an explicit, signed `system` scope (Row-Level Security, migration
 * 20261206101000, ADR-053), so every statement runs under `runAsSystem`
 * whatever scope the scheduler's caller holds. Every
 * time comparison uses the database's `now()`, never a replica's clock, so
 * clock skew between replicas cannot make a lease look expired early.
 *
 * ## Why a row per slot and not `pg_try_advisory_lock`
 *
 * A session advisory lock says "someone is running J now"; it cannot say
 * "slot S of J already ran". A replica whose timer fires after the winner
 * finished would take the free lock and run the slot a second time, and a
 * lock held on a pooled connection is lost or leaked with that connection.
 * The row is the record that the slot was taken, it survives the owner's
 * crash, and the unique key makes the claim one atomic insert.
 *
 * The claim does take a transaction-scoped advisory lock keyed by the job
 * name, for one reason: rules 2 and 3 (`schedule-lease.ts`) read other slots
 * of the same job, and two claims of *different* slots that ran concurrently
 * would each miss the other's uncommitted row. The lock serializes the claims
 * and renewals of one job only, is released at commit, and is never held during
 * a run.
 *
 * ## Why a renewal takes the same lock
 *
 * A renewal may take an expired lease again if no newer slot was claimed. With
 * the lock, a claim and that renewal run one after the other, and at READ
 * COMMITTED (the isolation level used here) the statement after the lock sees
 * what the first one committed: either the claim finds a live lease and is
 * refused, or the renewal finds the newer slot and is refused. Both read by
 * `job_name` and `slot_start`, which is the primary key.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../generated/prisma/client';
import { PrismaService, runAsSystem } from '../database';

import { ScheduleLeaseStore } from './schedule-lease';

/**
 * As long as a plain statement waits for a pooled connection by default, not
 * Prisma's 2 s, so that a busy pool alone does not cost a run its lease.
 */
const RENEWAL_TRANSACTION = { maxWait: 5_000 } as const;

@Injectable()
export class PrismaScheduleLeaseStore extends ScheduleLeaseStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  /** Held until the transaction ends. A statement of its own, so the next one reads after the wait. */
  private async lockJob(tx: Prisma.TransactionClient, job: string): Promise<void> {
    await tx.$queryRaw`
      SELECT pg_advisory_xact_lock(hashtextextended('medora:job-schedule-lease:' || ${job}::text, 0))::text AS locked`;
  }

  async claim(job: string, slot: Date, owner: string, ttlMs: number): Promise<boolean> {
    const ttl = Math.max(1, Math.floor(ttlMs));

    return runAsSystem(
      async () =>
        await this.prisma.$transaction(async (tx) => {
          await this.lockJob(tx, job);

          const rows = await tx.$queryRaw<{ owner_instance: string }[]>`
        INSERT INTO job_schedule_leases (job_name, slot_start, owner_instance, acquired_at, expires_at)
        SELECT ${job}, ${slot}, ${owner}, now(), now() + make_interval(secs => ${ttl}::double precision / 1000)
        WHERE NOT EXISTS (
          SELECT 1 FROM job_schedule_leases other
          WHERE other.job_name = ${job}
            AND other.slot_start <> ${slot}
            AND (
              (other.finished_at IS NULL AND other.expires_at > now())
              OR other.slot_start > ${slot}
            )
        )
        ON CONFLICT (job_name, slot_start) DO NOTHING
        RETURNING owner_instance`;

          return rows.length === 1;
        }),
    );
  }

  async renew(job: string, slot: Date, owner: string, ttlMs: number): Promise<boolean> {
    const ttl = Math.max(1, Math.floor(ttlMs));

    return runAsSystem(
      async () =>
        await this.prisma.$transaction(async (tx) => {
          await this.lockJob(tx, job);

          const count = await tx.$executeRaw`
        UPDATE job_schedule_leases AS mine
        SET expires_at = now() + make_interval(secs => ${ttl}::double precision / 1000)
        WHERE mine.job_name = ${job} AND mine.slot_start = ${slot} AND mine.owner_instance = ${owner}
          AND mine.finished_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM job_schedule_leases newer
            WHERE newer.job_name = ${job} AND newer.slot_start > ${slot}
          )`;

          return count === 1;
        }, RENEWAL_TRANSACTION),
    );
  }

  async finish(job: string, slot: Date, owner: string): Promise<void> {
    await runAsSystem(
      async () =>
        await this.prisma.$executeRaw`
      UPDATE job_schedule_leases
      SET finished_at = now()
      WHERE job_name = ${job} AND slot_start = ${slot} AND owner_instance = ${owner}
        AND finished_at IS NULL`,
    );
  }

  async purgeOlderThan(cutoff: Date, batchSize: number): Promise<number> {
    const limit = Math.max(1, Math.floor(batchSize));

    // Oldest first and bounded, like the dead-letter sweep; a live lease
    // (unfinished, unexpired) is never deleted, whatever its age.
    return runAsSystem(
      async () =>
        await this.prisma.$executeRaw`
      DELETE FROM job_schedule_leases
      WHERE (job_name, slot_start) IN (
        SELECT job_name, slot_start FROM job_schedule_leases
        WHERE slot_start < ${cutoff}
          AND (finished_at IS NOT NULL OR expires_at <= now())
        ORDER BY slot_start
        LIMIT ${limit}
      )`,
    );
  }
}
