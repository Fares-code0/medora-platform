/**
 * #175 — a read outside a transaction sends its tenant context, itself and
 * its COMMIT together (`tenant-context.adapter.ts`).
 *
 * What must stay true on a real connection, with more work than the pool has
 * connections and some of the reads failing:
 *  - every read runs under its own context, never a neighbour's;
 *  - a failed read rejects with its own error, and nobody else's;
 *  - no connection goes back to the pool inside a transaction or still
 *    carrying a context.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { PrismaService, runWithTenantContext } from '../src/shared/database';

import { runtimeUrlFor } from './support/runtime-role';

const APPLICATION = `medora-pipeline-${randomUUID().slice(0, 8)}`;
let prisma: PrismaService;

interface Seen {
  readonly hospital: string | null;
  readonly label: number;
}

const readContext = (label: number) =>
  prisma.$queryRaw<Seen[]>`SELECT current_setting('app.hospital_id', true) AS hospital, ${label}::int AS label`;

beforeAll(async () => {
  const env = loadEnv();
  prisma = new PrismaService(
    new ConfigService({
      ...env,
      DATABASE_URL: runtimeUrlFor(env.DATABASE_URL, 'tenant-context-read-pipeline') ?? env.DATABASE_URL,
      DATABASE_TENANT_CONTEXT: true,
      DATABASE_POOL_MAX: 4,
      DATABASE_APPLICATION_NAME: APPLICATION,
    }),
  );
  await prisma.$connect();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe('#175 — context reads sent in one go', () => {
  it('keeps every read under its own context while others fail', async () => {
    const hospitals = [randomUUID(), randomUUID(), randomUUID()] as const;
    const outcomes = await Promise.all(
      Array.from({ length: 300 }, (_, index) => {
        const hospitalId = hospitals[index % hospitals.length] ?? hospitals[0];
        return runWithTenantContext({ scope: 'hospital', hospitalId, userId: randomUUID() }, async () => {
          if (index % 7 === 0) {
            const failure = await prisma.$queryRaw`SELECT 1 / (${index}::int - ${index}::int) AS broken`.then(
              () => 'answered',
              (error: unknown) => String(error),
            );
            return /division by zero/.test(failure);
          }
          const [row] = await readContext(index);
          return row?.hospital === hospitalId && row.label === index;
        });
      }),
    );
    expect(outcomes.filter((ok) => !ok)).toEqual([]);

    // Without a context of its own, a statement finds none left behind.
    const after = await Promise.all(Array.from({ length: 20 }, (_, index) => readContext(index)));
    expect(new Set(after.map(([row]) => row?.hospital ?? ''))).toEqual(new Set(['']));

    const states = await prisma.$queryRaw<{ state: string }[]>`
      SELECT state FROM pg_stat_activity
       WHERE application_name = ${APPLICATION} AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`;
    expect(states).toEqual([]);
  });

  it('sends a context read through the pool, not step by step in a transaction of its own', async () => {
    const { pool } = prisma as unknown as { pool: { query(...args: unknown[]): unknown } };
    const query = vi.spyOn(pool, 'query');
    try {
      await runWithTenantContext({ scope: 'system' }, async () => await readContext(1));
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
    }
  });

  it('still reads under its own context after the client was disconnected', async () => {
    // `adapter-pg` then opens a plain pool, which cannot send the four together.
    await prisma.$disconnect();
    const hospitalId = randomUUID();
    const [row] = await runWithTenantContext({ scope: 'hospital', hospitalId, userId: randomUUID() }, async () => {
      // Awaited here: a Prisma query is sent when it is awaited.
      return await readContext(1);
    });
    expect(row).toEqual({ hospital: hospitalId, label: 1 });
    expect((await readContext(2))[0]?.hospital ?? '').toBe('');
  });
});
