import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { Prisma } from '../src/generated/prisma/client';
import type { PrismaService } from '../src/shared/database';

import { connectOwnerPrisma } from './support/runtime-role';

/**
 * #383 Part A: `hospital_staff_affiliations.permission_labels` must keep
 * SQL NULL ("not set for this hospital, fall back to
 * staff_members.permissions") distinct from `[]` ("set, no labels") through
 * Prisma Client.
 *
 * The column is jsonb because a nullable text[] cannot do this: Prisma Client
 * 7.10.1 reads a NULL text[] as [] and cannot write NULL to a list (verified
 * on 2026-12-20 before the column type was chosen). This spec pins the jsonb
 * behaviour and the CHECK that admits only NULL or a JSON array of strings.
 *
 * Every fixture is synthetic and lives inside one transaction that is always
 * rolled back.
 */
const rawDatabaseUrl = process.env['DATABASE_URL'] ?? '';
let url: URL;
try {
  url = new URL(rawDatabaseUrl);
} catch {
  throw new Error('This spec requires the disposable medora_test DATABASE_URL.');
}
const inCi = process.env['CI'] === 'true';
if (!inCi && process.env['MEDORA_PHASE21_DISPOSABLE_DB'] !== '1') {
  throw new Error('Refusing outside CI without explicit disposable-database opt-in.');
}
if (
  url.pathname !== '/medora_test' ||
  !['localhost', '127.0.0.1', '::1'].includes(url.hostname) ||
  (url.port || '5432') !== (inCi ? '5432' : '5433') ||
  process.env['APP_ENV'] !== 'test'
) {
  throw new Error('Refusing: expected the disposable loopback medora_test database.');
}

// The owner fixture client (connectOwnerPrisma): this spec pins a column's
// type, Prisma Client's mapping of it and a CHECK constraint. It asserts no
// RLS behaviour, and its synthetic fixtures are always rolled back.
let prisma: PrismaService;
beforeAll(async () => {
  prisma = await connectOwnerPrisma();
});
afterAll(async () => prisma.$disconnect());

type Tx = Prisma.TransactionClient;

class Rollback extends Error {}

/** Runs `work` in a transaction that is always rolled back, and returns its result. */
async function rolledBack<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
  let result: { value: T } | undefined;
  await prisma
    .$transaction(async (tx) => {
      result = { value: await work(tx) };
      throw new Rollback();
    })
    .catch((error: unknown) => {
      if (!(error instanceof Rollback)) throw error;
    });
  if (result === undefined) throw new Error('the transaction body did not finish');
  return result.value;
}

/** A synthetic hospital and catalogue department, plus a factory for affiliations. */
async function fixture(tx: Tx): Promise<(labelsSql: string | null) => Promise<string>> {
  const department = randomUUID();
  const hospital = randomUUID();
  await tx.$executeRaw`INSERT INTO departments (id, name, updated_at) VALUES (${department}::uuid, ${'labels-spec-' + department}, now())`;
  await tx.$executeRaw`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES (${hospital}::uuid, ${'LS-' + department.slice(0, 8)}, ${'Labels spec hospital'}, now())`;
  return async (labelsSql) => {
    const staff = randomUUID();
    const affiliation = randomUUID();
    await tx.$executeRaw`INSERT INTO staff_members (id, name, role, title, department_id, phone, email, working_hours, updated_at) VALUES (${staff}::uuid, ${'Synthetic'}, 'nurse', ${'Nurse'}, ${department}::uuid, ${'000'}, ${staff + '@example.test'}, ${'09:00 - 17:00'}, now())`;
    await tx.$executeRaw`INSERT INTO hospital_staff_affiliations (id, staff_id, hospital_id, permission_labels, updated_at) VALUES (${affiliation}::uuid, ${staff}::uuid, ${hospital}::uuid, ${labelsSql}::jsonb, now())`;
    return affiliation;
  };
}

async function storedIsNull(tx: Tx, id: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<
    { is_null: boolean }[]
  >`SELECT permission_labels IS NULL AS is_null FROM hospital_staff_affiliations WHERE id = ${id}::uuid`;
  return row!.is_null;
}

async function clientRead(tx: Tx, id: string): Promise<Prisma.JsonValue> {
  const row = await tx.hospitalStaffAffiliation.findUniqueOrThrow({ where: { id }, select: { permissionLabels: true } });
  return row.permissionLabels;
}

/** The SQLSTATE of a statement run under a savepoint, or 'ok'. */
async function sqlState(tx: Tx, affiliation: string, labelsSql: string): Promise<string> {
  await tx.$executeRawUnsafe('SAVEPOINT labels_check');
  try {
    await tx.$executeRaw`UPDATE hospital_staff_affiliations SET permission_labels = ${labelsSql}::jsonb WHERE id = ${affiliation}::uuid`;
    await tx.$executeRawUnsafe('RELEASE SAVEPOINT labels_check');
    return 'ok';
  } catch (error) {
    await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT labels_check');
    const text = String((error as { message?: unknown }).message ?? error);
    return /permission_labels_check|23514/.test(text) ? '23514' : text;
  }
}

describe('hospital_staff_affiliations.permission_labels: NULL vs empty array (#383 Part A)', () => {
  it('Prisma Client reads SQL NULL as null and [] as [], so the two stay distinct', async () => {
    const observed = await rolledBack(async (tx) => {
      const make = await fixture(tx);
      const ids = { null: await make(null), empty: await make('[]'), one: await make('["Triage"]') };
      return {
        stored: {
          null: await storedIsNull(tx, ids.null),
          empty: await storedIsNull(tx, ids.empty),
          one: await storedIsNull(tx, ids.one),
        },
        read: {
          null: await clientRead(tx, ids.null),
          empty: await clientRead(tx, ids.empty),
          one: await clientRead(tx, ids.one),
        },
      };
    });

    expect(observed.stored).toEqual({ null: true, empty: false, one: false });
    expect(observed.read).toEqual({ null: null, empty: [], one: ['Triage'] });
  });

  it('Prisma Client writes [] as an empty array and Prisma.DbNull as SQL NULL', async () => {
    const observed = await rolledBack(async (tx) => {
      const make = await fixture(tx);
      const id = await make('["Triage"]');
      await tx.hospitalStaffAffiliation.update({ where: { id }, data: { permissionLabels: [] } });
      const afterEmpty = { read: await clientRead(tx, id), isNull: await storedIsNull(tx, id) };
      await tx.hospitalStaffAffiliation.update({ where: { id }, data: { permissionLabels: Prisma.DbNull } });
      const afterDbNull = { read: await clientRead(tx, id), isNull: await storedIsNull(tx, id) };
      return { afterEmpty, afterDbNull };
    });

    expect(observed.afterEmpty).toEqual({ read: [], isNull: false });
    expect(observed.afterDbNull).toEqual({ read: null, isNull: true });
  });

  it('the CHECK admits only SQL NULL or a JSON array of strings', async () => {
    const states = await rolledBack(async (tx) => {
      const make = await fixture(tx);
      const id = await make(null);
      const results: Record<string, string> = {};
      for (const value of ['[]', '["Triage", "Rounds"]', 'null', '{}', '"Triage"', '1', '[1]', '["a", null]', '[["a"]]']) {
        results[value] = await sqlState(tx, id, value);
      }
      return results;
    });

    expect(states).toEqual({
      '[]': 'ok',
      '["Triage", "Rounds"]': 'ok',
      null: '23514',
      '{}': '23514',
      '"Triage"': '23514',
      '1': '23514',
      '[1]': '23514',
      '["a", null]': '23514',
      '[["a"]]': '23514',
    });
  });

  it('a Prisma Client write of the JSON literal null is refused by the CHECK', async () => {
    const outcome = await rolledBack(async (tx) => {
      const make = await fixture(tx);
      const id = await make(null);
      await tx.$executeRawUnsafe('SAVEPOINT json_null');
      try {
        await tx.hospitalStaffAffiliation.update({ where: { id }, data: { permissionLabels: Prisma.JsonNull } });
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT json_null');
        return 'accepted';
      } catch (error) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT json_null');
        return /permission_labels_check/.test(String((error as { message?: unknown }).message ?? error))
          ? 'refused by permission_labels_check'
          : String(error);
      }
    });

    expect(outcome).toBe('refused by permission_labels_check');
  });
});
