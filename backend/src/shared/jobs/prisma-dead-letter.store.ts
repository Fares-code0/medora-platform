/**
 * `DeadLetterStore` over `job_dead_letters` (ADR-051, #137).
 *
 * The table is platform operations data, readable and writable only in an
 * explicit, signed `system` scope (Row-Level Security, migration
 * 20261206101000, ADR-053). Every statement here therefore runs under
 * `runAsSystem`, whatever scope the caller holds: a job runner (no request
 * scope) records a failure, and a Platform Admin's request — authorized by
 * the route guard — lists and replays. Nothing here is hospital data: the
 * row is a job name, counters, correlation ids and an error classification
 * (class, code, constraint identifiers; never message text).
 *
 * Every mutation that decides between concurrent callers is a single
 * conditional `UPDATE` — the database picks the winner, so the guarantee
 * holds across replicas, not only inside one process.
 */

import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import type { JobDeadLetter } from '../../generated/prisma/client';
import { PrismaService, runAsSystem } from '../database';

import { classifyFailure } from './dead-letter-redaction';
import {
  DEAD_LETTER_CAPACITY,
  DeadLetterStore,
  type DeadLetterInput,
  type ReplayClaim,
} from './dead-letter.store';
import type { DeadLetter, JobTrigger } from './job.types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class PrismaDeadLetterStore extends DeadLetterStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async record(input: DeadLetterInput): Promise<DeadLetter> {
    const row = await runAsSystem(async () => await this.prisma.db.jobDeadLetter.create({
      data: {
        id: randomUUID(),
        job: input.job.slice(0, 100),
        trigger: input.trigger,
        attempts: Math.max(1, input.attempts),
        error: classifyFailure(input.error),
        correlationId: input.correlationId.slice(0, 128),
        failedAt: input.failedAt,
      },
    }));

    return toDeadLetter(row);
  }

  async list(job?: string, includeReplayed = false): Promise<readonly DeadLetter[]> {
    const rows = await runAsSystem(async () => await this.prisma.db.jobDeadLetter.findMany({
      where: {
        ...(job === undefined ? {} : { job }),
        ...(includeReplayed ? {} : { replayedAt: null }),
      },
      orderBy: [{ failedAt: 'desc' }, { id: 'desc' }],
      take: DEAD_LETTER_CAPACITY,
    }));

    return rows.map(toDeadLetter);
  }

  async find(id: string): Promise<DeadLetter | null> {
    if (!UUID.test(id)) return null;

    const row = await runAsSystem(async () => await this.prisma.db.jobDeadLetter.findUnique({ where: { id } }));

    return row === null ? null : toDeadLetter(row);
  }

  async claimReplay(id: string, claim: ReplayClaim): Promise<DeadLetter | null> {
    if (!UUID.test(id)) return null;

    // `UPDATE … WHERE id = $1 AND replayed_at IS NULL RETURNING *`: under
    // READ COMMITTED a concurrent claimant blocks on the row lock, then
    // re-evaluates the predicate against the committed row and updates
    // nothing.
    const [row] = await runAsSystem(async () => await this.prisma.db.jobDeadLetter.updateManyAndReturn({
      where: { id, replayedAt: null },
      data: {
        replayedAt: new Date(),
        replayedBy: claim.userId,
        replayCorrelationId: claim.correlationId.slice(0, 128),
      },
    }));

    return row === undefined ? null : toDeadLetter(row);
  }

  async releaseReplay(id: string, claim: ReplayClaim): Promise<void> {
    if (!UUID.test(id)) return;

    await runAsSystem(async () => await this.prisma.db.jobDeadLetter.updateMany({
      where: { id, replayCorrelationId: claim.correlationId.slice(0, 128) },
      data: { replayedAt: null, replayedBy: null, replayCorrelationId: null },
    }));
  }

  async purgeOlderThan(cutoff: Date, batchSize: number): Promise<number> {
    const limit = Math.max(1, Math.floor(batchSize));

    // Oldest first, bounded by `LIMIT`: one statement never holds a lock
    // on more than a batch, and a second run simply continues.
    return runAsSystem(async () => await this.prisma.db.$executeRaw`
      DELETE FROM job_dead_letters
      WHERE id IN (
        SELECT id FROM job_dead_letters
        WHERE failed_at < ${cutoff}
        ORDER BY failed_at
        LIMIT ${limit}
      )`);
  }
}

function toDeadLetter(row: JobDeadLetter): DeadLetter {
  return {
    id: row.id,
    job: row.job,
    failedAt: row.failedAt,
    attempts: row.attempts,
    error: row.error,
    correlationId: row.correlationId,
    // Closed by CHECK; narrowed here rather than cast at every consumer.
    trigger: row.trigger as JobTrigger,
    replayedAt: row.replayedAt,
    replayedBy: row.replayedBy,
    replayCorrelationId: row.replayCorrelationId,
  };
}
