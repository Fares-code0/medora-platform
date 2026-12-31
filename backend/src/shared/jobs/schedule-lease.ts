/**
 * Execution leases for inline schedules (#138, ADR-052).
 *
 * The inline driver's timers are process-local, so every replica with
 * `JOBS_ENABLED=true` fires every schedule. Before a scheduled run starts,
 * the driver claims the run's **slot**, which is the instant on the shared
 * epoch grid that `nextRunAfter` computed for it, so every replica names the
 * same slot for the same tick. Only the replica whose claim succeeds runs it.
 *
 * ## The rules (enforced by the store, in one serialized statement per job)
 *
 * 1. **One winner per slot.** `(job, slot)` is unique; a second claim of the
 *    same slot never succeeds, whether the first owner is still running,
 *    finished, or crashed. A slot is therefore **never re-run**, even after
 *    its owner died mid-run.
 * 2. **No overlap.** A claim is refused while another lease of the same job
 *    is unfinished and unexpired, so a run that outlasts its interval makes
 *    the next slot(s) skip rather than start a second copy beside it.
 * 3. **No late catch-up.** A claim is refused for a slot older than one
 *    already claimed for that job, so a replica whose timer fired very late
 *    cannot run a stale slot after a newer one.
 * 4. **Expiry is the crash detector.** The owner renews its lease while the
 *    run lasts (`renew`) and marks it finished at the end (`finish`). A
 *    crashed owner stops renewing; its lease stops blocking rule 2 at most
 *    `ttlMs` after its last renewal, and the next slot after that runs.
 * 5. **An expired lease belongs to whoever takes it first.** Its owner takes it
 *    again by renewing (an outage, not a crash), or another replica claims a
 *    newer slot. Never both: the store serializes the two. An owner that finds
 *    a newer slot has lost the lease for good and ends its run. What can
 *    overlap until it finds out is in PRODUCTION_SETUP §3.4.
 *
 * A slot that no replica claims (every scheduler was down at that instant,
 * or rule 2 or 3 refused it) is **skipped, not caught up**: the next slot
 * runs as usual. Every registered sweep selects its work by predicate, so
 * the skipped slot's work is picked up by the next run (PRODUCTION_SETUP §3).
 *
 * Manual runs and replays carry no slot and take no lease.
 */

import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';

/** The lease a claim takes; renewed at a third of it while the run lasts. */
export const SCHEDULE_LEASE_TTL_MS = 30_000;
export const SCHEDULE_LEASE_RENEW_MS = 10_000;

/** Finished or expired lease rows older than this are deleted (bounded growth). */
export const SCHEDULE_LEASE_RETENTION_DAYS = 7;

export abstract class ScheduleLeaseStore {
  /**
   * Claims `(job, slot)` for `owner`. `true` only for the one caller that
   * must run the slot; `false` for every other claimant and for a claim the
   * rules above refuse. Throws when the store is unreachable: the caller then
   * does not run (fail closed: no lease, no run).
   */
  abstract claim(job: string, slot: Date, owner: string, ttlMs: number): Promise<boolean>;

  /**
   * Extends `owner`'s unfinished lease, also one that has expired. `false` once
   * a newer slot of the job was claimed, or if `owner` holds no such lease.
   * Throws when the store is unreachable: that says nothing about the lease.
   */
  abstract renew(job: string, slot: Date, owner: string, ttlMs: number): Promise<boolean>;

  /** Marks `owner`'s lease finished, so it no longer blocks the next slot. */
  abstract finish(job: string, slot: Date, owner: string): Promise<void>;

  /**
   * Deletes up to `batchSize` leases whose slot is older than `cutoff` and
   * that are finished or expired. Never deletes a live lease.
   */
  abstract purgeOlderThan(cutoff: Date, batchSize: number): Promise<number>;
}

/** A label for this process: host (the pod name in a cluster), pid, random suffix. */
export function scheduleLeaseInstanceId(): string {
  return `${hostname()}:${String(process.pid)}:${randomUUID().slice(0, 8)}`.slice(0, 128);
}

export interface ScheduleLeaseOptions {
  readonly store: ScheduleLeaseStore;
  readonly instanceId?: string;
  readonly ttlMs?: number;
  readonly renewEveryMs?: number;
}
