import { createHash } from 'node:crypto';

import {
  type CallHandler,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { catchError, concatMap, from, map, type Observable, of, throwError } from 'rxjs';

import { AUTHENTICATED_USER, type RequestWithUser } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';

import { runWithIdempotencyClaim } from './idempotency.context';
import { IDEMPOTENT } from './idempotent.decorator';
import { IdempotencyStore } from './idempotency.store';

export const IDEMPOTENCY_HEADER = 'idempotency-key';
export const REPLAYED_HEADER = 'Idempotency-Replayed';

/**
 * Visible ASCII, 1–128 characters. A UUID — what every client generates —
 * fits with room to spare; the bound is the column's.
 */
const KEY_SHAPE = /^[\x21-\x7E]{1,128}$/;

/**
 * `Idempotency-Key` on the routes marked `@Idempotent()` (ADR-014, API
 * §0.5: "State-changing POSTs accept `Idempotency-Key`; replays return the
 * original result").
 *
 * ## The four answers
 *
 * - **No header** — the default path, unchanged (ADR-014 §3). A client
 *   that sends nothing behaves exactly as it did.
 * - **A new key** — the request executes; its result is stored against
 *   `(user, key)` for 24 h. A failure releases the key, so a retry after
 *   a 4xx or 5xx executes again rather than replaying the failure.
 * - **A key seen before, same request** — the stored result is returned
 *   and the handler **does not run**: no second appointment, no second
 *   signed prescription, no second message. `Idempotency-Replayed: true`
 *   marks it.
 * - **A key seen before, different request** — `422
 *   idempotency_key_reused`; a key still executing — `409
 *   idempotency_request_in_progress`. The status choices are the IETF
 *   `Idempotency-Key` draft's.
 *
 * "Same request" means the same `METHOD /path` — ids included, so a key
 * reused on another prescription's `/sign` is a different request — and
 * the same body, compared by SHA-256 of its canonical JSON.
 *
 * ## The stored result commits with the operation (D-06)
 *
 * The handler runs with its claim in `idempotency.context`, and a service
 * whose write is transactional calls `IdempotencyStore.commitWithin(tx)`
 * inside that transaction. So:
 *
 * - a **rolled-back** operation leaves the row `in_progress` with no
 *   marker, and the failure releases it — the retry executes;
 * - a **committed** operation has already marked (usually completed) the
 *   row in the same commit, so an error *after* the commit — an audit
 *   write, the read that builds the response, `complete()` itself —
 *   cannot release it, and a retry replays (or, when no body could be
 *   stored in the transaction, answers 409 `idempotency_request_committed`)
 *   rather than executing the operation a second time;
 * - a failure of `complete()` after a successful handler is logged and
 *   never releases the key: the work is done.
 *
 * ## Scoped per user, and only after authentication
 *
 * The record is keyed on the authenticated principal, so one account's
 * key can never return another's result (ADR-014 §1). Interceptors run
 * after guards, so an unauthenticated or unauthorised request never
 * reaches the store: a 401 or 403 is not something to replay.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Idempotency');

  constructor(
    private readonly reflector: Reflector,
    private readonly store: IdempotencyStore,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const marked = this.reflector.getAllAndOverride<boolean | undefined>(IDEMPOTENT, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (marked !== true) return next.handle();

    const http = context.switchToHttp();
    const request = http.getRequest<Request & RequestWithUser>();
    const raw = request.headers[IDEMPOTENCY_HEADER];
    if (raw === undefined) return next.handle();

    const key = Array.isArray(raw) ? raw[0] : raw;
    if (key === undefined || !KEY_SHAPE.test(key) || Array.isArray(raw)) {
      return throwError(() =>
        AppException.validation(
          { 'Idempotency-Key': ['Send one key of 1–128 visible ASCII characters'] },
          'The Idempotency-Key header is malformed',
        ),
      );
    }

    const user = request[AUTHENTICATED_USER];
    // A marked route is always authenticated; without a principal there is
    // no one to scope the key to, so the header is ignored rather than
    // shared across callers.
    if (user === undefined) return next.handle();

    const response = http.getResponse<Response>();

    return from(
      this.store.claim({
        userId: user.id,
        key,
        endpoint: `${request.method} ${request.path}`.slice(0, 300),
        fingerprint: fingerprintOf(request.body),
      }),
    ).pipe(
      concatMap((claim) => {
        switch (claim.kind) {
          case 'replay':
            response.setHeader(REPLAYED_HEADER, 'true');
            return of(claim.body ?? undefined);

          case 'mismatch':
            return throwError(
              () =>
                new AppException(HttpStatus.UNPROCESSABLE_ENTITY, {
                  code: 'idempotency_key_reused',
                  message: 'This Idempotency-Key was already used for a different request',
                  fieldErrors: {
                    'Idempotency-Key': ['Use a new key for a new request'],
                  },
                }),
            );

          case 'in_progress':
            return throwError(() =>
              AppException.conflict(
                'A request with this Idempotency-Key is still being processed; retry shortly',
                'idempotency_request_in_progress',
              ),
            );

          case 'committed':
            return throwError(() =>
              AppException.conflict(
                'The request with this Idempotency-Key was already applied; reload to see its result',
                'idempotency_request_committed',
              ),
            );

          case 'claimed':
            // `handle()` is called inside the claim's store: Nest binds the
            // deferred handler to the async context current at this call,
            // so every await the handler makes sees the claim.
            return runWithIdempotencyClaim(claim.id, () => next.handle()).pipe(
              // Only a handler failure releases, and `release` removes only
              // a row whose operation did not commit (see the header).
              catchError((error: unknown) =>
                from(this.store.release(claim.id)).pipe(
                  catchError((releaseError: unknown) => {
                    this.logger.error({ err: releaseError }, 'Could not release an Idempotency-Key');
                    return of(undefined);
                  }),
                  concatMap(() => throwError(() => error)),
                ),
              ),
              concatMap((body: unknown) =>
                from(this.store.complete(claim.id, body)).pipe(
                  catchError((completeError: unknown) => {
                    // The work is done and, for a transactional handler,
                    // already recorded; never turn it into a failure or a
                    // released key.
                    this.logger.error({ err: completeError }, 'Could not store an Idempotency-Key result');
                    return of(undefined);
                  }),
                  map(() => body),
                ),
              ),
            );
        }
      }),
    );
  }
}

/**
 * SHA-256 of the body as canonical JSON — keys sorted at every depth, so
 * a client that serialises the same object in another key order is still
 * sending the same request.
 */
export function fingerprintOf(body: unknown): string {
  return createHash('sha256')
    .update(canonical(body ?? null))
    .digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;

  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

    return `{${entries.map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`;
  }

  return JSON.stringify(value) ?? 'null';
}
