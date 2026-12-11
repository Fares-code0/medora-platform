import { Writable } from 'node:stream';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pinoHttp, { type Options } from 'pino-http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildLoggerOptions } from '../src/common/logging/logger.config';
import { ConfigModule } from '../src/config';
import { DatabaseModule, PrismaService } from '../src/shared/database';

import { proveRuntimeRole, withRuntimeRole } from './support/runtime-role';

/**
 * Real Prisma errors that quote a value, through the production logger
 * (#55, ADR-061 §3 item 11; engineering review 2026-12-11).
 *
 * `error-log-phi-masking.e2e-spec.ts` proves a real P2002 through the
 * exception filter. This covers the other error shapes the driver adapter
 * produces, observed against Postgres while preparing the review:
 *
 * - **P2010** (raw query): the message *and* `meta.driverAdapterError.cause`
 *   quote the refused value — `invalid input syntax for type uuid: "PT-…"`.
 * - **PrismaClientValidationError**: the message renders the call's
 *   arguments, values included, and has no `meta` at all.
 * - **P2025**: no value, but the message renders the call site.
 *
 * Each is logged in the three shapes a call site can use: `{ err }` with a
 * message, a bare error with none (pino copies `err.message` into `msg`),
 * and under another key (`{ error }`, which has no serialiser). None may
 * write the value; each must still write the class and the driver code.
 *
 * No row is written: every query fails before it changes anything. The
 * values are synthetic.
 */
const HANDLE = 'PT-7K2M9Q45';
const EMAIL = 'synthetic.probe@example.test';
const NAME = 'Synthetic Probe Name';

let app: INestApplication;
let prisma: PrismaService;

beforeAll(async () => {
  // #136: under `test:e2e:runtime-role` this connects as the restricted role.
  const moduleRef = await withRuntimeRole(
    Test.createTestingModule({ imports: [ConfigModule, DatabaseModule] }),
    'phi-log prisma errors',
  ).compile();
  app = moduleRef.createNestApplication();
  await app.init();
  await proveRuntimeRole(app, 'phi-log prisma errors');
  prisma = app.get(PrismaService);
});

afterAll(async () => {
  await app.close();
});

async function thrownBy(operation: () => Promise<unknown>): Promise<Error> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error('the operation threw a non-Error', { cause: error });
  }
  throw new Error('the operation did not fail');
}

function writtenFor(error: Error): string {
  const lines: string[] = [];
  const sink = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(chunk.toString('utf8'));
      done();
    },
  });
  const { logger } = pinoHttp(
    buildLoggerOptions({ appEnv: 'production' }).pinoHttp as Options,
    sink,
  );

  logger.error({ err: error, job: 'probe' }, 'Job attempt failed');
  logger.error(error);
  logger.error({ error }, 'Logged under another key');
  return lines.join('\n');
}

describe('real Prisma errors through the production logger (#55)', () => {
  it('P2010: a raw query quoting the refused handle', async () => {
    const value = HANDLE;
    const error = await thrownBy(() => prisma.$queryRawUnsafe('SELECT $1::uuid', value));

    // The precondition: the driver really does quote the value.
    expect(error.message).toContain(HANDLE);
    expect(JSON.stringify((error as { meta?: unknown }).meta)).toContain(HANDLE);

    const text = writtenFor(error);
    expect(text).not.toContain('7K2M9Q45');
    expect(text).not.toContain('invalid input syntax');
    expect(text.match(/"type":"PrismaClientKnownRequestError"/g)).toHaveLength(3);
    expect(text.match(/"errorCode":"P2010"/g)).toHaveLength(3);
    expect(text).toContain('phi-log-prisma-errors.e2e-spec.ts');
  });

  it('PrismaClientValidationError: a message that renders the arguments, values included', async () => {
    const where = { publicId: HANDLE, fullName: NAME, unknownField: EMAIL } as never;
    const error = await thrownBy(() => prisma.patient.findFirst({ where }));

    expect(error.name).toBe('PrismaClientValidationError');
    expect(error.message).toContain(HANDLE);
    expect(error.message).toContain(EMAIL);

    const text = writtenFor(error);
    for (const value of ['7K2M9Q45', EMAIL, NAME, 'unknownField']) {
      expect(text).not.toContain(value);
    }
    expect(text.match(/"type":"PrismaClientValidationError"/g)).toHaveLength(3);
  });

  it('P2025: the class and code survive, the rendered call site does not', async () => {
    const where = { publicId: HANDLE };
    const error = await thrownBy(() => prisma.patient.update({ where, data: { fullName: NAME } }));

    expect((error as { code?: unknown }).code).toBe('P2025');

    const text = writtenFor(error);
    expect(text).not.toContain('7K2M9Q45');
    expect(text).not.toContain('No record was found');
    expect(text.match(/"errorCode":"P2025"/g)).toHaveLength(3);
  });
});
