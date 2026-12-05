import { describe, expect, it } from 'vitest';

import { AppException } from '../errors/app.exception';

import {
  entityTag,
  parseIfMatch,
  resolveIfMatch,
  staleOrPrecondition,
} from './optimistic-concurrency';

const V = new Date('2026-12-06T10:00:00.123Z');

describe('entityTag', () => {
  it('is a weak tag of the epoch milliseconds', () => {
    expect(entityTag(V)).toBe(`W/"${String(V.getTime())}"`);
    expect(entityTag(V.toISOString())).toBe(entityTag(V));
  });
});

describe('parseIfMatch', () => {
  it('has no precondition when the header is absent', () => {
    expect(parseIfMatch(undefined)).toBeUndefined();
  });

  it('understands * and lists, weak or strong', () => {
    expect(parseIfMatch('*')).toEqual({ kind: 'any' });
    expect(parseIfMatch(`W/"1", "2"`)).toEqual({ kind: 'tags', versions: [1, 2] });
  });

  it('treats a well-formed foreign tag as one that can never match', () => {
    expect(parseIfMatch('"abc"')).toEqual({ kind: 'tags', versions: [-1] });
  });

  it.each(['', 'garbage', '"a" "b"', 'W/abc', '"a",'])('rejects %j as 400', (raw) => {
    expect(() => parseIfMatch(raw)).toThrowError(AppException);
    try {
      parseIfMatch(raw);
    } catch (error) {
      expect((error as AppException).getStatus()).toBe(400);
      expect((error as AppException).code).toBe('invalid_if_match');
    }
  });
});

describe('resolveIfMatch', () => {
  it('returns undefined without a header, unless the operation is required (428)', () => {
    expect(resolveIfMatch(undefined, V, 'x')).toBeUndefined();
    expect(() => resolveIfMatch(undefined, V, 'x', new Set(['x']))).toThrowError(
      expect.objectContaining({ code: 'precondition_required' }),
    );
  });

  it('returns the current version when the tag or * matches', () => {
    expect(resolveIfMatch(parseIfMatch(entityTag(V)), V, 'x')).toBe(V);
    expect(resolveIfMatch(parseIfMatch('*'), V, 'x')).toBe(V);
  });

  it('is a 412 carrying the current tag when it does not match', () => {
    try {
      resolveIfMatch(parseIfMatch('W/"1"'), V, 'x');
      expect.unreachable();
    } catch (error) {
      expect((error as AppException).getStatus()).toBe(412);
      expect((error as AppException).code).toBe('precondition_failed');
      expect((error as AppException).currentEtag).toBe(entityTag(V));
    }
  });
});

describe('staleOrPrecondition', () => {
  const conflict = (): AppException => AppException.conflict('lost', 'stale_write');

  it('keeps the 409 when the request carried no If-Match', () => {
    expect(staleOrPrecondition(undefined, conflict).getStatus()).toBe(409);
  });

  it('is a 412 when it did', () => {
    expect(staleOrPrecondition({ kind: 'any' }, conflict).getStatus()).toBe(412);
  });
});
