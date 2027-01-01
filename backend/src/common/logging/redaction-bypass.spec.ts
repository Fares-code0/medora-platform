import { createServer } from 'node:http';
import { Writable } from 'node:stream';

import express from 'express';
import pinoHttp, { type Options } from 'pino-http';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { describeLoggedErrors } from './error-description';
import { buildLoggerOptions } from './logger.config';
import { REDACTED_KEYS } from './redaction';

/**
 * Bypass probes for the log redaction (#55, ADR-061 §3 item 11), from the
 * engineering review of 2026-12-11 (`backend/docs/PHI_LOG_REDACTION_REVIEW.md`,
 * "Engineering review answers").
 *
 * Every assertion is on what the production logger writes — the JSON at
 * pino's destination, after the `logMethod` hook, the serialisers and
 * `redact` — never on the arguments a call site passed.
 *
 * All values are synthetic. `PT-7K2M9Q45` is the handle the owner's example
 * in ADR-061 uses; the address is on a reserved `.test` domain.
 */
const HANDLE = 'PT-7K2M9Q45';
const MASKED = 'PT-****45';
const EMAIL = 'synthetic.probe@example.test';
const NAME = 'Synthetic Probe Name';

type PinoLogger = ReturnType<typeof pinoHttp>['logger'];

function productionOptions(): Options {
  return buildLoggerOptions({ appEnv: 'production' }).pinoHttp as Options;
}

function captureSink(lines: string[]): Writable {
  return new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });
}

/** Every line one logger call writes, as text, with production's options. */
function logged(write: (logger: PinoLogger) => void): string {
  const lines: string[] = [];
  write(pinoHttp(productionOptions(), captureSink(lines)).logger);
  return lines.join('\n');
}

function firstLine(text: string): Record<string, unknown> {
  return JSON.parse(text.split('\n')[0] ?? '{}') as Record<string, unknown>;
}

/**
 * A stand-in for a Prisma known-request error with the shape observed from
 * the real driver adapter (`test/phi-log-prisma-errors.e2e-spec.ts` proves
 * the same against Postgres): the value Postgres refused is quoted in the
 * message and in the enumerable `meta`.
 */
class PrismaClientKnownRequestError extends Error {
  readonly code = 'P2010';
  readonly meta = {
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: { originalMessage: `invalid input syntax for type uuid: "${HANDLE}"` },
    },
  };

  constructor() {
    super(`Raw query failed. Message: \`invalid input syntax for type uuid: "${HANDLE}"\``);
    this.name = 'PrismaClientKnownRequestError';
  }
}

describe('defect fixed: an error logged without a message (pino copies `err.message` into `msg`)', () => {
  it('masks the `msg` of `logger.error(error)`', () => {
    const text = logged((logger) => {
      logger.error(new Error(`could not load ${HANDLE} for ${EMAIL}`));
    });

    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain(EMAIL);
    expect(firstLine(text)).toMatchObject({ msg: `could not load ${MASKED} for [email]` });
  });

  it('masks the `msg` of `logger.error({ err: error })` with no message', () => {
    const text = logged((logger) => {
      logger.error({ err: new Error(`could not load ${HANDLE}`), job: 'probe' });
    });

    expect(text).not.toContain(HANDLE);
    expect(firstLine(text)).toMatchObject({ msg: `could not load ${MASKED}`, job: 'probe' });
  });

  it('writes no Prisma message into `msg`: the class and code stand in, as under `err`', () => {
    const text = logged((logger) => {
      logger.error(new PrismaClientKnownRequestError());
      logger.error({ err: new PrismaClientKnownRequestError() });
    });

    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain('invalid input syntax');
    const line = firstLine(text);
    expect(line.msg).toBeUndefined();
    expect(line.err).toMatchObject({ type: 'PrismaClientKnownRequestError', errorCode: 'P2010' });
  });

  it('keeps an explicit message beside a bare error', () => {
    const text = logged((logger) => {
      logger.error(new Error('Connection terminated unexpectedly'), 'Database health check failed');
    });

    expect(firstLine(text)).toMatchObject({
      msg: 'Database health check failed',
      err: { type: 'Error', message: 'Connection terminated unexpectedly' },
    });
  });
});

describe('defect fixed: an error under a key other than `err` (no serialiser applied)', () => {
  it.each([
    ['{ error }', (error: Error) => ({ error })],
    ['{ cause }', (error: Error) => ({ cause: error })],
    ['{ data: { err } }', (error: Error) => ({ data: { err: error } })],
    ['{ errors: [error] }', (error: Error) => ({ errors: [error] })],
  ])('writes only the description for %s — never `meta`', (_label, shape) => {
    const text = logged((logger) => {
      logger.error(shape(new PrismaClientKnownRequestError()), 'probe');
    });

    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain('driverAdapterError');
    expect(text).toContain('"type":"PrismaClientKnownRequestError"');
    expect(text).toContain('"errorCode":"P2010"');
  });

  it('masks an ordinary error’s message under any key, keeping it readable', () => {
    const text = logged((logger) => {
      logger.warn({ error: new Error(`retry for ${HANDLE}`) }, 'probe');
    });

    expect(text).not.toContain(HANDLE);
    expect(text).toContain(`retry for ${MASKED}`);
  });

  it('copies, never mutates, and returns the caller’s arguments when there is no error', () => {
    const merge = { job: 'audit.retention-sweep', nested: { attempt: 2 } };
    const args = [merge, 'Job attempt succeeded'];
    expect(describeLoggedErrors(args)).toBe(args);

    const error = new Error('x');
    const withError = { error };
    const [out] = describeLoggedErrors([withError]);
    expect(withError.error).toBe(error);
    expect(out).not.toBe(withError);
  });
});

describe('defect fixed: the request id on the access log', () => {
  it('masks a handle sent as `X-Correlation-Id`, and keeps a uuid as sent', async () => {
    const lines: string[] = [];
    const middleware = pinoHttp(productionOptions(), captureSink(lines));
    const server = createServer((req, res) => {
      middleware(req, res);
      res.end('ok');
    });

    const uuid = '0f8c1a52-3b7e-4d2a-9c61-5e4f8b2d7a10';
    await request(server).get('/api/v1/health').set('X-Correlation-Id', HANDLE);
    await request(server).get('/api/v1/health').set('X-Correlation-Id', uuid);

    const text = lines.join('\n');
    expect(text).not.toContain(HANDLE);
    expect(text).toContain(`"id":"${MASKED}"`);
    expect(text).toContain(`"id":"${uuid}"`);
  });
});

describe('verified: what the access log carries and never carries', () => {
  it('writes id, method, masked path and status — no header, cookie, query or body', async () => {
    const lines: string[] = [];
    const app = express();
    app.use(pinoHttp(productionOptions(), captureSink(lines)));
    app.post('/api/v1/patients/:patientId/notes', (req, res) => {
      req.log.warn('while the request runs');
      req.resume();
      req.on('end', () => {
        res.statusCode = 404;
        res.end('{}');
      });
    });

    await request(app)
      .post(
        `/api/v1/patients/${HANDLE.toLowerCase()}/notes?q=${encodeURIComponent(NAME)}&email=${EMAIL}`,
      )
      .set('Authorization', 'Bearer synthetic.jwt.value')
      .set('Cookie', 'refresh_token=synthetic-refresh-value')
      .set('X-Correlation-Id', 'probe-observability-1')
      .send({ fullName: NAME, email: EMAIL, notes: 'synthetic note text' });

    const text = lines.join('\n');
    for (const leaked of [
      HANDLE.toLowerCase(),
      NAME,
      encodeURIComponent(NAME),
      EMAIL,
      'synthetic.jwt.value',
      'synthetic-refresh-value',
      'synthetic note text',
    ]) {
      expect(text).not.toContain(leaked);
    }
    // Still debuggable: the request id, method, masked path, status and timing.
    const [during, after] = lines;
    expect(JSON.parse(after ?? '')).toMatchObject({
      req: { id: 'probe-observability-1', method: 'POST' },
      path: `/api/v1/patients/${MASKED}/notes`,
      res: { statusCode: 404 },
      responseTime: expect.any(Number) as number,
    });
    // A line written meanwhile carries the same id and no address.
    const { req } = JSON.parse(during ?? '') as { req: unknown };
    expect(req).toEqual({ id: 'probe-observability-1', method: 'POST' });
    expect(during).not.toContain('/api/');
  });
});

describe('verified: a platform API key sent as a header (#411)', () => {
  it('is censored by its path when a request is logged with its headers', () => {
    const lines: string[] = [];
    // The production `req` serialiser writes no headers at all. Without it, the
    // paths are the only thing between a header and the log.
    const options = { ...productionOptions(), wrapSerializers: false, serializers: {} };
    const headers = { 'x-api-key': 'synthetic-key-value', accept: 'text/plain' };
    pinoHttp(options, captureSink(lines)).logger.warn({ req: { headers } }, 'probe');

    expect(firstLine(lines.join('\n'))).toMatchObject({
      req: { headers: { 'x-api-key': '[redacted]', accept: 'text/plain' } },
    });
  });
});

describe('verified: a stored insurance row (#410)', () => {
  it('writes neither the number, its ciphertext nor its digest, in either spelling', () => {
    const [number, cipher, digest] = ['POL-7741-9982', 'c1f0e7', 'd19e57'];
    for (const row of [
      { policyNumber: number, policyNumberEnc: cipher, policyNumberHash: digest },
      { policy_number: number, policy_number_enc: cipher, policy_number_hash: digest },
    ]) {
      const text = logged((logger) => logger.warn({ row, ...row }, 'stored row'));
      expect(text).toContain('stored row');
      for (const value of [number, cipher, digest]) expect(text).not.toContain(value);
    }
  });
});

describe('verified: error shapes the allow-list already contains', () => {
  it('does not follow `cause`', () => {
    const text = logged((logger) => {
      logger.error(
        { err: new Error('outer', { cause: new Error(`inner ${HANDLE} ${NAME}`) }) },
        'probe',
      );
    });

    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain(NAME);
    expect(text).toContain('"message":"outer"');
  });

  it('does not write the errors inside an AggregateError', () => {
    const text = logged((logger) => {
      logger.error(
        { err: new AggregateError([new Error(`${HANDLE} ${NAME}`)], 'several failed') },
        'probe',
      );
    });

    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain(NAME);
    expect(text).toContain('"type":"AggregateError"');
  });

  it('writes an error’s enumerable extras nowhere', () => {
    const error = Object.assign(new Error('refused'), {
      detail: `Failing row contains (${NAME}, ${HANDLE})`,
    });
    const text = logged((logger) => {
      logger.error({ err: error }, 'probe');
    });

    expect(text).not.toContain(NAME);
    expect(text).not.toContain(HANDLE);
  });

  it('writes a Map or a Set as `{}`', () => {
    const text = logged((logger) => {
      logger.info({ m: new Map([['k', HANDLE]]), s: new Set([NAME]) }, 'probe');
    });

    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain(NAME);
  });

  it('masks a format argument that is an object (`%j`, `%o`)', () => {
    const text = logged((logger) => {
      logger.info('chart %j and %o', { id: HANDLE }, { id: HANDLE });
    });

    expect(text).not.toContain(HANDLE);
  });
});

/**
 * Current behaviour outside the backstop's documented reach. These assert
 * what the logger does **today**, so a reviewer can see each limit run;
 * they are not the desired behaviour. Each is a Security-Lead question in
 * the review pack (Q8, and the key-variant question). No call site in
 * `src/` uses any of these shapes with a patient identifier today.
 */
describe('known limits awaiting a Security decision (current behaviour, not a target)', () => {
  it('Q8: a string two levels into the merge object is not masked', () => {
    const text = logged((logger) => {
      logger.info({ a: { b: { c: HANDLE } } }, 'probe');
    });
    expect(text).toContain(HANDLE);
  });

  it('Q8: a class instance (not a plain object) is not walked', () => {
    class Carrier {
      readonly publicId = HANDLE;
    }
    const text = logged((logger) => {
      logger.info({ carrier: new Carrier() }, 'probe');
    });
    expect(text).toContain(HANDLE);
  });

  it('Q8: child-logger bindings do not pass the `logMethod` hook', () => {
    const text = logged((logger) => {
      logger.child({ entityId: HANDLE }).info('probe');
    });
    expect(text).toContain(HANDLE);
  });

  it('Q12: key censoring is exact-match — case and snake_case variants pass', () => {
    expect(REDACTED_KEYS).toContain('fullName');
    const text = logged((logger) => {
      logger.info({ full_name: NAME, FullName: NAME }, 'probe');
    });
    expect(text).toContain(NAME);
  });
});
