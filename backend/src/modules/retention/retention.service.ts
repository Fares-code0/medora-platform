/**
 * Retention dry-run (D-07, ADR-058). NON-DESTRUCTIVE: this service has no
 * method that deletes, anonymises or archives anything, and the database it
 * calls has no execute mode (`retention_evaluations.mode = 'dry_run'` CHECK).
 *
 * One category per run. The evaluation itself is `public.retention_dry_run`
 * (SQL): it counts under the caller's own tenant context, records one
 * append-only evaluation, and is idempotent per (category, run key).
 */

import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../shared/database';

export interface RetentionReportRow {
  readonly category: string;
  readonly evaluationId: string;
  readonly runKey: string;
  readonly evaluatedAt: Date;
  readonly policyState: string;
  readonly categoryLegalHold: boolean;
  readonly hospitalId: string | null;
  readonly sourceTable: string;
  readonly total: number;
  readonly held: number;
  /** null while the policy has no approved period: there is no candidate set. */
  readonly candidates: number | null;
  readonly oldestAt: Date | null;
}

interface RawRow {
  category: string;
  evaluation_id: string;
  run_key: string;
  evaluated_at: Date;
  policy_state: string;
  category_legal_hold: boolean;
  hospital_id: string | null;
  source_table: string;
  total_count: bigint;
  held_count: bigint;
  candidate_count: bigint | null;
  oldest_at: Date | null;
}

@Injectable()
export class RetentionService {
  constructor(private readonly prisma: PrismaService) {}

  async categories(): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ category: string }[]>`
      SELECT category FROM public.retention_policies ORDER BY category`;
    return rows.map((row) => row.category);
  }

  /** Evaluates one category; returns the evaluation id (the existing one on a retry of the same run key). */
  async dryRun(category: string, runKey: string = randomUUID(), now?: Date): Promise<string> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT public.retention_dry_run(${category}, ${runKey}, ${now ?? null}::timestamptz) AS id`;
    const id = rows[0]?.id;
    if (id === undefined) throw new Error('retention_dry_run returned no evaluation');
    return id;
  }

  async report(evaluationId: string): Promise<RetentionReportRow[]> {
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      SELECT e.category, e.id AS evaluation_id, e.run_key, e.evaluated_at, e.policy_state,
             e.category_legal_hold, i.hospital_id, i.source_table, i.total_count, i.held_count,
             i.candidate_count, i.oldest_at
        FROM public.retention_evaluations e
        LEFT JOIN public.retention_evaluation_items i ON i.evaluation_id = e.id
       WHERE e.id = ${evaluationId}::uuid
       ORDER BY i.source_table, i.hospital_id NULLS FIRST`;
    return rows.map((row) => ({
      category: row.category,
      evaluationId: row.evaluation_id,
      runKey: row.run_key,
      evaluatedAt: row.evaluated_at,
      policyState: row.policy_state,
      categoryLegalHold: row.category_legal_hold,
      hospitalId: row.hospital_id,
      sourceTable: row.source_table,
      total: Number(row.total_count),
      held: Number(row.held_count),
      candidates: row.candidate_count === null ? null : Number(row.candidate_count),
      oldestAt: row.oldest_at,
    }));
  }
}
