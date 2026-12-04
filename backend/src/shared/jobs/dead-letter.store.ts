/**
 * Dead letters (RM M30.1's "dead-letter handling"; ADR-051, #137).
 *
 * > ✅ Verify: poisoned job lands in DLQ after N retries.
 *
 * A run that exhausted its retry policy lands here and stops. It does
 * **not** get re-queued on the next tick and it does not disappear: both
 * are ways of losing the fact that something is broken, and a sweep that
 * silently fails every fifteen minutes for a week is precisely the
 * failure this milestone's exit gate exists to make visible.
 *
 * ## A port, with a durable adapter
 *
 * `DeadLetterStore` is the injectable token the runner and the
 * administration screen depend on. The bound implementation is
 * `PrismaDeadLetterStore` (`job_dead_letters`), so a dead letter survives a
 * restart and every replica reads the same rows. `InMemoryDeadLetterStore`
 * is the same contract in a bounded array, for unit tests that must not
 * need a database.
 *
 * ## Replay is a claim, not a read-then-delete
 *
 * `claimReplay` is one conditional write; of N concurrent replays exactly
 * one receives the entry, the rest receive `null` — which the API reports
 * as the same 404 an unknown id has always produced. The entry is **kept**
 * with who replayed it and when, so the history outlives the replay.
 * `releaseReplay` is the compensating write for a replay whose re-enqueue
 * failed after the claim (see `JobsService.replay`).
 */

import { randomUUID } from 'node:crypto';

import { classifyFailure } from './dead-letter-redaction';
import type { DeadLetter, JobTrigger } from './job.types';

/** How many entries one listing returns: the newest, as it always did. */
export const DEAD_LETTER_CAPACITY = 100;

export interface DeadLetterInput {
  readonly job: string;
  readonly failedAt: Date;
  readonly attempts: number;
  /**
   * The thrown value, or anything. Only `classifyFailure(error)` is kept —
   * class, code and constraint names, never message text (ADR-051).
   */
  readonly error: unknown;
  readonly correlationId: string;
  readonly trigger: JobTrigger;
}

export interface ReplayClaim {
  readonly userId: string;
  /** The correlation id of the replay request (API §0.1). */
  readonly correlationId: string;
}

export abstract class DeadLetterStore {
  /** Persists one entry. Only the error's classification is kept, whatever the caller passed. */
  abstract record(input: DeadLetterInput): Promise<DeadLetter>;

  /**
   * Newest first, at most `DEAD_LETTER_CAPACITY`. Replayed entries are
   * left out unless asked for.
   */
  abstract list(job?: string, includeReplayed?: boolean): Promise<readonly DeadLetter[]>;

  /** Any entry, replayed or not; `null` for an unknown or malformed id. */
  abstract find(id: string): Promise<DeadLetter | null>;

  /**
   * Atomically marks an un-replayed entry as replayed and returns it, or
   * returns `null` if there is no such entry or someone else already took it.
   */
  abstract claimReplay(id: string, claim: ReplayClaim): Promise<DeadLetter | null>;

  /**
   * Undoes **this** claim (matched on its correlation id) so the entry can
   * be replayed again. A no-op if the claim is not the current one.
   */
  abstract releaseReplay(id: string, claim: ReplayClaim): Promise<void>;

  /**
   * Deletes up to `batchSize` entries whose failure is older than
   * `cutoff`; returns how many it deleted.
   */
  abstract purgeOlderThan(cutoff: Date, batchSize: number): Promise<number>;
}

/** The same contract in memory — for unit tests, never bound in the app. */
export class InMemoryDeadLetterStore extends DeadLetterStore {
  /** Newest first, so `list()` needs no sort and eviction is a pop. */
  private entries: DeadLetter[] = [];

  record(input: DeadLetterInput): Promise<DeadLetter> {
    const entry: DeadLetter = {
      id: randomUUID(),
      ...input,
      error: classifyFailure(input.error),
      replayedAt: null,
      replayedBy: null,
      replayCorrelationId: null,
    };

    this.entries.unshift(entry);

    if (this.entries.length > DEAD_LETTER_CAPACITY) {
      this.entries.length = DEAD_LETTER_CAPACITY;
    }

    return Promise.resolve(entry);
  }

  list(job?: string, includeReplayed = false): Promise<readonly DeadLetter[]> {
    return Promise.resolve(
      this.entries.filter(
        (entry) =>
          (job === undefined || entry.job === job) && (includeReplayed || entry.replayedAt === null),
      ),
    );
  }

  find(id: string): Promise<DeadLetter | null> {
    return Promise.resolve(this.entries.find((entry) => entry.id === id) ?? null);
  }

  claimReplay(id: string, claim: ReplayClaim): Promise<DeadLetter | null> {
    const index = this.entries.findIndex((entry) => entry.id === id && entry.replayedAt === null);
    const current = this.entries[index];

    if (current === undefined) return Promise.resolve(null);

    const claimed: DeadLetter = {
      ...current,
      replayedAt: new Date(),
      replayedBy: claim.userId,
      replayCorrelationId: claim.correlationId,
    };
    this.entries[index] = claimed;

    return Promise.resolve(claimed);
  }

  releaseReplay(id: string, claim: ReplayClaim): Promise<void> {
    const index = this.entries.findIndex(
      (entry) => entry.id === id && entry.replayCorrelationId === claim.correlationId,
    );
    const current = this.entries[index];

    if (current !== undefined) {
      this.entries[index] = {
        ...current,
        replayedAt: null,
        replayedBy: null,
        replayCorrelationId: null,
      };
    }

    return Promise.resolve();
  }

  purgeOlderThan(cutoff: Date, batchSize: number): Promise<number> {
    const doomed = this.entries.filter((entry) => entry.failedAt < cutoff).slice(-batchSize);
    this.entries = this.entries.filter((entry) => !doomed.includes(entry));

    return Promise.resolve(doomed.length);
  }

  /** Unreplayed entries held — a test convenience, not part of the port. */
  get size(): number {
    return this.entries.filter((entry) => entry.replayedAt === null).length;
  }
}
