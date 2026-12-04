import { describe, expect, it } from 'vitest';

import { DEAD_LETTER_ERROR_MAX_CHARS, sanitizeDeadLetterError } from './dead-letter-redaction';

describe('sanitizeDeadLetterError (ADR-051)', () => {
  it('keeps an ordinary message untouched', () => {
    expect(sanitizeDeadLetterError('Job `x` exceeded its 5000 ms timeout.')).toBe(
      'Job `x` exceeded its 5000 ms timeout.',
    );
  });

  it.each([
    ['a postgres connection string', 'connect failed postgresql://medora:s3cret@db.internal:5432/medora', 's3cret'],
    ['a redis url', 'ECONNREFUSED redis://:hunter2@cache:6379/1', 'hunter2'],
    ['an https url with a token', 'GET https://api.example.com/v1?token=abc123def failed', 'abc123def'],
    ['a bearer token', 'upstream said 401 for Bearer abc.def-ghi_123', 'abc.def-ghi_123'],
    [
      'a jwt',
      'bad token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
      'eyJhbGciOiJIUzI1NiJ9',
    ],
    ['a key=value secret', 'config invalid: api_key=AKIA1234 and password: "p@ss word"', 'AKIA1234'],
    ['a quoted password', 'config invalid: password: "p@ss word"', 'p@ss'],
    ['an email address', 'could not notify jane.doe+x@hospital.example.org', 'jane.doe'],
    ['a patient public id', 'row for PT-1004 locked', 'PT-1004'],
    ['an appointment public id', 'appointment APT-20260101-0042 stale', 'APT-20260101-0042'],
    ['a long hex digest', 'hash mismatch 0123456789abcdef0123456789abcdef0123456789abcdef', '0123456789abcdef0123'],
  ])('strips %s', (_label, raw, leaked) => {
    const out = sanitizeDeadLetterError(raw);

    expect(out).not.toContain(leaked);
    expect(out).toMatch(/\[redacted|Bearer \[redacted\]/);
  });

  it('keeps a uuid, which an operator needs to find the row', () => {
    const id = '3f2b8c1e-5a4d-4e2b-9c1a-7d6e5f4a3b2c';

    expect(sanitizeDeadLetterError(`dead letter ${id} not found`)).toContain(id);
  });

  it('collapses whitespace and substitutes a fallback for an empty message', () => {
    expect(sanitizeDeadLetterError('two\n   lines')).toBe('two lines');
    expect(sanitizeDeadLetterError('  \n ')).toBe('The job failed without a message.');
  });

  it('bounds the length, ellipsis included', () => {
    const out = sanitizeDeadLetterError('word '.repeat(2_000));

    expect(out).toHaveLength(DEAD_LETTER_ERROR_MAX_CHARS);
    expect(out.endsWith('…')).toBe(true);
  });

  it('redacts before it truncates, so a cut cannot leave the head of a secret', () => {
    const raw = `${'x '.repeat(497)}password=${'S'.repeat(40)}`;
    const out = sanitizeDeadLetterError(raw);

    expect(out).not.toContain('SSSS');
  });
});
