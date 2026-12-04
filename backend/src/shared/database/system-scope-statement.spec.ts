import { describe, expect, it } from 'vitest';

import {
  CHECK_SCOPE_SQL,
  READ_SCOPE_SQL,
  RESTORE_SCOPE_SQL,
  SET_SYSTEM_SCOPE_SQL,
  type ScopeSwapClient,
  withSystemScopeStatement,
} from './system-scope-statement';

interface Call {
  readonly sql: string;
  readonly values: unknown[];
}

function fakeTx(
  previous: Record<string, string | null>,
  failOn?: string,
  effectiveScope: string | null = 'system',
): { tx: ScopeSwapClient; calls: Call[] } {
  const calls: Call[] = [];
  const tx: ScopeSwapClient = {
    $queryRawUnsafe<T>(sql: string, ...values: unknown[]): Promise<T> {
      calls.push({ sql, values });
      if (sql === failOn) return Promise.reject(new Error('restore failed'));
      if (sql === CHECK_SCOPE_SQL) return Promise.resolve([{ scope: effectiveScope }] as T);
      return Promise.resolve((sql === READ_SCOPE_SQL ? [previous] : [{}]) as T);
    },
  };
  return { tx, calls };
}

const HOSPITAL = { scope: 'hospital', hospital_id: 'h-1', user_id: 'u-1', patient_id: 'p-1' };

describe('withSystemScopeStatement', () => {
  it('reads, widens to the literal system scope, runs the work, then restores the previous values', async () => {
    const { tx, calls } = fakeTx(HOSPITAL);
    const order: string[] = [];

    const result = await withSystemScopeStatement(tx, () => {
      order.push(`work after ${String(calls.length)} statements`);
      return Promise.resolve(7);
    });

    expect(result).toBe(7);
    expect(order).toEqual(['work after 3 statements']);
    expect(calls.map((c) => c.sql)).toEqual([READ_SCOPE_SQL, SET_SYSTEM_SCOPE_SQL, CHECK_SCOPE_SQL, RESTORE_SCOPE_SQL]);
    expect(calls[1]!.values).toEqual([]); // nothing is parameterised: no caller value reaches the scope
    expect(calls[3]!.values).toEqual(['hospital', 'h-1', 'u-1', 'p-1']);
    expect(SET_SYSTEM_SCOPE_SQL).toContain("set_config('app.scope', 'system', true)");
  });

  it('restores unset settings as empty strings', async () => {
    const { tx, calls } = fakeTx({ scope: null, hospital_id: null, user_id: null, patient_id: null });
    await withSystemScopeStatement(tx, () => Promise.resolve(undefined));
    expect(calls[3]!.values).toEqual(['', '', '', '']);
  });

  it('restores the previous scope when the work throws, and rethrows the work error', async () => {
    const { tx, calls } = fakeTx(HOSPITAL);
    await expect(withSystemScopeStatement(tx, () => Promise.reject(new Error('count failed')))).rejects.toThrow(
      'count failed',
    );
    expect(calls.at(-1)).toEqual({ sql: RESTORE_SCOPE_SQL, values: ['hospital', 'h-1', 'u-1', 'p-1'] });
  });

  it('surfaces the work error, not the restore error, when both fail', async () => {
    const { tx } = fakeTx(HOSPITAL, RESTORE_SCOPE_SQL);
    await expect(withSystemScopeStatement(tx, () => Promise.reject(new Error('count failed')))).rejects.toThrow(
      'count failed',
    );
  });

  it('fails when the work succeeded but the scope could not be restored', async () => {
    const { tx } = fakeTx(HOSPITAL, RESTORE_SCOPE_SQL);
    await expect(withSystemScopeStatement(tx, () => Promise.resolve(1))).rejects.toThrow('restore failed');
  });

  it('never runs the work when the widening itself fails', async () => {
    const { tx } = fakeTx(HOSPITAL, SET_SYSTEM_SCOPE_SQL);
    let ran = false;
    await expect(
      withSystemScopeStatement(tx, () => {
        ran = true;
        return Promise.resolve(1);
      }),
    ).rejects.toThrow();
    expect(ran).toBe(false);
  });

  it('refuses to run the work when the system scope did not hold (a non-transactional client)', async () => {
    for (const effective of [null, '', 'hospital']) {
      const { tx } = fakeTx(HOSPITAL, undefined, effective);
      let ran = false;
      await expect(
        withSystemScopeStatement(tx, () => {
          ran = true;
          return Promise.resolve(1);
        }),
      ).rejects.toThrow('needs an open transaction');
      expect(ran).toBe(false);
    }
  });
});
