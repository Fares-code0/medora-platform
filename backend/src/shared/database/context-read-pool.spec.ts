import { EventEmitter } from 'node:events';

import { PrismaPg } from '@prisma/adapter-pg';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';

import { ContextReadNotSentError, ContextReadPool, readWithContext } from './context-read-pool';
import { createContextSigner, runWithTenantContext, TENANT_SETTINGS_SQL } from './tenant-context';
import { withTenantContext } from './tenant-context.adapter';

type Step = 'begin' | 'context' | 'read' | 'commit';

const ROWS = { fields: [{ name: 'n', dataTypeID: 23 }], rows: [[7]], rowCount: 1 };
const query = (sql: string) => ({ sql, args: [], argTypes: [] }) as never;

/** A connection that records what is sent and when, and answers on demand. */
class FakeClient extends EventEmitter {
  readonly sent: { step: Step; text: string; values: unknown }[] = [];
  readonly wire: string[] = [];
  readonly released: unknown[] = [];
  readonly connection = {
    stream: { cork: () => this.wire.push('cork'), uncork: () => this.wire.push('uncork') },
  };
  answered = 0;

  constructor(
    private readonly failing?: Step,
    private readonly lost?: Error,
    private readonly thrown?: Error,
  ) {
    super();
  }

  query(config: string | { text: string; values: unknown }, values?: unknown): Promise<unknown> {
    const text = typeof config === 'string' ? config : config.text;
    const step: Step =
      text === 'BEGIN' ? 'begin' : text === 'COMMIT' ? 'commit' : text === TENANT_SETTINGS_SQL ? 'context' : 'read';
    if (step === 'read' && this.thrown !== undefined) throw this.thrown;
    this.sent.push({ step, text, values: typeof config === 'string' ? values : config.values });
    this.wire.push(step);
    return new Promise((resolve, reject) => {
      setImmediate(() => {
        this.answered += 1;
        if (step === 'read' && this.lost !== undefined) this.emit('error', this.lost);
        if (step === this.failing) reject(Object.assign(new Error(`${step} failed`), { code: 'XX000', severity: 'ERROR' }));
        else resolve(ROWS);
      });
    });
  }

  release(reason?: unknown): void {
    if (this.thrown === undefined) expect(this.answered).toBe(4);
    this.released.push(reason);
  }
}

class FakePool extends ContextReadPool {
  constructor(private readonly fake: FakeClient) {
    super();
  }

  override connect = (() => Promise.resolve(this.fake as unknown as PoolClient)) as ContextReadPool['connect'];
}

const adapterFor = async (client: FakeClient) =>
  withTenantContext(
    await new PrismaPg(new FakePool(client)).connect(),
    createContextSigner(Buffer.from('unit-test-context-signing-key-32-bytes!!')),
  );

describe('a tenant-context read (#175)', () => {
  it('goes out in one write: BEGIN, its signed context, itself, COMMIT', async () => {
    const client = new FakeClient();
    const adapter = await adapterFor(client);
    const answer = await runWithTenantContext({ scope: 'hospital', hospitalId: 'h', userId: 'u' }, () =>
      adapter.queryRaw(query('SELECT 7 AS n')),
    );

    expect(answer.rows).toEqual([[7]]);
    expect(client.wire).toEqual(['cork', 'begin', 'context', 'read', 'commit', 'uncork']);
    expect(client.sent[1]?.values).toEqual(['hospital', 'h', 'u', '', '', expect.stringMatching(/^v1\.[0-9a-f]{16}\.\d+\.[0-9a-f]{64}$/)]);
    expect(client.sent[2]?.text).toBe('SELECT 7 AS n');
    expect(client.released).toEqual([false]);
    expect(client.listenerCount('error')).toBe(0);
  });

  it.each<Step>(['begin', 'context', 'read', 'commit'])(
    'gives no answer when %s fails, and never reuses a connection that may still be in a transaction',
    async (failing) => {
      const client = new FakeClient(failing);
      const adapter = await adapterFor(client);
      await expect(
        runWithTenantContext({ scope: 'system' }, () => adapter.queryRaw(query('SELECT 7 AS n'))),
      ).rejects.toMatchObject({ cause: { message: `${failing} failed` } });
      expect(client.released).toEqual([failing === 'begin' || failing === 'commit']);
    },
  );

  it('closes a connection that was lost meanwhile', async () => {
    const lost = new Error('terminated');
    const client = new FakeClient('read', lost);
    const adapter = await adapterFor(client);
    await expect(
      runWithTenantContext({ scope: 'system' }, () => adapter.queryRaw(query('SELECT 7 AS n'))),
    ).rejects.toMatchObject({ cause: { message: 'read failed' } });
    expect(client.released).toEqual([lost]);
  });

  it('closes the connection when sending itself throws, so its place in the pool is free again', async () => {
    const thrown = new Error('cannot send');
    const client = new FakeClient('context', undefined, thrown);
    const adapter = await adapterFor(client);
    await expect(
      runWithTenantContext({ scope: 'system' }, () => adapter.queryRaw(query('SELECT 7 AS n'))),
    ).rejects.toBeDefined();
    expect(client.released).toEqual([thrown]);
    expect(client.wire.at(-1)).toBe('uncork');
    expect(client.listenerCount('error')).toBe(0);
    // The context's own late failure is observed, not an unhandled rejection.
    await new Promise((resolve) => setTimeout(resolve, 5));
  });

  it('refuses an answer that did not come through the pool: it had no context', async () => {
    await expect(readWithContext([], () => Promise.resolve('rows'))).rejects.toBeInstanceOf(ContextReadNotSentError);
  });

  it('refuses a second statement under one context', async () => {
    const pool = new FakePool(new FakeClient());
    await expect(
      readWithContext(['system', '', '', '', '', ''], async () => {
        await pool.query('SELECT 1');
        return pool.query('SELECT 2');
      }),
    ).rejects.toThrow('one statement');
  });
});
