import {
  applyDecorators,
  type CallHandler,
  createParamDecorator,
  type ExecutionContext,
  HttpStatus,
  Injectable,
  type NestInterceptor,
  SetMetadata,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { type Observable, tap } from 'rxjs';

import { AppException } from '../errors/app.exception';

/**
 * HTTP optimistic concurrency — `ETag` on reads, `If-Match` on writes
 * (ADR-055, owner decision 8).
 *
 * ## The tag
 *
 * `W/"<epoch milliseconds of the row's updated_at>"`. `updated_at` is
 * stamped by every write to the row (Prisma `@updatedAt`, millisecond
 * precision), so it is the row's version; no `version` column is added.
 *
 * **Weak, deliberately.** RFC 9110 §8.8.3 makes a strong tag a promise of
 * byte-identical representations. The same row renders differently per
 * caller (role-masked fields), per encoding (gzip) and per proxy, so a
 * strong tag would claim something false, and intermediaries rewrite strong
 * tags to weak ones anyway (`compression` does). This tag names a *version
 * of the resource*, not a representation. Consequently `If-Match` is
 * compared on the opaque tag with the `W/` prefix ignored — RFC 9110
 * §13.1.1 asks for strong comparison, and a deployment must not 412 a
 * client that echoes back exactly what it was given.
 *
 * ## Where the comparison happens
 *
 * Here only the *early* check is made, against the row the request read
 * ({@link resolveIfMatch}): it fails fast with the current tag attached.
 * The *authoritative* check is the caller's write: the version it was
 * given goes into the same `UPDATE … WHERE` (or is compared under the row
 * lock), so no write can land between the check and the update. A request
 * that passes the early check and loses the race is a 412 too
 * ({@link staleOrPrecondition}); a request that carried no `If-Match` keeps
 * the pre-existing 409 `stale_write`.
 */

/** What an `If-Match` header asked for. Absent header = `undefined`. */
export type IfMatch =
  | { readonly kind: 'any' }
  | { readonly kind: 'tags'; readonly versions: readonly number[] };

/**
 * Operations whose `If-Match` is mandatory (missing → 428). **Empty** in this
 * rollout: only the web's announcement, policy and template forms send it,
 * so requiring it would break other clients. Making an operation required is one line
 * here plus the client change documented in ADR-055.
 */
export const IF_MATCH_REQUIRED: ReadonlySet<string> = new Set<string>();

/** `W/"<ms>"` for a row version. */
export function entityTag(version: Date | string | number): string {
  const ms = version instanceof Date ? version.getTime() : new Date(version).getTime();
  return `W/"${String(ms)}"`;
}

const TAG = /^(?:W\/)?"([^"]*)"$/;

/**
 * Parses an `If-Match` header value. `undefined` (no header) is returned as
 * `undefined`; `*` and a comma-separated list of entity tags are understood;
 * anything else is a 400, because a client that sent a precondition it
 * could not state must not be treated as having sent none.
 */
export function parseIfMatch(raw: string | readonly string[] | undefined): IfMatch | undefined {
  if (raw === undefined) return undefined;
  const text = (typeof raw === 'string' ? raw : raw.join(',')).trim();
  if (text === '*') return { kind: 'any' };

  const parts = text.split(',').map((part) => part.trim());
  const versions: number[] = [];
  for (const part of parts) {
    const match = TAG.exec(part);
    if (match === null) throw invalidIfMatch();
    const ms = /^\d{1,16}$/.test(match[1] ?? '') ? Number(match[1]) : Number.NaN;
    // A well-formed tag that is not one of ours can never match: -1.
    versions.push(Number.isFinite(ms) ? ms : -1);
  }
  return { kind: 'tags', versions };
}

function invalidIfMatch(): AppException {
  return new AppException(HttpStatus.BAD_REQUEST, {
    message: 'If-Match must be * or a comma-separated list of entity tags',
    code: 'invalid_if_match',
  });
}

/** The parsed `If-Match` of the request, or `undefined` when it has none. */
export const IfMatchHeader = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  parseIfMatch(context.switchToHttp().getRequest<Request>().headers['if-match']),
);

/**
 * The early check. Returns `current` — the version the write must then
 * compare atomically — when the request carried a satisfied `If-Match`, and
 * `undefined` when it carried none (the caller keeps its own 409 handling).
 * 412 when the tag does not match, with the current tag in the `ETag`
 * header; 428 when `operation` is in {@link IF_MATCH_REQUIRED} and there was
 * no header.
 */
export function resolveIfMatch(
  precondition: IfMatch | undefined,
  current: Date,
  operation: string,
  required: ReadonlySet<string> = IF_MATCH_REQUIRED,
): Date | undefined {
  if (precondition === undefined) {
    if (required.has(operation)) throw AppException.preconditionRequired();
    return undefined;
  }
  if (precondition.kind === 'any') return current;
  if (precondition.versions.includes(current.getTime())) return current;
  throw AppException.preconditionFailed(entityTag(current));
}

/**
 * What a lost compare-and-set is: with an `If-Match` it is a failed
 * precondition (412, the client's version is no longer current), without
 * one it is the server's own interleaving detection (`otherwise`, 409).
 */
export function staleOrPrecondition(
  precondition: IfMatch | undefined,
  otherwise: () => AppException,
  /** The row's version now, when the caller holds it (read under the lock). */
  current?: Date,
): AppException {
  return precondition === undefined
    ? otherwise()
    : AppException.preconditionFailed(current === undefined ? undefined : entityTag(current));
}

/**
 * {@link staleOrPrecondition} for a write that lost its compare-and-set
 * after the transaction ended. With an `If-Match`, the row is read again so
 * the 412 carries the version that beat the client (`reread` is best-effort:
 * a row that vanished or a failed read leaves the 412 without a tag, never
 * turns it into another error). Without one, no read is made and the
 * pre-existing 409 is returned.
 *
 * Without a tag on the 412, Express would stamp the response with an
 * `ETag` hashed from the error body — a value no `If-Match` could ever
 * match — so a tag-less 412 is the exception, not the rule.
 */
export async function lostRace(
  precondition: IfMatch | undefined,
  otherwise: () => AppException,
  reread: () => Promise<{ readonly updatedAt: Date } | null | undefined>,
): Promise<AppException> {
  if (precondition === undefined) return otherwise();
  const row = await reread().catch(() => null);
  return staleOrPrecondition(precondition, otherwise, row?.updatedAt);
}

// ── Emitting the tag ─────────────────────────────────────────────────────

const VERSIONS = new WeakMap<object, Date>();

/**
 * Records the row version a view was projected from, without putting a field
 * on the wire: {@link EntityTagInterceptor} turns it into the `ETag` header.
 * For a view that already carries `updatedAt` this is not needed.
 */
export function withVersion<T extends object>(view: T, version: Date): T {
  VERSIONS.set(view, version);
  return view;
}

function versionOf(payload: unknown): Date | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined;
  const attached = VERSIONS.get(payload);
  if (attached !== undefined) return attached;
  const updatedAt = (payload as { readonly updatedAt?: unknown }).updatedAt;
  if (typeof updatedAt !== 'string') return undefined;
  const parsed = new Date(updatedAt);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/** Sets `ETag` on a successful single-resource response. */
@Injectable()
export class EntityTagInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const response = context.switchToHttp().getResponse<Response>();

    return next.handle().pipe(
      tap((payload) => {
        const version = versionOf(payload);
        if (version !== undefined) response.setHeader('ETag', entityTag(version));
      }),
    );
  }
}

/** Metadata the OpenAPI generator reads (`openapi.generator.ts`). */
export const ENTITY_TAG_METADATA = 'medora:entity-tag';
export interface EntityTagMetadata {
  /** The route honours `If-Match` (a write). */
  readonly ifMatch: boolean;
}

/**
 * Marks a route whose single-resource response carries the row's `ETag`;
 * `{ ifMatch: true }` on a write also documents that it honours `If-Match`
 * (the handler takes `@IfMatchHeader()`).
 */
export const EmitsEntityTag = (
  options: EntityTagMetadata = { ifMatch: false },
): MethodDecorator & ClassDecorator =>
  applyDecorators(SetMetadata(ENTITY_TAG_METADATA, options), UseInterceptors(EntityTagInterceptor));
