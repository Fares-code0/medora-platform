import { describe, expect, it } from 'vitest';

import { DEAD_LETTER_ERROR_MAX_CHARS, describeFailure, sanitizeDeadLetterError } from './dead-letter-redaction';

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

describe('sanitizeDeadLetterError — review H1', () => {
  it.each([
    ['a JSON password', '{"password":"hunter2"}', 'hunter2'],
    ['a JSON password with a space', '{"password": "a b"}', 'a b'],
    ['a JSON password whose value has a space after the colon', 'body {"password" : "two words"} rejected', 'two words'],
    ['an escaped quote inside a value', 'password="ab\\"cd"', 'cd'],
    ['an Authorization scheme and value', 'Authorization: Token sk_live_abcdef', 'sk_live_abcdef'],
    ['an Authorization scheme in JSON', '{"authorization":"ApiKey zzz999"}', 'zzz999'],
    ['a quoted password with ) in a URL', 'postgres://user:"pa)ss"@h/db refused', 'pa)ss'],
    ['a password with a space in a URL', 'postgres://user:"pa ss"@h/db refused', 'pa ss'],
    ['a password containing a slash in a URL', 'redis://u:p/w@h:6379 refused', 'p/w'],
    ['a bare `pass`', 'login failed pass: x', 'pass: x'],
    ['a zero-width split key', 'token\u200B=abc123', 'abc123'],
    ['a soft-hyphen split key', 'pass\u00ADword=abc123', 'abc123'],
    ['a full-width separator', 'password＝abc123', 'abc123'],
  ])('strips %s', (_label, raw, leaked) => {
    const out = sanitizeDeadLetterError(raw);

    expect(out).not.toContain(leaked);
    expect(out).toContain('[redacted');
  });

  it('does not touch an unrelated word that merely contains `pass`', () => {
    expect(sanitizeDeadLetterError('compass bypassed: 3 checks')).toBe('compass bypassed: 3 checks');
  });
});

describe('sanitizeDeadLetterError — row-quoting segments (H2)', () => {
  it.each([
    ['a prisma invocation', 'Invalid `prisma.patient.create()` invocation: { data: { firstName: "Maria" } }', 'Maria'],
    ['a failing row', 'null value in column "x" Failing row contains (1, Maria Gonzalez, 2980101)', 'Maria'],
    ['a duplicate key', 'duplicate key Key (national_id)=(29801010101) already exists.', '29801010101'],
    ['a DETAIL line', 'insert failed\nDETAIL: Key (email)=(a@b.c) is duplicated', 'duplicated'],
  ])('cuts %s', (_label, raw, leaked) => {
    expect(sanitizeDeadLetterError(raw)).not.toContain(leaked);
  });
});

describe('describeFailure (H2)', () => {
  class PrismaClientKnownRequestError extends Error {
    constructor(
      message: string,
      readonly code: string,
      readonly meta: unknown,
    ) {
      super(message);
      this.name = 'PrismaClientKnownRequestError';
    }
  }

  it('keeps only class, code and target of a Prisma error', () => {
    const error = new PrismaClientKnownRequestError(
      'Invalid `prisma.patient.create()` invocation: { data: { firstName: "Maria" } } Unique constraint failed',
      'P2002',
      { target: ['national_id'], modelName: 'Patient' },
    );

    const out = describeFailure(error);

    expect(out).toContain('PrismaClientKnownRequestError');
    expect(out).toContain('P2002');
    expect(out).toContain('national_id');
    expect(out).not.toContain('Maria');
    expect(out).not.toContain('invocation');
  });

  it('recognises a Prisma error by its P-code even without the class name', () => {
    const out = describeFailure(Object.assign(new Error('Key (x)=(secret-value)'), { code: 'P2025' }));

    expect(out).not.toContain('secret-value');
    expect(out).toContain('P2025');
  });

  it('keeps only class, SQLSTATE and constraint of a pg error', () => {
    const error = Object.assign(new Error('duplicate key value violates unique constraint "u" Key (email)=(a@b.c)'), {
      name: 'error',
      code: '23505',
      severity: 'ERROR',
      constraint: 'patients_national_id_key',
      detail: 'Key (national_id)=(2980) already exists.',
    });

    const out = describeFailure(error);

    expect(out).toContain('23505');
    expect(out).toContain('patients_national_id_key');
    expect(out).not.toContain('a@b.c');
    expect(out).not.toContain('2980');
  });

  it('drops an unsafe constraint name rather than quote it', () => {
    const out = describeFailure(
      Object.assign(new Error('x'), { code: '23505', severity: 'ERROR', constraint: 'Maria "Gonzalez"; secret' }),
    );

    expect(out).not.toContain('Maria');
  });

  it('keeps the sanitized message of any other error', () => {
    expect(describeFailure(new Error('store refused'))).toBe('store refused');
    expect(describeFailure('a bare string')).toBe('a bare string');
    expect(describeFailure(new Error('db at postgres://u:p@h/x'))).not.toContain('p@h');
  });
});
