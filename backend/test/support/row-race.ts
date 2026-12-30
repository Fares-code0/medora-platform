import type request from 'supertest';

import type { Prisma } from '../../src/generated/prisma/client';
import type { PrismaService } from '../../src/shared/database';

import { waitUntil } from './barrier';

/** Sessions queued for the lock on the row version at `ctid`. */
async function queued(prisma: PrismaService, table: string, ctid: string): Promise<number> {
  const [row] = await prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(DISTINCT l.pid)::int AS n
       FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.locktype = 'tuple' AND l.relation = '${table}'::regclass
        AND l.page = ($1::text::point)[0]::int AND l.tuple = ($1::text::point)[1]::int
        AND a.wait_event_type = 'Lock'`,
    ctid,
  );
  return row?.n ?? 0;
}

/**
 * Holds the lock on one row of `table`, sends each request once the one before
 * it is queued on the row, runs `meanwhile` in the transaction holding the
 * lock, commits it, and returns the answers. Each request has then read what it
 * is going to read, and they write in the order they queued.
 */
export async function raceOnRow(
  prisma: PrismaService,
  table: string,
  id: string,
  sends: (() => Promise<request.Response>)[],
  meanwhile?: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<request.Response[]> {
  const answers: Promise<request.Response>[] = [];
  await prisma.$transaction(
    async (tx) => {
      const [row] = await tx.$queryRawUnsafe<{ ctid: string }[]>(
        `SELECT ctid::text AS ctid FROM ${table} WHERE id = $1::uuid FOR UPDATE`,
        id,
      );
      const ctid = row?.ctid ?? '';
      for (const [index, send] of sends.entries()) {
        answers.push(send());
        await waitUntil(
          async () => ((await queued(prisma, table, ctid)) > index ? true : undefined),
          `${String(index + 1)} queued writes`,
        );
      }
      await meanwhile?.(tx);
    },
    { timeout: 30_000 },
  );
  return Promise.all(answers);
}
