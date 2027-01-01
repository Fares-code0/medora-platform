/**
 * The outbox's state machine on `domain_events` (RM M19.2, #270).
 *
 * ## At-least-once, with the fan-out committed exactly once
 *
 * An event is processed in three short steps (`status` is CHECK-closed to
 * `pending | delivered | failed`):
 *
 * 1. **Claim an attempt** (`claimNext`, its own committed statement). The
 *    oldest unlocked `pending` row is taken `FOR UPDATE SKIP LOCKED` and its
 *    `attempts` incremented. The row **stays `pending`**: nothing is marked
 *    delivered yet. Counting the attempt *before* the fan-out, in a commit of
 *    its own, is what bounds an event that kills the process or overruns the
 *    job timeout — a failure that never reaches a `catch` still spends one
 *    attempt. A row that has already spent `OUTBOX_MAX_ATTEMPTS` is
 *    dead-lettered here instead of being attempted again.
 * 2. **Fan out and mark delivered in one transaction** (`lockPending` +
 *    `markDelivered`, called by the dispatcher inside its transaction). The
 *    row is locked again `FOR UPDATE SKIP LOCKED` *and* re-checked
 *    `pending`; the notifications, their delivery rows and the `delivered`
 *    flip commit together or not at all. A crash or timeout rolls the whole
 *    fan-out back and the event is retried; two drains cannot both commit a
 *    fan-out, because only the lock holder writes and the loser either skips
 *    the locked row or finds it no longer `pending`.
 * 3. **Record a failed attempt** (`recordAttemptFailure`, after the rollback).
 *    The masked error is kept (#55); the row goes to the terminal `failed`
 *    (dead letter) once the attempt that failed was the last one allowed,
 *    and stays `pending` otherwise. Guarded on `status = 'pending'`, so it
 *    never overwrites a row another drain delivered in the meantime.
 *
 * The claim also stores when the next attempt may start (`next_attempt_at`,
 * #335), so the wait holds however the attempt ends, a crash included. It is
 * shorter than the job interval, so the spacing is still the job's: a run
 * every minute, one attempt per run. Apart from the topic that waits
 * for all others, the claim orders by `attempts` first, so a repeatedly failing
 * event never runs ahead of fresh ones. One notification
 * per (event, recipient) is held by a unique index as well, whatever becomes
 * of the event's status. See `backend/docs/NOTIFICATION_OUTBOX.md`.
 *
 * Raw SQL where Prisma cannot express it (`FOR UPDATE SKIP LOCKED`, the
 * CASE on the row's own value) — ADR-023 §4's rule exactly.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';
import { maskLoggedText } from '../../../common/logging/redaction';
import { sanitizeDeadLetterError } from '../../../shared/jobs';
import { AUTH_MAIL_TOPIC } from '../../../shared/outbox';
import type { PublishedEvent } from '../services/daily-tries';

/**
 * Attempts an event gets before it is dead-lettered (`failed`). Mirrors
 * `DELIVERY_MAX_ATTEMPTS`; at one drain a minute that is about five minutes
 * of retrying a transient fault (a deploy, a lock timeout, a failover).
 */
export const OUTBOX_MAX_ATTEMPTS = 5;

/**
 * How long after an attempt starts the next one may start (#335).
 *
 * Below the drain's one-minute interval on purpose: attempts stay about a
 * minute apart, as before. What it adds is that a second drain cannot spend
 * another attempt between a claim and the lock its fan-out takes. Longer or
 * growing waits for critical alerts are a clinical and operational decision
 * (#270); this is the one place that sets them.
 */
export const OUTBOX_RETRY_DELAY_SECONDS = 20;

/**
 * The `last_error` of a row dead-lettered because its attempts ran out
 * without any of them recording an outcome — the process died, or the job
 * was abandoned at its timeout, every time. Fixed text: nothing to mask.
 */
export const OUTBOX_EXHAUSTED_ERROR =
  'Fan-out did not complete within the maximum attempts (process exit or job timeout on every attempt)';

export interface ClaimedEvent {
  readonly id: string;
  readonly topic: string;
  readonly payload: Record<string, unknown>;
  readonly correlationId: string | null;
  /** This attempt's number, 1-based (the value after the claim's increment). */
  readonly attempts: number;
  /** True when the claim dead-lettered the row instead of granting an attempt. */
  readonly exhausted: boolean;
}

/** What `recordAttemptFailure` left the row as. */
export type AttemptOutcome = 'retry' | 'dead-lettered' | 'superseded';

/**
 * Where a failed attempt leaves the event: still `pending` (retried by a
 * later run) while attempts remain, terminal `failed` once the attempt that
 * failed was the last one allowed.
 */
export function statusAfterFailure(attempt: number, max: number = OUTBOX_MAX_ATTEMPTS): 'pending' | 'failed' {
  return attempt >= max ? 'failed' : 'pending';
}

/** #55: a stored error is redacted like a dead letter (handles, emails, row text) and capped. */
export function maskOutboxError(error: string): string {
  return maskLoggedText(sanitizeDeadLetterError(error));
}

@Injectable()
export class DomainEventRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Step 1: grants one attempt on the next pending event, or returns null
   * when there is none left to try.
   *
   * One statement and its own commit: the inner `SELECT … FOR UPDATE SKIP
   * LOCKED` skips a row whose fan-out transaction is running elsewhere (it
   * holds the lock), and the `UPDATE` spends the attempt. The row stays
   * `pending`. A row that has already spent `max` attempts is moved to
   * `failed` with `OUTBOX_EXHAUSTED_ERROR` and returned with `exhausted`,
   * so the caller can count and report it.
   *
   * `exclude` holds the events this drain run already attempted: an event is
   * tried at most once per run. An event whose `next_attempt_at` is still
   * ahead is not due; the time is the database's clock on both sides.
   * `last` is the topic that waits for every other one, also for one that has
   * failed before (the daily summary, ADR-065 D-065-03). Otherwise ordered by
   * `attempts`, so a failing event never runs ahead of a fresh one; then
   * `first`, the topic that no fresh one goes before (a critical result); then
   * oldest first. `AUTH_MAIL_TOPIC` has a worker of its own.
   */
  async claimNext(
    exclude: readonly string[],
    max: number = OUTBOX_MAX_ATTEMPTS,
    { first, last }: { readonly first?: string; readonly last?: string } = {},
  ): Promise<ClaimedEvent | null> {
    const rows = await this.prisma.$queryRaw<ClaimedEvent[]>`
      WITH next AS (
        SELECT id
        FROM domain_events
        WHERE status = 'pending'
          AND (next_attempt_at IS NULL OR next_attempt_at <= now())
          AND topic <> ${AUTH_MAIL_TOPIC}
          AND NOT (id = ANY(${[...exclude]}::uuid[]))
        ORDER BY (topic IS NOT DISTINCT FROM ${last ?? null}::text), attempts,
                 (topic IS NOT DISTINCT FROM ${first ?? null}::text) DESC, created_at
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE domain_events AS e
      SET attempts = CASE WHEN e.attempts >= ${max} THEN e.attempts ELSE e.attempts + 1 END,
          status = CASE WHEN e.attempts >= ${max} THEN 'failed' ELSE 'pending' END,
          last_error = CASE WHEN e.attempts >= ${max} THEN ${OUTBOX_EXHAUSTED_ERROR} ELSE e.last_error END,
          next_attempt_at = CASE WHEN e.attempts >= ${max} THEN NULL
                                 ELSE now() + make_interval(secs => ${OUTBOX_RETRY_DELAY_SECONDS}::double precision) END
      FROM next
      WHERE e.id = next.id
      RETURNING e.id, e.topic, e.payload, e.correlation_id AS "correlationId",
                e.attempts, (e.status = 'failed') AS exhausted
    `;

    return rows[0] ?? null;
  }

  /**
   * Step 2a, inside the fan-out transaction: locks the event and confirms it
   * is still `pending`. False means another drain holds it or has already
   * delivered it (or it was dead-lettered) — the caller writes nothing.
   */
  async lockPending(tx: Prisma.TransactionClient, eventId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id
      FROM domain_events
      WHERE id = ${eventId}::uuid AND status = 'pending'
      FOR UPDATE SKIP LOCKED
    `;

    return rows.length === 1;
  }

  /**
   * Step 2b, inside the same transaction as the fan-out: the `delivered`
   * flip commits with the notifications or not at all.
   */
  async markDelivered(tx: Prisma.TransactionClient, eventId: string): Promise<void> {
    await tx.domainEvent.updateMany({
      where: { id: eventId, status: 'pending' },
      data: { status: 'delivered', deliveredAt: new Date() },
    });
  }

  /**
   * An event with no rule is a true statement nobody asked to be told
   * about: it is delivered with nothing to write (`UNSOURCED_TOPICS`).
   */
  async markDeliveredWithoutFanOut(eventId: string): Promise<void> {
    await this.prisma.db.domainEvent.updateMany({
      where: { id: eventId, status: 'pending' },
      data: { status: 'delivered', deliveredAt: new Date() },
    });
  }

  /**
   * Step 3, after the fan-out transaction rolled back: keeps the masked
   * error (#55) and either leaves the row `pending` for a later run or
   * dead-letters it.
   *
   * Guarded on `status = 'pending'`: if another drain delivered the event
   * between this rollback and this write, nothing is changed
   * (`superseded`), so a delivered event is never turned into a failed one.
   */
  async recordAttemptFailure(
    eventId: string,
    attempt: number,
    error: string,
    max: number = OUTBOX_MAX_ATTEMPTS,
  ): Promise<AttemptOutcome> {
    const status = statusAfterFailure(attempt, max);
    const { count } = await this.prisma.db.domainEvent.updateMany({
      where: { id: eventId, status: 'pending' },
      data: { status, lastError: maskOutboxError(error) },
    });

    if (count === 0) return 'superseded';

    return status === 'failed' ? 'dead-lettered' : 'retry';
  }

  /**
   * Dead-letters an event unconditionally, whatever attempts remain.
   *
   * The drain no longer calls this (it uses `recordAttemptFailure`, which
   * retries first). Kept for an operator or a test that must force a row
   * to `failed`; the error is masked the same way (#55).
   */
  async recordFailure(eventId: string, error: string): Promise<void> {
    await this.prisma.db.domainEvent.update({
      where: { id: eventId },
      data: { status: 'failed', lastError: maskOutboxError(error) },
    });
  }

  /**
   * Of these keys, those an event was already published under, and whether that
   * event is over without having told anybody: it failed for good, or there was
   * nobody to tell.
   */
  async published(dedupeKeys: readonly string[]): Promise<ReadonlyMap<string, PublishedEvent>> {
    const rows = await this.prisma.db.$queryRaw<{ key: string; over: boolean; told: boolean }[]>`
      SELECT e.dedupe_key AS key, e.status <> 'pending' AS over,
             EXISTS (SELECT 1 FROM notifications n WHERE n.source_event_id = e.id) AS told
        FROM domain_events e
       WHERE e.dedupe_key = ANY(${[...dedupeKeys]})`;

    return new Map(rows.map(({ key, over, told }) => [key, { told, toldNobody: over && !told }]));
  }

  /** Test and operator visibility; the drain itself never reads this. */
  pendingCount(): Promise<number> {
    return this.prisma.db.domainEvent.count({ where: { status: 'pending' } });
  }
}
