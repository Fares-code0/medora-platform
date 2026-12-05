import { HttpException, HttpStatus } from '@nestjs/common';
import { lastValueFrom, throwError } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { Prisma } from '../../generated/prisma/client';

import { DatabaseBusyInterceptor } from './database-busy.interceptor';

async function run(error: unknown): Promise<unknown> {
  const interceptor = new DatabaseBusyInterceptor();
  try {
    await lastValueFrom(interceptor.intercept({} as never, { handle: () => throwError(() => error) }));
  } catch (e) {
    return e;
  }
  return undefined;
}

const known = (code: string): Error => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });

describe('DatabaseBusyInterceptor (ADR-057)', () => {
  it.each([
    ['pool exhaustion', new Error('timeout exceeded when trying to connect')],
    ['P2028 transaction timeout', known('P2028')],
    ['P2034 write conflict / deadlock', known('P2034')],
  ])('maps %s to a retryable 503', async (_name, error) => {
    const out = (await run(error)) as HttpException & { code: string; retryAfterSeconds: number };
    expect(out).toBeInstanceOf(HttpException);
    expect(out.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(out.code).toBe('service_unavailable');
    expect(out.retryAfterSeconds).toBe(2);
  });

  it('leaves an unrelated database error alone (stays a 500 in the filter)', async () => {
    const e = known('P2002');
    expect(await run(e)).toBe(e);
    const d = new Error('Connection terminated unexpectedly');
    expect(await run(d)).toBe(d);
  });

  it('leaves an HttpException a handler already chose alone', async () => {
    const e = new HttpException('x', 409);
    expect(await run(e)).toBe(e);
  });
});
