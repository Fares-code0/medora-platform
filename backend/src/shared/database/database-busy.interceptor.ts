import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, Observable, throwError } from 'rxjs';

import { AppException } from '../../common/errors/app.exception';
import { describeError } from '../../common/logging/error-description';

import { hasCommittedWrite, trackCommittedWrites } from './commit-tracking';
import { isDatabaseBusy } from './prisma-errors';

/**
 * Seconds a client is told to wait before retrying a busy database. Also sent
 * with the 503 of a locked doctor's schedule (#281), which is the same wait
 * answered by its own handler. Short, because the request has already waited
 * for the lock timeout and a schedule transaction normally ends well within it.
 */
export const DATABASE_BUSY_RETRY_AFTER_SECONDS = 2;

const logger = new Logger('DatabaseBusy');

function databaseBusyResponse(): AppException {
  return new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
    message: 'Service unavailable',
    code: 'service_unavailable',
    detail: 'The service is busy. Try again.',
    retryAfterSeconds: DATABASE_BUSY_RETRY_AFTER_SECONDS,
  });
}

/**
 * The same 503 for work done before any interceptor runs: a guard's reads.
 * The handler has not started, so nothing of the request is written and a
 * retry is always safe.
 */
export async function retryableWhenBusy<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof HttpException || !isDatabaseBusy(error)) throw error;
    logger.warn({ err: describeError(error) }, 'Database busy in a guard: answering 503');
    throw databaseBusyResponse();
  }
}

/**
 * ADR-057 — a global, retryable 503 for "the database could not take this
 * request right now and nothing was written": pool exhaustion
 * (`DATABASE_CONNECTION_TIMEOUT_MS`), a lock wait that gave up or deadlocked,
 * and Prisma's interactive-transaction failure (P2028) — but ONLY while this
 * request has committed no write (`hasCommittedWrite`, commit-tracking.ts): a
 * busy error after a commit (e.g. the audit write following a password reset)
 * must not invite a duplicate retry, so it stays what it was (a 500). Handlers that already
 * map these themselves (booking, availability) throw an `HttpException`
 * first, which passes through untouched. Everything else is unchanged: it
 * reaches `AllExceptionsFilter` and stays a 500.
 *
 * An interceptor rather than a change to `AllExceptionsFilter`, because
 * `common/` is the lowest layer and may not import the shared kernel. Guards
 * run before interceptors, so the two that read it first answer the same 503
 * through `retryableWhenBusy`; `MaintenanceModeGuard` answers a 503 of its own.
 */
@Injectable()
export class DatabaseBusyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(DatabaseBusyInterceptor.name);

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    // The per-request flag lives in AsyncLocalStorage, started here so every
    // statement of the handler (and its continuations) shares it.
    return new Observable((subscriber) =>
      trackCommittedWrites(() => this.guarded(next).subscribe(subscriber)),
    );
  }

  private guarded(next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (error instanceof HttpException || !isDatabaseBusy(error)) return throwError(() => error);
        if (hasCommittedWrite()) {
          this.logger.warn('Database busy AFTER a committed write: not answering a retryable 503');
          return throwError(() => error);
        }
        this.logger.warn('Database busy: answering 503 (pool, lock wait or transaction timeout)');
        return throwError(databaseBusyResponse);
      }),
    );
  }
}
