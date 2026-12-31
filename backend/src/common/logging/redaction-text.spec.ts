import { Writable } from 'node:stream';

import pinoHttp, { type Options } from 'pino-http';
import { describe, expect, it } from 'vitest';

import { describeError, serializeLoggedError } from './error-description';
import { buildLoggerOptions } from './logger.config';
import { EMAIL_MASK, maskLogArguments, maskLoggedText, REDACTED_KEYS } from './redaction';

/**
 * Free-text masking (#55, ADR-061 §3 item 11): what key-based redaction
 * cannot reach — a handle or an address inside a sentence.
 *
 * The URL mask has its own spec (`redaction-url.spec.ts`); this covers the
 * other three places a handle can reach a log line: an error's message and
 * stack, a message string a call site built, and a string value in the
 * logged object.
 */
const HANDLE = 'PT-7K2M9Q45';
const MASKED = 'PT-****45';
const EMAIL = 'mona.adel@example.com';

/** Every line one logger call writes, as JSON, with production's options. */
function logLines(write: (logger: ReturnType<typeof pinoHttp>['logger']) => void): string[] {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });

  const options = buildLoggerOptions({ appEnv: 'production' }).pinoHttp as Options;
  write(pinoHttp(options, sink).logger);
  return lines;
}

describe('maskLoggedText', () => {
  it.each([
    [`Key (public_id)=(${HANDLE}) already exists.`, `Key (public_id)=(${MASKED}) already exists.`],
    [`550 5.1.1 <${EMAIL}> rejected`, `550 5.1.1 <${EMAIL_MASK}> rejected`],
    [`chart ${HANDLE.toLowerCase()} for ${EMAIL}`, `chart ${MASKED} for ${EMAIL_MASK}`],
    // A handle-shaped local part does not leave the domain behind.
    ['pt-1001@example.com', EMAIL_MASK],
    // A platform API key keeps its displayable prefix only (#411).
    ['Key mdra_live_0a1b2c.ab-CD_ef-12 refused', 'Key mdra_live_0a1b2c.[redacted] refused'],
    ['Key mdra_live_0a1b2c%2Eab-CD_ef-12 refused', 'Key mdra_live_0a1b2c.[redacted] refused'],
    ['Key mdra_live_0a1b2c%252eab-CD_ef-12 refused', 'Key mdra_live_0a1b2c.[redacted] refused'],
    // Untouched: appointment handles, record handles, ordinary text.
    ['APT-123456 confirmed', 'APT-123456 confirmed'],
    ['MR-100429 and LAB-100429', 'MR-100429 and LAB-100429'],
    ['Connection terminated unexpectedly', 'Connection terminated unexpectedly'],
    // A versioned package path in a stack is not an address.
    ['at node_modules/.pnpm/pino@9.1.0/node_modules/pino/lib/proto.js:12:3', 'at node_modules/.pnpm/pino@9.1.0/node_modules/pino/lib/proto.js:12:3'],
  ])('logs %j as %j', (input, expected) => {
    expect(maskLoggedText(input)).toBe(expected);
  });
});

describe('maskLogArguments', () => {
  it('masks string arguments and string values one level into the merge object', () => {
    const merge = { entityId: HANDLE, audit: { entityId: HANDLE, actor: EMAIL }, count: 3 };
    const [object, message] = maskLogArguments([merge, `read ${HANDLE}`]);

    expect(object).toEqual({ entityId: MASKED, audit: { entityId: MASKED, actor: EMAIL_MASK }, count: 3 });
    expect(message).toBe(`read ${MASKED}`);
    // The caller's object is copied, not rewritten.
    expect(merge.entityId).toBe(HANDLE);
  });

  it('leaves an Error, and anything deeper than one level, to the serialisers', () => {
    const error = new Error(HANDLE);
    const [object] = maskLogArguments([{ err: error, a: { b: { c: HANDLE } } }]);

    expect((object as { err: unknown }).err).toBe(error);
    expect(object).toMatchObject({ a: { b: { c: HANDLE } } });
  });

  it('returns the caller’s own arguments, uncopied, when nothing needs masking (fast path)', () => {
    const merge = { job: 'audit.retention-sweep', durationMs: 12, nested: { attempt: 2 } };
    const args = [merge, 'Job attempt succeeded'];

    const out = maskLogArguments(args);

    expect(out).toBe(args);
    expect(out[0]).toBe(merge);
  });

  it('copies only the branch that changed', () => {
    const untouched = { attempt: 2 };
    const [object] = maskLogArguments([{ entityId: HANDLE, untouched }]);

    expect((object as { untouched: unknown }).untouched).toBe(untouched);
  });

  it('never throws, whatever it is handed', () => {
    const hostile = {
      get boom(): string {
        throw new Error('getter');
      },
    };
    expect(() => maskLogArguments([hostile, 'x'])).not.toThrow();
  });
});

describe('describeError masks the free text it keeps', () => {
  it('masks a handle and an address in an ordinary error’s message and stack', () => {
    const described = describeError(new Error(`Could not load ${HANDLE} for ${EMAIL}`));

    expect(described).toMatchObject({ type: 'Error', message: `Could not load ${MASKED} for ${EMAIL_MASK}` });
    const text = JSON.stringify(described);
    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain(EMAIL);
    // The frames survive: still diagnosable.
    expect((described as { stack?: string }).stack).toContain('redaction-text.spec.ts');
  });

  it('masks a message a call site already reduced to a string', () => {
    expect(serializeLoggedError(`job failed for ${HANDLE}`)).toBe(`job failed for ${MASKED}`);
  });
});

describe('what the production logger writes (#55)', () => {
  it('masks an error’s message and stack under `err`', () => {
    const lines = logLines((logger) => {
      logger.error({ err: new Error(`boom on ${HANDLE} (${EMAIL})`) }, 'probe');
    });

    const text = lines.join('\n');
    expect(text).toContain(MASKED);
    expect(text).not.toContain(HANDLE);
    expect(text).not.toContain(EMAIL);
  });

  it('masks the message string and a top-level string field (the `logMethod` hook)', () => {
    const lines = logLines((logger) => {
      logger.warn({ entityId: HANDLE, action: 'patients.read' }, `Using a fallback for ${HANDLE}`);
    });

    const line = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(line).toMatchObject({ entityId: MASKED, action: 'patients.read', msg: `Using a fallback for ${MASKED}` });
  });

  it('masks a format-string argument too', () => {
    const lines = logLines((logger) => {
      logger.info('chart %s opened by %s', HANDLE, EMAIL);
    });

    expect(lines.join('\n')).toContain(`chart ${MASKED} opened by ${EMAIL_MASK}`);
  });

  it('censors the patient-identifying keys added for #55', () => {
    for (const key of ['patientName', 'emergencyContacts', 'insurance', 'chronicConditions', 'medicalNotes']) {
      expect(REDACTED_KEYS).toContain(key);
    }
    const lines = logLines((logger) => {
      logger.info({ data: { patientName: 'Mona Adel', chronicConditions: ['asthma'] } }, 'probe');
    });

    const text = lines.join('\n');
    expect(text).not.toContain('Mona Adel');
    expect(text).not.toContain('asthma');
  });

  it('does not censor `err.message`: `message` is deliberately not a redacted key', () => {
    expect(REDACTED_KEYS).not.toContain('message');
    const lines = logLines((logger) => {
      logger.error({ err: new Error('Connection terminated unexpectedly') }, 'probe');
    });

    expect(lines.join('\n')).toContain('Connection terminated unexpectedly');
  });
});
