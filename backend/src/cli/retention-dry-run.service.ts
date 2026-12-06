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

import { PrismaService } from '../shared/database';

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
  /** What a future job would do with the candidates: the approved action, else `none`. */
  readonly proposedAction: string;
  /** `category` (category-wide flag), `rows` (some rows are held by a hold), or `none`. */
  readonly holdStatus: 'category' | 'rows' | 'none';
  /** Why the category/source is or is not eligible. Never names a record. */
  readonly reason: string;
}

/**
 * Candidate records are reported as COUNTS (never row content or ids): that is what the dry run
 * is allowed to see. The proposed action and the reason are derived from the policy state alone.
 */
export function describeEligibility(input: {
  policyState: string;
  policyAction: string | null;
  categoryLegalHold: boolean;
  held: number;
  candidates: number | null;
}): Pick<RetentionReportRow, 'proposedAction' | 'holdStatus' | 'reason'> {
  const holdStatus = input.categoryLegalHold ? 'category' : input.held > 0 ? 'rows' : 'none';
  if (input.policyState === 'external') {
    return { proposedAction: 'none', holdStatus, reason: 'ineligible: held outside the application; the application has no action on it' };
  }
  if (input.policyState === 'retain') {
    return { proposedAction: 'none', holdStatus, reason: 'ineligible: the category is set to retain' };
  }
  if (input.policyState !== 'approved') {
    return { proposedAction: 'none', holdStatus, reason: 'ineligible: no approved action and period (pending owner approval)' };
  }
  const proposedAction = input.policyAction ?? 'none';
  if (input.categoryLegalHold) {
    return { proposedAction, holdStatus, reason: 'ineligible: the whole category is under legal hold' };
  }
  const candidates = input.candidates ?? 0;
  return {
    proposedAction,
    holdStatus,
    reason:
      candidates > 0
        ? `eligible: ${candidates} record(s) older than the approved period${input.held > 0 ? `; ${input.held} held record(s) excluded by legal hold` : ''}`
        : input.held > 0
          ? 'ineligible: every record past the period is excluded by a legal hold, or none is old enough'
          : 'ineligible: no record is older than the approved period',
  };
}

interface RawRow {
  policy_action: string | null;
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
      SELECT e.category, e.id AS evaluation_id, e.run_key, e.evaluated_at, e.policy_state, e.policy_action,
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
      ...describeEligibility({
        policyState: row.policy_state,
        policyAction: row.policy_action,
        categoryLegalHold: row.category_legal_hold,
        held: Number(row.held_count),
        candidates: row.candidate_count === null ? null : Number(row.candidate_count),
      }),
    }));
  }

  /**
   * The same evaluation WITHOUT recording it: calls the STABLE `retention_dry_run_rows`, which cannot
   * write (it runs in a READ ONLY transaction in the tests). Nothing is stored; there is no evaluation id.
   */
  async preview(category: string, now?: Date): Promise<RetentionReportRow[]> {
    const rows = await this.prisma.$queryRaw<{ res: PreviewResult }[]>`
      SELECT public.retention_dry_run_rows(${category}, ${now ?? null}::timestamptz) AS res`;
    const res = rows[0]?.res;
    if (res === undefined) throw new Error('retention_dry_run_rows returned nothing');
    return res.rows.map((item) => ({
      category: res.category,
      evaluationId: 'preview',
      runKey: 'preview',
      evaluatedAt: new Date(res.as_of),
      policyState: res.state,
      categoryLegalHold: res.category_hold,
      hospitalId: item.h,
      sourceTable: item.t,
      total: Number(item.total),
      held: Number(item.held),
      candidates: item.cand === null ? null : Number(item.cand),
      oldestAt: item.oldest === null ? null : new Date(item.oldest),
      ...describeEligibility({
        policyState: res.state,
        policyAction: res.action,
        categoryLegalHold: res.category_hold,
        held: Number(item.held),
        candidates: item.cand === null ? null : Number(item.cand),
      }),
    }));
  }
}

interface PreviewResult {
  category: string;
  state: string;
  action: string | null;
  category_hold: boolean;
  as_of: string;
  rows: { h: string | null; t: string; total: number | string; held: number | string; cand: number | string | null; oldest: string | null }[];
}
