import { HttpException, HttpStatus } from '@nestjs/common';

import type { ErrorCode } from './error-codes';

/**
 * The error every domain module throws.
 *
 * `HttpException` alone cannot carry the fields the error envelope
 * requires (API §0.3): a machine `code`, a `detail` string on conflicts,
 * and `fieldErrors` on validation failures. `AppException` carries them
 * so the exception filter never has to guess.
 *
 * Prefer the named constructors below over `new AppException(...)` — they
 * encode the status/code pairings the contract fixes.
 */
export interface AppExceptionOptions {
  /** Human-readable, may be localised or reworded freely. */
  readonly message: string;
  /** Stable machine identifier the client branches on. */
  readonly code: ErrorCode;
  /** Required on 409 (API §0.3) — what conflicted, in human terms. */
  readonly detail?: string;
  /** Required on 400/422 — keyed by field path, values are messages. */
  readonly fieldErrors?: Readonly<Record<string, readonly string[]>>;
  /** Seconds, emitted as the `Retry-After` header on a 429 or a retryable 503. */
  readonly retryAfterSeconds?: number;
  /**
   * The resource's current entity tag, emitted as the `ETag` header — set on
   * a 412 so the client learns the version it lost to (ADR-055).
   */
  readonly currentEtag?: string;
}

export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly detail: string | undefined;
  readonly fieldErrors: Readonly<Record<string, readonly string[]>> | undefined;
  readonly retryAfterSeconds: number | undefined;
  readonly currentEtag: string | undefined;

  constructor(status: HttpStatus, options: AppExceptionOptions) {
    super(options.message, status);
    this.code = options.code;
    this.detail = options.detail;
    this.fieldErrors = options.fieldErrors;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.currentEtag = options.currentEtag;
  }

  /** 422 — the client maps this to `kind: 'validation'` and sets field errors. */
  static validation(
    fieldErrors: Readonly<Record<string, readonly string[]>>,
    message = 'Validation failed',
    code: ErrorCode = 'validation_failed',
  ): AppException {
    return new AppException(HttpStatus.UNPROCESSABLE_ENTITY, { message, code, fieldErrors });
  }

  /**
   * 401 — reserved for authentication failures and token problems only
   * (ADR-013). Authorization failures are 403; a stale document is 409.
   */
  static unauthorized(code: ErrorCode = 'unauthorized', message = 'Unauthorized'): AppException {
    return new AppException(HttpStatus.UNAUTHORIZED, { message, code });
  }

  /** 403 — authenticated but not permitted. */
  static forbidden(message = 'Forbidden', code: ErrorCode = 'forbidden'): AppException {
    return new AppException(HttpStatus.FORBIDDEN, { message, code });
  }

  /** 404 — also used to avoid confirming existence of out-of-scope records. */
  static notFound(message = 'Not found', code: ErrorCode = 'not_found'): AppException {
    return new AppException(HttpStatus.NOT_FOUND, { message, code });
  }

  /** 409 — illegal state transition or lost race. `detail` is mandatory. */
  static conflict(
    detail: string,
    code: ErrorCode = 'conflict',
    message = 'Conflict',
  ): AppException {
    return new AppException(HttpStatus.CONFLICT, { message, code, detail });
  }

  /**
   * 412 — an `If-Match` precondition failed: the resource is not at the
   * version the client last saw (ADR-055). `currentEtag` is the version it
   * is at now, when the caller knows it.
   */
  static preconditionFailed(
    currentEtag?: string,
    message = 'The resource has changed since you last read it; reload and try again',
  ): AppException {
    return new AppException(HttpStatus.PRECONDITION_FAILED, {
      message,
      code: 'precondition_failed',
      ...(currentEtag === undefined ? {} : { currentEtag }),
    });
  }

  /** 428 — the route requires `If-Match` and the request carried none. */
  static preconditionRequired(
    message = 'This request must carry an If-Match header holding the ETag you last read',
  ): AppException {
    return new AppException(HttpStatus.PRECONDITION_REQUIRED, {
      message,
      code: 'precondition_required',
    });
  }

  /** 429 — always paired with `Retry-After` (API §0.3). */
  static rateLimited(retryAfterSeconds: number, message = 'Too many requests'): AppException {
    return new AppException(HttpStatus.TOO_MANY_REQUESTS, {
      message,
      code: 'rate_limited',
      retryAfterSeconds,
    });
  }
}
