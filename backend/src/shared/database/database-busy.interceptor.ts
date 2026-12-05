import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  type NestInterceptor,
} from '@nestjs/common';
import { catchError, type Observable, throwError } from 'rxjs';

import { AppException } from '../../common/errors/app.exception';

import { isDatabaseBusy } from './prisma-errors';

/** Seconds a client is told to wait before retrying a busy database. */
export const DATABASE_BUSY_RETRY_AFTER_SECONDS = 2;

/**
 * ADR-057 — a global, retryable 503 for "the database could not take this
 * request right now and nothing was written": pool exhaustion
 * (`DATABASE_CONNECTION_TIMEOUT_MS`), a lock wait that gave up or deadlocked,
 * and Prisma's interactive-transaction failure (P2028). Handlers that already
 * map these themselves (booking, availability) throw an `HttpException`
 * first, which passes through untouched. Everything else is unchanged: it
 * reaches `AllExceptionsFilter` and stays a 500.
 *
 * An interceptor rather than a change to `AllExceptionsFilter`, because
 * `common/` is the lowest layer and may not import the shared kernel.
 */
@Injectable()
export class DatabaseBusyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(DatabaseBusyInterceptor.name);

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (error instanceof HttpException || !isDatabaseBusy(error)) return throwError(() => error);
        this.logger.warn('Database busy: answering 503 (pool, lock wait or transaction timeout)');
        return throwError(
          () =>
            new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
              message: 'Service unavailable',
              code: 'service_unavailable',
              detail: 'The service is busy. Try again.',
              retryAfterSeconds: DATABASE_BUSY_RETRY_AFTER_SECONDS,
            }),
        );
      }),
    );
  }
}
