import { HttpStatus, Injectable } from '@nestjs/common';

import { AppException } from '../../common/errors/app.exception';

import { isUniqueViolation, PrismaService, withoutCountingWrites } from '../database';
import type { Prisma } from '../../generated/prisma/client';

import { currentIdempotencyClaim } from './idempotency.context';

/** ADR-014: "TTL is 24 h … a mechanical retry window, not a product policy". */
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;

export interface IdempotencyRequest {
  readonly userId: string;
  readonly key: string;
  /** `METHOD /path`, ids included. */
  readonly endpoint: string;
  /** SHA-256 hex of the canonical body. */
  readonly fingerprint: string;
}

/**
 * What the store found for a key.
 *
 * - `claimed` — the key is new (or its previous use expired); the caller
 *   executes the request and must later `complete` or `release` it.
 * - `replay` — a completed request with the same endpoint and body; the
 *   caller returns `body` without executing.
 * - `in_progress` — the first request is still running.
 * - `committed` — the first request's operation committed (its
 *   transaction marked the row with `commitWithin`), but its response was
 *   never stored. The caller must not execute again; it answers 409.
 * - `mismatch` — the key was used for a different endpoint or body.
 */
export type IdempotencyClaim =
  | { readonly kind: 'claimed'; readonly id: string }
  | { readonly kind: 'replay'; readonly body: unknown }
  | { readonly kind: 'in_progress' }
  | { readonly kind: 'committed' }
  | { readonly kind: 'mismatch' };

/**
 * `commitWithin` found its claim gone (expired and re-claimed by another
 * request) or no longer `in_progress`. Thrown inside the business
 * transaction so it rolls back: the claim is the fencing token, and an
 * operation whose claim was lost must not commit a second time. A 409
 * through the ordinary error envelope.
 */
export class IdempotencyClaimLost extends AppException {
  constructor() {
    super(HttpStatus.CONFLICT, {
      message: 'Conflict',
      code: 'idempotency_request_in_progress',
      detail: 'This Idempotency-Key was claimed by another request before this one could finish; retry shortly',
    });
    this.name = 'IdempotencyClaimLost';
  }
}

/**
 * The durable half of ADR-014 (`idempotency_records`).
 *
 * The claim is an `INSERT` guarded by `UNIQUE (user_id, key)`, so two
 * concurrent first requests cannot both execute: one inserts, the other
 * hits the constraint and reads the winner's row. That is the whole
 * concurrency story, and it is the database's rather than this process's
 * — it holds across replicas.
 */
@Injectable()
export class IdempotencyStore {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The claim commits before the handler runs, and it is not the request's
   * work: a database that is busy afterwards is still a retryable 503
   * (ADR-057). The same holds for `release`, after a failure.
   */
  claim(request: IdempotencyRequest, now: Date = new Date()): Promise<IdempotencyClaim> {
    return withoutCountingWrites(() => this.takeKey(request, now));
  }

  private async takeKey(request: IdempotencyRequest, now: Date): Promise<IdempotencyClaim> {
    // Two passes at most: the second runs only after an expired row was
    // removed, and a third would mean another request claimed the key in
    // between — which the second pass reports as it finds it.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const created = await this.prisma.db.idempotencyRecord.create({
          data: {
            userId: request.userId,
            key: request.key,
            endpoint: request.endpoint,
            fingerprint: request.fingerprint,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          },
          select: { id: true },
        });

        return { kind: 'claimed', id: created.id };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }

      const existing = await this.prisma.db.idempotencyRecord.findUnique({
        where: { userId_key: { userId: request.userId, key: request.key } },
      });

      // Released between the insert and the read: try the insert again.
      if (existing === null) continue;

      if (existing.expiresAt <= now) {
        // Conditional on the row read, so a concurrent request that has
        // just re-claimed the key is not deleted from under it.
        await this.prisma.db.idempotencyRecord.deleteMany({
          where: { id: existing.id, expiresAt: { lte: now } },
        });
        continue;
      }

      if (existing.endpoint !== request.endpoint || existing.fingerprint !== request.fingerprint) {
        return { kind: 'mismatch' };
      }

      if (existing.status !== 'completed') {
        // `completed_at` on an `in_progress` row is `commitWithin`'s
        // marker: the operation committed, the response was not stored.
        return existing.completedAt === null ? { kind: 'in_progress' } : { kind: 'committed' };
      }

      return { kind: 'replay', body: existing.responseBody };
    }

    return { kind: 'in_progress' };
  }

  /** `commitIdempotencyWithin`, for a caller that already holds the store. */
  commitWithin(tx: Prisma.TransactionClient, body?: unknown, now: Date = new Date()): Promise<void> {
    return commitIdempotencyWithin(tx, body, now);
  }

  /**
   * Stores the result a replay will return, once the handler has
   * returned. Overwrites a body `commitWithin` stored, with the exact
   * value the route emitted.
   */
  async complete(id: string, body: unknown, now: Date = new Date()): Promise<void> {
    await this.prisma.db.idempotencyRecord.updateMany({
      where: { id },
      data: {
        status: 'completed',
        completedAt: now,
        // `undefined` (a 204) is stored as JSON null; a replay of a 204
        // returns no body either way.
        responseBody: storable(body),
      },
    });
  }

  /**
   * Gives the key back after a failed request, so the client's retry
   * executes rather than being told the first attempt is still running.
   *
   * Only a row whose operation never committed is removed: a completed
   * one is the answer, and an `in_progress` row carrying `commitWithin`'s
   * marker describes work that did commit — releasing it would let the
   * retry execute that work again.
   */
  async release(id: string): Promise<void> {
    await withoutCountingWrites(() =>
      this.prisma.db.idempotencyRecord.deleteMany({
        where: { id, status: 'in_progress', completedAt: null },
      }),
    );
  }

  /** The sweep: every row past its window. */
  async purgeExpired(now: Date = new Date()): Promise<number> {
    const result = await this.prisma.db.idempotencyRecord.deleteMany({
      where: { expiresAt: { lte: now } },
    });

    return result.count;
  }
}

/**
 * D-06 — records, **inside the caller's transaction**, that the request
 * holding the current `Idempotency-Key` claim has done its work.
 *
 * With `body`, the row becomes `completed` with the response a replay
 * returns; without one (a handler whose response is assembled only after
 * the commit), the row stays `in_progress` with `completed_at` set as the
 * commit marker. Either way the marker shares the commit of the
 * operation: a rollback removes it, so `release` may give the key back; a
 * commit keeps it, so nothing can release the key and a retry never
 * executes the operation a second time.
 *
 * The update is conditional on the row still being this request's
 * `in_progress` claim — the fencing check. If it was lost (expired and
 * re-claimed), this throws and the business transaction rolls back.
 *
 * A free function rather than an injected service: it needs only the
 * caller's transaction and the request's claim (`idempotency.context`),
 * so a domain service calls it without a new constructor dependency. A
 * no-op outside a request that sent a key.
 */
export async function commitIdempotencyWithin(
  tx: Prisma.TransactionClient,
  body?: unknown,
  now: Date = new Date(),
): Promise<void> {
  const claimId = currentIdempotencyClaim();
  if (claimId === undefined) return;

  const updated = await tx.idempotencyRecord.updateMany({
    where: { id: claimId, status: 'in_progress' },
    data:
      body === undefined
        ? { completedAt: now }
        : { status: 'completed', completedAt: now, responseBody: storable(body) },
  });

  if (updated.count === 0) throw new IdempotencyClaimLost();
}

/** JSON as a replay will send it — Dates as ISO strings, `undefined` as null. */
function storable(body: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(body ?? null)) as Prisma.InputJsonValue;
}
