import { describe, expect, it } from 'vitest';

import {
  DEAD_LETTER_ERROR_MAX_CHARS,
  classifyFailure,
  describeFailure,
  sanitizeDeadLetterError,
} from './dead-letter-redaction';

describe('sanitizeDeadLetterError (ADR-051)', () => {
  it('keeps an ordinary message untouched', () => {
    expect(sanitizeDeadLetterError('Job `x` exceeded its 5000 ms timeout.')).toBe(
      'Job `x` exceeded its 5000 ms timeout.',
    );
  });

  it.each([
    [
      'a postgres connection string',
      'connect failed postgresql://medora:s3cret@db.internal:5432/medora',
      's3cret',
    ],
    ['a redis url', 'ECONNREFUSED redis://:hunter2@cache:6379/1', 'hunter2'],
    [
      'an https url with a token',
      'GET https://api.example.com/v1?token=abc123def failed',
      'abc123def',
    ],
    ['a bearer token', 'upstream said 401 for Bearer abc.def-ghi_123', 'abc.def-ghi_123'],
    [
      'a jwt',
      'bad token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk',
      'eyJhbGciOiJIUzI1NiJ9',
    ],
    [
      'a key=value secret',
      'config invalid: api_key=AKIA1234 and password: "p@ss word"',
      'AKIA1234',
    ],
    ['a quoted password', 'config invalid: password: "p@ss word"', 'p@ss'],
    ['an email address', 'could not notify jane.doe+x@hospital.example.org', 'jane.doe'],
    ['a patient public id', 'row for PT-1004 locked', 'PT-1004'],
    ['an appointment public id', 'appointment APT-20260101-0042 stale', 'APT-20260101-0042'],
    [
      'a long hex digest',
      'hash mismatch 0123456789abcdef0123456789abcdef0123456789abcdef',
      '0123456789abcdef0123',
    ],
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
    [
      'a JSON password whose value has a space after the colon',
      'body {"password" : "two words"} rejected',
      'two words',
    ],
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
    expect(sanitizeDeadLetterError('compass bypassed: 3 checks')).toBe(
      'compass bypassed: 3 checks',
    );
  });
});

describe('sanitizeDeadLetterError — row-quoting segments (H2)', () => {
  it.each([
    [
      'a prisma invocation',
      'Invalid `prisma.patient.create()` invocation: { data: { firstName: "Maria" } }',
      'Maria',
    ],
    [
      'a failing row',
      'null value in column "x" Failing row contains (1, Maria Gonzalez, 2980101)',
      'Maria',
    ],
    [
      'a duplicate key',
      'duplicate key Key (national_id)=(29801010101) already exists.',
      '29801010101',
    ],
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
    const out = describeFailure(
      Object.assign(new Error('Key (x)=(secret-value)'), { code: 'P2025' }),
    );

    expect(out).not.toContain('secret-value');
    expect(out).toContain('P2025');
  });

  it('keeps only class, SQLSTATE and constraint of a pg error', () => {
    const error = Object.assign(
      new Error('duplicate key value violates unique constraint "u" Key (email)=(a@b.c)'),
      {
        name: 'error',
        code: '23505',
        severity: 'ERROR',
        constraint: 'patients_national_id_key',
        detail: 'Key (national_id)=(2980) already exists.',
      },
    );

    const out = describeFailure(error);

    expect(out).toContain('23505');
    expect(out).toContain('patients_national_id_key');
    expect(out).not.toContain('a@b.c');
    expect(out).not.toContain('2980');
  });

  it('drops an unsafe constraint name rather than quote it', () => {
    const out = describeFailure(
      Object.assign(new Error('x'), {
        code: '23505',
        severity: 'ERROR',
        constraint: 'Maria "Gonzalez"; secret',
      }),
    );

    expect(out).not.toContain('Maria');
  });

  it('keeps the sanitized message of any other error', () => {
    expect(describeFailure(new Error('store refused'))).toBe('store refused');
    expect(describeFailure('a bare string')).toBe('a bare string');
    expect(describeFailure(new Error('db at postgres://u:p@h/x'))).not.toContain('p@h');
  });
});

describe('sanitizeDeadLetterError — cheap residual leaks', () => {
  it.each([
    ['a Cookie header', 'Cookie: sid=SESSIONVAL; other=2', 'SESSIONVAL'],
    ['a Set-Cookie header', 'Set-Cookie: session=SESSIONVAL2; HttpOnly', 'SESSIONVAL2'],
    ['an AWS key id', 'AKIAIOSFODNN7EXAMPLE failed', 'AKIAIOSFODNN7EXAMPLE'],
    ['an sk- key', 'rejected sk-ant-api03-abcDEF12345xyz', 'abcDEF12345xyz'],
    ['a platform API key', 'refused mdra_live_0a1b2c.ab-CD_ef-12', 'ab-CD_ef-12'],
    ['a platform API key with its dot encoded', 'refused mdra_live_0a1b2c%2Eab-CD_ef-12', 'ab-CD_ef-12'],
    ['a short Basic value', 'Basic dTpw', 'dTpw'],
    ['a padded short Basic value', 'Basic YQ==', 'YQ'],
    ['a passphrase', 'passphrase=hello', 'hello'],
    ['a session id', 'sessionId=abcd1234 expired', 'abcd1234'],
    ['an otp', 'otp=123456 invalid', '123456'],
  ])('strips %s', (_label, raw, leaked) => {
    expect(sanitizeDeadLetterError(raw)).not.toContain(leaked);
  });
});

describe('redactor run time (ReDoS regression)', () => {
  const N = 100_000;
  const inputs: Array<[string, string]> = [
    ['quoted userinfo', `http://${'"a"'.repeat(22)}`],
    ['quoted userinfo, long', `http://${'"a"'.repeat(N / 3)}`],
    ['a. repeated', 'a.'.repeat(N / 2)],
    ['email-ish', `${'a.'.repeat(N / 2)}@`],
    ['PT- repeated', 'PT-'.repeat(N / 3)],
    ['one long token', 'A'.repeat(N)],
    ['a:// repeated', 'a://'.repeat(N / 4)],
    ['a@a@ repeated', 'a@a@'.repeat(N / 4)],
    ['Key ( repeated', 'Key (a)=('.repeat(N / 9)],
    ['password= repeated', 'password='.repeat(N / 9)],
    ['authorization: repeated', 'authorization: '.repeat(N / 15)],
    ['Bearer repeated', 'Bearer '.repeat(N / 7)],
    ['blank run', ' '.repeat(N)],
    // Cubic in the old `[…]*(?:keyword)[…]*` key rule (3.2 s at 4096 characters).
    ['otp. repeated', 'otp.'.repeat(N / 4)],
    ['auth- repeated', 'auth-'.repeat(N / 5)],
    ['x.secret. repeated', 'x.secret.'.repeat(N / 9)],
    ['token. repeated', 'token.'.repeat(N / 6)],
    ['full-width token. repeated', 'ｔｏｋｅｎ．'.repeat(N / 6)],
    ['session_id. repeated', 'session_id.'.repeat(N / 11)],
  ];

  // The bounds catch super-linear blowups, not a fast machine: the linear
  // rules take ~20-60 ms locally but over 230 ms on a loaded CI runner, while
  // the cubic key rule took 3.2 s at only 4096 characters. Keep them loose.
  it.each(inputs)('finishes %s at 100k characters in under 1000 ms', (_label, input) => {
    const started = performance.now();
    sanitizeDeadLetterError(input);
    describeFailure(new Error(input));

    expect(performance.now() - started).toBeLessThan(1000);
  });

  it.each([
    ['otp. at the scan cap', 'otp.'.repeat(1024)],
    ['auth- at the scan cap', 'auth-'.repeat(820)],
  ])('finishes %s (4096 characters, inside the cap) in under 500 ms', (_label, input) => {
    const started = performance.now();
    sanitizeDeadLetterError(input);

    expect(performance.now() - started).toBeLessThan(500);
  });

  it('still redacts a secret key matched as one whole token', () => {
    expect(sanitizeDeadLetterError('x.secret.key: sss')).toBe('x.secret.key: [redacted]');
    expect(sanitizeDeadLetterError('compass=north')).toBe('compass=north');
  });

  it('cuts the input before any rule runs, so a late secret is simply not kept', () => {
    expect(sanitizeDeadLetterError(`${'x '.repeat(3000)}password=late`)).not.toContain('late');
  });
});

describe('classifyFailure — the only text a durable dead letter keeps', () => {
  it('names the class, code and constraint of a Prisma error', () => {
    const error = Object.assign(new Error('message with Maria Lopez'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
      meta: { target: ['patients_national_id_key'] },
    });

    expect(classifyFailure(error)).toBe(
      'PrismaClientKnownRequestError P2002 (patients_national_id_key)',
    );
  });

  it('keeps a plain error to its class: no message, ever', () => {
    expect(classifyFailure(new Error('SMS to Maria Lopez failed'))).toBe('Error');
    expect(classifyFailure(new TypeError('Key (national_id)=(299), retrying'))).toBe('TypeError');
  });

  it('refuses an attacker-shaped name, code and targets', () => {
    const error = Object.assign(new Error('x'), {
      name: 'Maria_Lopez_29901011234567',
      code: 'P2002 Maria Lopez',
      meta: { target: 'Maria Lopez' },
      constraint: 'Mixed_Case',
    });

    expect(classifyFailure(error)).toBe('Error');
  });

  it('keeps only lowercase identifiers, at most five', () => {
    const error = Object.assign(new Error('x'), {
      code: '23505',
      constraint: 'patients_nid_key',
      meta: { target: ['a', 'b', 'c', 'd', 'e', 'f', 'Maria Lopez'] },
    });

    expect(classifyFailure(error)).toBe('Error 23505 (a,b,c,d,e)');
  });

  it("accepts this repository's own lowercase code and a Node code, and rejects other shapes", () => {
    expect(classifyFailure(Object.assign(new Error('x'), { code: 'job_blocked' }))).toBe(
      'Error job_blocked',
    );
    expect(classifyFailure(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }))).toBe(
      'Error ECONNREFUSED',
    );
    expect(classifyFailure(Object.assign(new Error('x'), { code: 'Maria Lopez' }))).toBe('Error');
    expect(classifyFailure(Object.assign(new Error('x'), { code: 42 }))).toBe('Error');
  });

  it('falls back to the constructor name when `name` is not class-shaped', () => {
    class ProviderError extends Error {}
    const error = new ProviderError('x');
    error.name = 'maria lopez';

    expect(classifyFailure(error)).toBe('ProviderError');
  });

  it('never throws, whatever it is given', () => {
    const throwing = {
      get name(): string {
        throw new Error('boom');
      },
      get code(): string {
        throw new Error('boom');
      },
      get meta(): never {
        throw new Error('boom');
      },
    };
    const hostile = new Proxy(
      {},
      {
        get: () => {
          throw new Error('trap');
        },
        has: () => {
          throw new Error('trap');
        },
      },
    );
    const values: unknown[] = [
      throwing,
      hostile,
      Object.create(null),
      null,
      undefined,
      42,
      'password=x Maria',
      Symbol('x'),
      10n,
      () => 1,
      {
        name: {
          toString: () => {
            throw new Error('x');
          },
        },
      },
    ];

    for (const value of values) {
      expect(() => classifyFailure(value), String(typeof value)).not.toThrow();
      expect(() => describeFailure(value), String(typeof value)).not.toThrow();
      expect(classifyFailure(value)).toMatch(/^[A-Za-z0-9_ ,()]+$/);
    }
    expect(classifyFailure(throwing)).toBe('Error');
    expect(classifyFailure(null)).toBe('Error');
  });
});
