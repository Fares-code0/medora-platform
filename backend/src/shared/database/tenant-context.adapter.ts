/**
 * Wraps the PostgreSQL driver adapter so that every transaction carries the
 * current tenant context (see `tenant-context.ts`).
 *
 * - `startTransaction` (interactive and batch transactions): the context is
 *   applied as the transaction's first statement.
 * - `queryRaw` / `executeRaw` outside a transaction: with a context, the
 *   statement runs inside its own short transaction, opened with the
 *   context, so `SET LOCAL` semantics hold and nothing outlives it. A read
 *   is sent in one go with its context (`context-read-pool.ts`, #175); a
 *   write, or a read on any other pool, goes step by step.
 *
 * Without a context the adapter is a pass-through.
 *
 * With a `ContextSigner` (D-01) the context is signed (`app.ctx_sig`). The
 * registration marker statement of the patient repository is re-signed with
 * the marker included; any other statement that writes a context setting is
 * refused before it reaches the database — application code never chooses
 * its own scope in SQL. A statement of abandoned work (a timed-out job,
 * F-14) is refused as well.
 */

import type { PrismaPg } from '@prisma/adapter-pg';

import { isWriteSql } from './commit-tracking';
import { ContextReadPool, readWithContext } from './context-read-pool';
import {
  type ContextSigner,
  contextForStatement,
  contextSettingsOf,
  contextSignature,
  REGISTERING_PATIENT_SIGNED_SQL,
  REGISTERING_PATIENT_SQL,
  RESTORE_WITHIN_SQL,
  SYSTEM_WITHIN_SQL,
  TENANT_SETTINGS_SQL,
  tenantSettings,
  type TenantContext,
  WRITES_CONTEXT_SETTING,
} from './tenant-context';
import { RESTORE_SCOPE_SQL, SET_SYSTEM_SCOPE_SQL } from './system-scope-statement';

type Adapter = Awaited<ReturnType<PrismaPg['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;
type Query = Parameters<Adapter['queryRaw']>[0];

const STRING = { scalarType: 'string', arity: 'scalar' } as const;
const SET_CONTEXT_SETTING = /\bSET\s+(LOCAL\s+|SESSION\s+)?"?app\./i;

const statement = (sql: 'COMMIT' | 'ROLLBACK'): Query => ({ sql, args: [], argTypes: [] });

/** Thrown for application SQL that tries to set a tenant context setting itself. */
export class ContextSettingWriteError extends Error {
  constructor() {
    super('Application SQL may not set a tenant context setting (app.*); use runWithTenantContext.');
    this.name = 'ContextSettingWriteError';
  }
}

function contextStatement(context: TenantContext, signer: ContextSigner | undefined): Query {
  return {
    sql: TENANT_SETTINGS_SQL,
    args: tenantSettings(context, signer),
    argTypes: [STRING, STRING, STRING, STRING, STRING, STRING],
  };
}

async function applyContext(tx: Transaction, context: TenantContext, signer: ContextSigner | undefined): Promise<void> {
  await tx.queryRaw(contextStatement(context, signer));
}

/**
 * The statement to send for `query`: unchanged, the re-signed registration
 * marker, or a refusal.
 */
function vetted(query: Query, signer: ContextSigner | undefined): Query {
  if (REGISTERING_PATIENT_SQL.test(query.sql)) {
    const context = contextForStatement();
    const marker = query.args[0];
    if (context === undefined) return query;
    if (typeof marker !== 'string') throw new ContextSettingWriteError();
    return {
      sql: REGISTERING_PATIENT_SIGNED_SQL,
      args: [marker, contextSignature(contextSettingsOf(context, marker), signer)],
      argTypes: [STRING, STRING],
    };
  }
  if (WRITES_CONTEXT_SETTING.test(query.sql) || SET_CONTEXT_SETTING.test(query.sql)) {
    throw new ContextSettingWriteError();
  }
  return query;
}

/** The literal `system` switches the adapter re-signs: `runAsSystemWithin`'s and `withSystemScopeStatement`'s. */
const SWITCH_TO_SYSTEM: ReadonlySet<string> = new Set([SYSTEM_WITHIN_SQL, SET_SYSTEM_SCOPE_SQL]);
/**
 * Their restores. `withSystemScopeStatement` passes the values it read before
 * the switch; they are ignored, and the context the transaction opened with
 * is re-signed instead, so no statement argument ever chooses a context.
 */
const SWITCH_BACK: ReadonlySet<string> = new Set([RESTORE_WITHIN_SQL, RESTORE_SCOPE_SQL]);

/**
 * `runAsSystemWithin`'s (and `withSystemScopeStatement`'s) two statements,
 * re-signed: a signed `system` context, or the context the transaction opened
 * with (all settings cleared when it opened with none). `undefined` for any
 * other statement.
 */
function switchedContext(query: Query, initial: TenantContext | undefined, signer: ContextSigner | undefined): Query | undefined {
  if (!SWITCH_TO_SYSTEM.has(query.sql) && !SWITCH_BACK.has(query.sql)) return undefined;
  const target = SWITCH_TO_SYSTEM.has(query.sql) ? ({ scope: 'system' } as const) : initial;
  return {
    sql: TENANT_SETTINGS_SQL,
    args: target === undefined ? ['', '', '', '', '', ''] : tenantSettings(target, signer),
    argTypes: [STRING, STRING, STRING, STRING, STRING, STRING],
  };
}

/** A transaction whose statements are vetted (and refused once its work is abandoned). */
function guardedTransaction(
  tx: Transaction,
  signer: ContextSigner | undefined,
  initial: TenantContext | undefined,
): Transaction {
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property === 'queryRaw' || property === 'executeRaw') {
        return async (query: Query): Promise<unknown> => {
          // Ending the transaction is always allowed to roll back; anything
          // else (COMMIT included) is refused once the work was abandoned.
          if (/^\s*ROLLBACK\b/i.test(query.sql)) {
            return property === 'queryRaw' ? target.queryRaw(query) : target.executeRaw(query);
          }
          contextForStatement();
          const next = switchedContext(query, initial, signer) ?? vetted(query, signer);
          return property === 'queryRaw' ? target.queryRaw(next) : target.executeRaw(next);
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function inContextTransaction<T>(
  adapter: Adapter,
  context: TenantContext,
  signer: ContextSigner | undefined,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const tx = await adapter.startTransaction();
  // `adapter-pg` sends BEGIN itself, but its `commit()` / `rollback()` only
  // release the connection: ending the transaction is the query engine's
  // job, done with a statement. This wrapper owns these short transactions,
  // so it sends COMMIT / ROLLBACK itself — otherwise the connection would
  // return to the pool mid-transaction, still carrying the context.
  try {
    await applyContext(tx, context, signer);
    const result = await work(tx);
    await tx.executeRaw(statement('COMMIT'));
    await tx.commit();
    return result;
  } catch (error) {
    await tx.executeRaw(statement('ROLLBACK')).catch(() => undefined);
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}

/**
 * Whether `adapter` sends through a `ContextReadPool`. It does not once the
 * client was disconnected: `adapter-pg` then opens a plain pool of its own.
 */
function sendsContextReads(adapter: Adapter): boolean {
  const driver = (adapter as Adapter & { underlyingDriver?(): unknown }).underlyingDriver?.();
  return driver instanceof ContextReadPool;
}

export function withTenantContext(adapter: Adapter, signer?: ContextSigner): Adapter {
  return new Proxy(adapter, {
    get(target, property, receiver) {
      if (property === 'queryRaw' || property === 'executeRaw') {
        return async (query: Query): Promise<unknown> => {
          const context = contextForStatement();
          // A switch sent outside a transaction is re-signed too: it lasts
          // only for its own short statement, so `withSystemScopeStatement`'s
          // read-back sees the caller's context and refuses (fails closed).
          const next = switchedContext(query, context, signer) ?? vetted(query, signer);
          const run = (runner: Adapter | Transaction): Promise<unknown> =>
            property === 'queryRaw' ? runner.queryRaw(next) : runner.executeRaw(next);
          if (context === undefined) return run(target);
          return isWriteSql(next.sql) || !sendsContextReads(target)
            ? inContextTransaction(target, context, signer, run)
            : readWithContext(tenantSettings(context, signer), () => run(target));
        };
      }
      if (property === 'startTransaction') {
        return async (...args: Parameters<Adapter['startTransaction']>) => {
          const context = contextForStatement();
          const tx = await target.startTransaction(...args);
          if (context !== undefined) {
            try {
              await applyContext(tx, context, signer);
            } catch (error) {
              await tx.executeRaw(statement('ROLLBACK')).catch(() => undefined);
              await tx.rollback().catch(() => undefined);
              throw error;
            }
          }
          return guardedTransaction(tx, signer, context);
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** A `PrismaPg` factory whose adapters carry the (signed) tenant context. */
export function tenantAwareFactory(factory: PrismaPg, signer?: ContextSigner): PrismaPg {
  return new Proxy(factory, {
    get(target, property, receiver) {
      if (property === 'connect') {
        return async () => withTenantContext(await target.connect(), signer);
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
