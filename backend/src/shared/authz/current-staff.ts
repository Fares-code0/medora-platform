/**
 * Whether an account works at a hospital now: it is active, and has an open
 * employment or affiliation or an unrevoked hospital role there.
 *
 * The rule is the database's (`app_rls.current_staff_of_hospital_ctx`), which
 * Row-Level Security applies to the same rows. Asked here instead of written
 * again in Prisma, so that the two cannot drift apart.
 */

import type { Prisma } from '../../generated/prisma/client';

export async function worksAtNow(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  userId: string,
  hospitalId: string,
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ staff: boolean }[]>`
    SELECT app_rls.current_staff_of_hospital_ctx(${userId}::uuid, ${hospitalId}::uuid) AS staff`;
  return row?.staff === true;
}
