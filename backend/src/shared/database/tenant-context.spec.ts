import { createHmac } from 'node:crypto';

import type { PrismaPg } from '@prisma/adapter-pg';
import { describe, expect, it } from 'vitest';

import { ContextSettingWriteError, withTenantContext } from './tenant-context.adapter';
import {
  CONTEXT_SIGNATURE_TTL_SECONDS,
  contextKeyId,
  createContextSigner,
  runAsSystemUntil,
  runWithTenantContext,
  TenantContextRevokedError,
  tenantSettings,
} from './tenant-context';

type Adapter = Awaited<ReturnType<PrismaPg['connect']>>;
interface Sent {
  readonly sql: string;
  readonly args: unknown[];
}

const KEY = Buffer.from('unit-test-context-signing-key-32-bytes!!');

/** A driver adapter that records every statement and answers nothing. */
function fakeAdapter(): { adapter: Adapter; sent: Sent[] } {
  const sent: Sent[] = [];
  const record = (query: { sql: string; args: unknown[] }) => {
    sent.push({ sql: query.sql, args: query.args });
    return Promise.resolve({ columnNames: [], columnTypes: [], rows: [] });
  };
  const tx = {
    queryRaw: record,
    executeRaw: (query: { sql: string; args: unknown[] }) => record(query).then(() => 0),
    commit: () => Promise.resolve(),
    rollback: () => Promise.resolve(),
  };
  const adapter = {
    queryRaw: record,
    executeRaw: (query: { sql: string; args: unknown[] }) => record(query).then(() => 0),
    startTransaction: () => Promise.resolve(tx),
  } as unknown as Adapter;
  return { adapter, sent };
}

const q = (sql: string, args: unknown[] = []) => ({ sql, args, argTypes: [] }) as never;

describe('signed tenant context (D-01)', () => {
  const signer = createContextSigner(KEY);

  it('derives the key id the database derives (first 8 bytes of SHA-256)', () => {
    expect(contextKeyId(KEY)).toMatch(/^[0-9a-f]{16}$/);
    expect(signer.keyId).toBe(contextKeyId(KEY));
  });

  it('signs every context setting, with an expiry', () => {
    const [scope, hospital, user, patient, registering, sig] = tenantSettings(
      { scope: 'hospital', hospitalId: 'h', userId: 'u' },
      signer,
    );
    expect([scope, hospital, user, patient, registering]).toEqual(['hospital', 'h', 'u', '', '']);
    const [version, keyId, exp, mac] = (sig ?? '').split('.');
    expect(version).toBe('v1');
    expect(keyId).toBe(signer.keyId);
    const now = Math.floor(Date.now() / 1000);
    expect(Number(exp)).toBeGreaterThanOrEqual(now + CONTEXT_SIGNATURE_TTL_SECONDS - 2);
    expect(Number(exp)).toBeLessThanOrEqual(now + CONTEXT_SIGNATURE_TTL_SECONDS + 2);
    const payload = ['v1', keyId, exp, 'hospital', 'h', 'u', '', ''].join('\x1f');
    expect(mac).toBe(createHmac('sha256', KEY).update(payload).digest('hex'));
  });

  it('changes the signature when any field changes', () => {
    const base = { scope: 'hospital', hospitalId: 'h', userId: 'u', patientId: '', registeringPatient: '' };
    const sig = signer.sign(base, 100);
    for (const altered of [
      { ...base, scope: 'system' },
      { ...base, hospitalId: 'h2' },
      { ...base, userId: 'u2' },
      { ...base, patientId: 'p' },
      { ...base, registeringPatient: 'PT-1' },
    ]) {
      expect(signer.sign(altered, 100)).not.toBe(sig);
    }
    expect(signer.sign(base, 101)).not.toBe(sig);
  });

  it('sends an empty signature when the application holds no key', () => {
    expect(tenantSettings({ scope: 'system' })[5]).toBe('');
  });

  it('refuses keys shorter than 32 bytes', () => {
    expect(() => createContextSigner(Buffer.alloc(31))).toThrow();
  });
});

describe('the tenant-context adapter (D-01, F-08, F-12, F-14)', () => {
  const signer = createContextSigner(KEY);

  it('opens a context transaction with the signed settings', async () => {
    const { adapter, sent } = fakeAdapter();
    const wrapped = withTenantContext(adapter, signer);
    await runWithTenantContext({ scope: 'patient', userId: 'u', patientId: 'p' }, () => wrapped.queryRaw(q('SELECT 1')));
    expect(sent[0]?.sql).toContain("set_config('app.ctx_sig', $6, true)");
    expect(sent[0]?.args[5]).toMatch(/^v1\.[0-9a-f]{16}\.\d+\.[0-9a-f]{64}$/);
    expect(sent.map((s) => s.sql).slice(1)).toEqual(['SELECT 1', 'COMMIT']);
  });

  it('sends a read together with its context and COMMIT, and a write step by step (#175)', async () => {
    const sent: string[] = [];
    const release: Array<() => void> = [];
    // Answers nothing until told to, so what is on the wire first is visible.
    const answer = (query: { sql: string }) =>
      new Promise((resolve) => {
        sent.push(query.sql.slice(0, 18));
        release.push(() => resolve({ columnNames: [], columnTypes: [], rows: [] }));
      });
    const tx = { queryRaw: answer, executeRaw: answer, commit: () => Promise.resolve(), rollback: () => Promise.resolve() };
    const wrapped = withTenantContext({ startTransaction: () => Promise.resolve(tx) } as unknown as Adapter, signer);
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const answerAll = async () => {
      release.splice(0).forEach((go) => go());
      await settle();
    };

    const read = runWithTenantContext({ scope: 'system' }, () => wrapped.queryRaw(q('SELECT 1')));
    await settle();
    expect(sent).toEqual(['SELECT set_config(', 'SELECT 1', 'COMMIT']);
    await answerAll();
    await read;

    sent.length = 0;
    const write = runWithTenantContext({ scope: 'system' }, () => wrapped.executeRaw(q('UPDATE a SET b = 1')));
    await settle();
    expect(sent).toEqual(['SELECT set_config(']);
    await answerAll();
    expect(sent).toEqual(['SELECT set_config(', 'UPDATE a SET b = 1']);
    await answerAll();
    expect(sent).toEqual(['SELECT set_config(', 'UPDATE a SET b = 1', 'COMMIT']);
    await answerAll();
    await write;
  });

  it.each(['context', 'read', 'commit'])('a read whose %s fails rejects, after every answer is in', async (failing) => {
    let released = 0;
    let rolledBack = false;
    let answered = 0;
    const answer = (query: { sql: string }) => {
      if (query.sql === 'ROLLBACK') {
        rolledBack = true;
        return Promise.resolve();
      }
      const kind = query.sql.includes('set_config') ? 'context' : query.sql === 'COMMIT' ? 'commit' : 'read';
      return new Promise((resolve, reject) => {
        setImmediate(() => {
          answered += 1;
          if (kind === failing) reject(new Error(`${kind} failed`));
          else resolve({ columnNames: [], columnTypes: [], rows: [['secret']] });
        });
      });
    };
    const tx = {
      queryRaw: answer,
      executeRaw: answer,
      commit: () => {
        expect(answered).toBe(3);
        released += 1;
        return Promise.resolve();
      },
      rollback: () => Promise.resolve(),
    };
    const wrapped = withTenantContext({ startTransaction: () => Promise.resolve(tx) } as unknown as Adapter, signer);
    await expect(
      runWithTenantContext({ scope: 'system' }, () => wrapped.queryRaw(q('SELECT 1'))),
    ).rejects.toThrow(`${failing} failed`);
    expect(released).toBe(1);
    expect(rolledBack).toBe(failing === 'commit');
  });

  it('re-signs the registration marker with the marker included (F-08)', async () => {
    const { adapter, sent } = fakeAdapter();
    const wrapped = withTenantContext(adapter, signer);
    await runWithTenantContext({ scope: 'hospital', hospitalId: 'h', userId: 'u' }, async () => {
      const tx = await wrapped.startTransaction();
      await tx.executeRaw(q("SELECT set_config('app.registering_patient', $1, true)", ['PT-7']));
    });
    const marker = sent[1];
    expect(marker?.sql).toBe(
      "SELECT set_config('app.registering_patient', $1, true), set_config('app.ctx_sig', $2, true)",
    );
    const [, keyId, exp, mac] = String(marker?.args[1]).split('.');
    const payload = ['v1', keyId, exp, 'hospital', 'h', 'u', '', 'PT-7'].join('\x1f');
    expect(mac).toBe(createHmac('sha256', KEY).update(payload).digest('hex'));
  });

  it.each([
    "SELECT set_config('app.scope', 'system', true)",
    "SELECT set_config( 'app.hospital_id', $1, false)",
    'SET LOCAL app.patient_id = 1',
    "select SET_CONFIG('app.ctx_sig', 'x', true)",
  ])('refuses application SQL that sets a context setting: %s', async (sql) => {
    const { adapter, sent } = fakeAdapter();
    const wrapped = withTenantContext(adapter, signer);
    await expect(wrapped.queryRaw(q(sql))).rejects.toBeInstanceOf(ContextSettingWriteError);
    await expect(
      runWithTenantContext({ scope: 'system' }, async () => (await wrapped.startTransaction()).queryRaw(q(sql))),
    ).rejects.toBeInstanceOf(ContextSettingWriteError);
    expect(sent.map((s) => s.sql).some((s) => s === sql)).toBe(false);
  });

  it('refuses every statement of abandoned work, but lets its transaction roll back (F-14)', async () => {
    const { adapter, sent } = fakeAdapter();
    const wrapped = withTenantContext(adapter, signer);
    const abort = new AbortController();
    await runAsSystemUntil(abort.signal, async () => {
      const tx = await wrapped.startTransaction();
      await tx.queryRaw(q('UPDATE a SET b = 1'));
      abort.abort();
      await expect(tx.queryRaw(q('UPDATE a SET b = 2'))).rejects.toBeInstanceOf(TenantContextRevokedError);
      await expect(tx.executeRaw(q('COMMIT'))).rejects.toBeInstanceOf(TenantContextRevokedError);
      await tx.executeRaw(q('ROLLBACK'));
      await expect(wrapped.queryRaw(q('SELECT 1'))).rejects.toBeInstanceOf(TenantContextRevokedError);
      await expect(wrapped.startTransaction()).rejects.toBeInstanceOf(TenantContextRevokedError);
    });
    expect(sent.map((s) => s.sql).slice(1)).toEqual(['UPDATE a SET b = 1', 'ROLLBACK']);
  });
});
