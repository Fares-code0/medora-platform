/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return */
import { HttpException, HttpStatus } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { defer, lastValueFrom } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { AUTHENTICATED_USER } from '../../common/auth/authenticated-user';
import { Prisma } from '../../generated/prisma/client';
import { Idempotent, IdempotencyStore } from '../idempotency';
import { IdempotencyInterceptor } from '../idempotency/idempotency.interceptor';

import { commitTrackingFactory, hasCommittedWrite, isWriteSql, trackCommittedWrites } from './commit-tracking';
import { DatabaseBusyInterceptor } from './database-busy.interceptor';

async function run(error: unknown, before?: () => Promise<void> | void): Promise<unknown> {
  const interceptor = new DatabaseBusyInterceptor();
  try {
    await lastValueFrom(interceptor.intercept({} as never, { handle: () => defer(async () => { await before?.(); throw error; }) }));
  } catch (e) {
    return e;
  }
  return undefined;
}

const known = (code: string): Error => new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });

/** A raw query's failure, shaped as Prisma 7 with adapter-pg reports it (database-connection-limit.e2e-spec.ts). */
const rawFailure = (originalCode: string): Error =>
  new Prisma.PrismaClientKnownRequestError('x', {
    code: 'P2010',
    clientVersion: 'test',
    meta: { driverAdapterError: { name: 'DriverAdapterError', cause: { originalCode } } },
  });

describe('DatabaseBusyInterceptor (ADR-057)', () => {
  it.each([
    ['pool exhaustion', new Error('timeout exceeded when trying to connect')],
    ['P2028 transaction timeout', known('P2028')],
    ['P2037 the server refused a connection (53300)', known('P2037')],
    ['53300 from a raw query', rawFailure('53300')],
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
    const raw = rawFailure('42501');
    expect(await run(raw)).toBe(raw);
    const d = new Error('Connection terminated unexpectedly');
    expect(await run(d)).toBe(d);
  });

  it('leaves an HttpException a handler already chose alone', async () => {
    const e = new HttpException('x', 409);
    expect(await run(e)).toBe(e);
  });

  it('busy AFTER a committed write is NOT turned into a retryable 503', async () => {
    const e = new Error('timeout exceeded when trying to connect');
    // The request commits a write through the (tracked) adapter, then the next statement is starved.
    const out = await run(e, async () => {
      const tracked = trackedAdapter();
      await tracked.run('UPDATE users SET password_hash = $1');
    });
    expect(out).toBe(e);
  });

  it('busy after only reads (and row locks) is still a 503', async () => {
    const e = new Error('timeout exceeded when trying to connect');
    const out = (await run(e, () => trackedAdapter().run('SELECT * FROM users FOR UPDATE'))) as HttpException;
    expect(out.getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
  });
});

describe('with an Idempotency-Key (ADR-014)', () => {
  const busy = new Error('timeout exceeded when trying to connect');

  /**
   * A handler behind both interceptors, in the application's order, with the
   * real store on a tracked adapter. Like Prisma's, its queries start when
   * they are awaited. `failedReleases` is how often giving the key back fails.
   */
  async function withKey(handler: (run: (sql: string) => Promise<void>) => Promise<unknown>, failedReleases = 0) {
    const { run } = trackedAdapter();
    const statements: string[] = [];
    let toFail = failedReleases;
    const query = (sql: string, result: unknown) => ({
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
        statements.push(sql);
        if (sql.startsWith('DELETE') && toFail-- > 0) return Promise.reject(busy).then(resolve, reject);
        return run(sql).then(() => result).then(resolve, reject);
      },
    });
    const store = new IdempotencyStore({
      db: {
        idempotencyRecord: {
          create: () => query('INSERT INTO idempotency_records', { id: 'claim-1' }),
          deleteMany: () => query('DELETE FROM idempotency_records', { count: 1 }),
          updateMany: () => query('UPDATE idempotency_records', { count: 1 }),
        },
      },
    } as never);
    class Route {
      @Idempotent()
      handle(): void {}
    }
    const request = {
      method: 'POST',
      path: '/api/v1/x',
      headers: { 'idempotency-key': 'key-1' },
      body: {},
      [AUTHENTICATED_USER]: { id: 'user-1' },
    };
    const context = {
      getHandler: () => Route.prototype.handle,
      getClass: () => Route,
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader: () => undefined }) }),
    } as never;
    const idempotency = new IdempotencyInterceptor(new Reflector(), store);
    const outcome = await lastValueFrom(
      new DatabaseBusyInterceptor().intercept(context, {
        handle: () => idempotency.intercept(context, { handle: () => defer(() => handler(run)) }),
      }),
    ).catch((error: unknown) => error);
    return { outcome, statements };
  }

  it('busy before any work is a retryable 503: taking and giving back the key is not work', async () => {
    const { outcome, statements } = await withKey(() => Promise.reject(busy));
    expect(statements).toEqual(['INSERT INTO idempotency_records', 'DELETE FROM idempotency_records']);
    expect(outcome).toBeInstanceOf(HttpException);
    expect((outcome as HttpException).getStatus()).toBe(HttpStatus.SERVICE_UNAVAILABLE);
    expect(outcome).toMatchObject({ code: 'service_unavailable', retryAfterSeconds: 2 });
  });

  it('is still a retryable 503 when the key is given back at the second attempt', async () => {
    const { outcome, statements } = await withKey(() => Promise.reject(busy), 1);
    expect(statements.filter((sql) => sql.startsWith('DELETE'))).toHaveLength(2);
    expect(outcome).toMatchObject({ code: 'service_unavailable', retryAfterSeconds: 2 });
  });

  it('is NOT a retryable 503 when the key could not be given back: a retry would be refused', async () => {
    const { outcome, statements } = await withKey(() => Promise.reject(busy), 2);
    expect(statements.filter((sql) => sql.startsWith('DELETE'))).toHaveLength(2);
    expect(outcome).toBe(busy);
  });

  it('busy after the handler committed a write is NOT turned into a retryable 503', async () => {
    const { outcome } = await withKey(async (run) => {
      await run('INSERT INTO messages VALUES (1)');
      throw busy;
    });
    expect(outcome).toBe(busy);
  });
});

describe('commit tracking (ADR-057)', () => {
  it('classifies write statements, not row locks or column names', () => {
    expect(isWriteSql('INSERT INTO t VALUES (1)')).toBe(true);
    expect(isWriteSql('WITH x AS (UPDATE t SET a = 1 RETURNING *) SELECT * FROM x')).toBe(true);
    expect(isWriteSql('SELECT * FROM t WHERE id = 1 FOR NO KEY UPDATE')).toBe(false);
    expect(isWriteSql('SELECT updated_at, "deletedAt" FROM t')).toBe(false);
  });

  it('counts a transactional write only once it COMMITs', async () => {
    const t = trackedAdapter();
    await trackCommittedWrites(async () => {
      const tx = await t.adapter.startTransaction();
      await tx.executeRaw({ sql: 'INSERT INTO t VALUES (1)', args: [], argTypes: [] });
      expect(hasCommittedWrite()).toBe(false);
      await tx.executeRaw({ sql: 'COMMIT', args: [], argTypes: [] });
      expect(hasCommittedWrite()).toBe(true);
    });
  });

  it('does not count a rolled-back transaction or a read-only commit', async () => {
    const t = trackedAdapter();
    await trackCommittedWrites(async () => {
      const a = await t.adapter.startTransaction();
      await a.executeRaw({ sql: 'INSERT INTO t VALUES (1)', args: [], argTypes: [] });
      await a.executeRaw({ sql: 'ROLLBACK', args: [], argTypes: [] });
      const b = await t.adapter.startTransaction();
      await b.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
      await b.executeRaw({ sql: 'COMMIT', args: [], argTypes: [] });
      expect(hasCommittedWrite()).toBe(false);
    });
  });
});

/** A fake driver adapter wrapped by the real tracking proxy. */
function trackedAdapter(): { adapter: any; run: (sql: string) => Promise<void> } {
  const ok = () => Promise.resolve({});
  const fakeTx = { queryRaw: ok, executeRaw: ok, commit: ok, rollback: ok };
  const fake = { queryRaw: ok, executeRaw: ok, startTransaction: () => Promise.resolve(fakeTx) };
  const factory = commitTrackingFactory({ connect: () => Promise.resolve(fake) } as never);
  const adapterPromise = (factory as any).connect();
  const adapter = new Proxy({} as any, {
    get: (_t, prop) => async (...args: unknown[]) => (await adapterPromise)[prop](...args),
  });
  return { adapter, run: (sql) => adapter.executeRaw({ sql, args: [], argTypes: [] }).then(() => undefined) };
}
