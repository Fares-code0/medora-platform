/**
 * Partition maintenance and retention — API §14, RM M28.5.
 *
 * > ✅ Verify: retention job drops only out-of-window partitions
 * > (clock-controlled test).
 *
 * ## Retention drops partitions; it never deletes rows
 *
 * ADR-007 R2 is explicit and the schema is built for it: `audit_events`
 * is `PARTITION BY RANGE (occurred_at)`, the app role holds no DELETE on
 * it, and a month leaves the ledger as a `DROP TABLE`. That is not a
 * performance choice — it is what makes the ledger append-only in the
 * only sense that matters, since a `DELETE … WHERE` is exactly the
 * statement an attacker would run to remove their own tracks.
 *
 * ## The window comes from the settings slice, not from a constant
 *
 * `retention.auditLogDays` (M24.2). A retention job with its own number
 * would enforce something different from what the panel shows an
 * administrator, which is the class of bug ADR-020 exists to prevent.
 *
 * ## Two safety rules, and each has cost the industry data before
 *
 * **A partition is dropped only when its whole month is older than the
 * window** — the *end* of the month, not its start. Dropping
 * `audit_events_2026_01` the moment 1 January leaves the window would
 * take 30 days of still-retained events with it.
 *
 * **The DEFAULT partition is never dropped.** It is the catch-all that
 * stops an insert outside every declared range from failing, so it can
 * hold events of any age — including today's. `partitions()` excludes it
 * by construction (it has no bound), and the name check refuses it.
 *
 * ## Dropping is PAUSED (owner decision, ADR-058)
 *
 * No audit partition is dropped by default. The sweep still creates the
 * months ahead, but a drop needs BOTH `AUDIT_PARTITION_DROP_ENABLED=true`
 * (exactly that string; anything else, including a typo, is "off") AND an
 * approved `audit_logs` delete policy in the database
 * (`audit_partition_drop_days()`), which `drop_audit_events_partition`
 * re-checks itself. Partitions that the old window would have dropped are
 * reported as `wouldHaveDropped`, and those that reach it within
 * `APPROACHING_DAYS` as `approaching`, so nobody finds out by surprise.
 *
 * ## Running it is M30.2's
 *
 * This is the work; the schedule is the registry's, which already lists
 * "retention purges". No timer is registered here — see
 * `OrphanSweepService` for the same rule and the same reason.
 */

import { Injectable, Logger } from '@nestjs/common';

import { ConfigService, PolicyService } from '../../../config';
import { AuditRepository } from '../repositories/audit.repository';

/** How many future months to keep ready. A year, as M5.10 seeded. */
export const MONTHS_AHEAD = 12;

/** A month ending within this many days after the window is listed as "approaching". */
export const APPROACHING_DAYS = 31;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface RetentionResult {
  readonly retentionDays: number;
  readonly created: readonly string[];
  readonly dropped: readonly string[];
  /**
   * Expired months this connection may not drop (H1): the application
   * runtime role never runs retention. The audit maintenance process
   * (`npm run audit:retention`) drops them.
   */
  readonly deferred: readonly string[];
  readonly kept: number;
  /**
   * Whether dropping is enabled at all (config gate AND database approval).
   * `false` is the default: nothing is dropped.
   */
  readonly dropEnabled: boolean;
  /** Why dropping is off, when it is: `config` or `not_approved`. */
  readonly dropPausedBy: 'config' | 'not_approved' | null;
  /** Months wholly past the window that were KEPT because dropping is paused (read-only report). */
  readonly wouldHaveDropped: readonly string[];
  /** Months that reach the window within `APPROACHING_DAYS`. */
  readonly approaching: readonly string[];
}

@Injectable()
export class AuditRetentionService {
  private readonly logger = new Logger(AuditRetentionService.name);

  constructor(
    private readonly audit: AuditRepository,
    private readonly policy: PolicyService,
    private readonly config: ConfigService,
  ) {}

  /** The administrator's configured window, in days. */
  async retentionDays(): Promise<number> {
    return (await this.policy.current()).auditLogDays;
  }

  /**
   * Creates the months ahead and drops the months wholly past the
   * window. `now` is a parameter so the test can control the clock.
   */
  async sweep(now = new Date(), window?: number): Promise<RetentionResult> {
    // `window`: a retention window the caller has already read strictly
    // (the audit retention command, which refuses rather than fall back).
    const retentionDays = window ?? (await this.retentionDays());
    const created: string[] = [];

    for (let offset = 0; offset < MONTHS_AHEAD; offset += 1) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      await this.audit.ensurePartition(month);
      created.push(partitionNameFor(month));
    }

    const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
    const approachingTo = new Date(cutoff.getTime() + APPROACHING_DAYS * DAY_MS);
    const partitions = await this.audit.partitions();
    const dropped: string[] = [];
    const deferred: string[] = [];
    const wouldHaveDropped: string[] = [];
    const approaching: string[] = [];

    // The gate. Two independent keys, both must be open, and any doubt is "closed":
    // the environment says exactly `true`, and the database holds an approved period.
    let approvedDays: number | null = null;
    let dropPausedBy: RetentionResult['dropPausedBy'] = null;
    if (this.config.env.AUDIT_PARTITION_DROP_ENABLED !== true) {
      dropPausedBy = 'config';
    } else {
      try {
        approvedDays = await this.audit.dropApprovedDays();
      } catch {
        approvedDays = null;
      }
      if (approvedDays === null || !Number.isInteger(approvedDays) || approvedDays <= 0) dropPausedBy = 'not_approved';
    }
    const dropEnabled = dropPausedBy === null && approvedDays !== null;
    // Never earlier than either window.
    const dropCutoff = new Date(now.getTime() - Math.max(retentionDays, approvedDays ?? 0) * DAY_MS);
    // Asked once, of the database itself: the same predicate the drop
    // function enforces, so the sweep never attempts what it would be refused.
    const entitled = await this.audit.retentionEntitled();
    // D-07: a legal hold on the audit ledger defers every drop (a partition
    // cannot be dropped around held rows). No hold exists today.
    const held = await this.audit.retentionHeld();

    for (const partition of partitions) {
      // The month's **end**, not its start. A partition still holding
      // retained events is not out of the window.
      const monthEnd = new Date(
        Date.UTC(partition.from.getUTCFullYear(), partition.from.getUTCMonth() + 1, 1),
      );

      if (monthEnd.getTime() > cutoff.getTime()) {
        if (monthEnd.getTime() <= approachingTo.getTime()) approaching.push(partition.name);
        continue;
      }

      // Paused (the default), or past the old window but not yet past the approved one: keep, and say so.
      if (!dropEnabled || monthEnd.getTime() > dropCutoff.getTime()) {
        wouldHaveDropped.push(partition.name);
        continue;
      }

      if (!entitled || held) {
        deferred.push(partition.name);
        continue;
      }

      await this.audit.dropPartition(partition.name);
      dropped.push(partition.name);
      this.logger.log(
        { partition: partition.name, retentionDays },
        'Dropped an audit partition older than the retention window',
      );
    }

    if (wouldHaveDropped.length > 0 || approaching.length > 0) {
      this.logger.warn(
        { wouldHaveDropped, approaching, retentionDays, dropEnabled, dropPausedBy },
        dropEnabled
          ? 'Audit partitions are past the retention window but inside the approved period, or are approaching it; kept'
          : 'Audit partition deletion is PAUSED (owner decision, ADR-058): these partitions are kept',
      );
    }

    if (held && deferred.length > 0) {
      this.logger.warn({ partitions: deferred }, 'Expired audit partitions kept: a legal hold is active on audit_logs');
    } else if (deferred.length > 0) {
      this.logger.warn(
        { partitions: deferred, retentionDays },
        'Expired audit partitions left for the audit maintenance role (npm run audit:retention)',
      );
    }

    return {
      retentionDays,
      created,
      dropped,
      deferred,
      kept: partitions.length - dropped.length,
      dropEnabled,
      dropPausedBy,
      wouldHaveDropped,
      approaching,
    };
  }
}

/** The name `create_audit_events_partition` gives a month. */
export function partitionNameFor(monthStart: Date): string {
  const year = String(monthStart.getUTCFullYear());
  const month = String(monthStart.getUTCMonth() + 1).padStart(2, '0');

  return `audit_events_${year}_${month}`;
}
