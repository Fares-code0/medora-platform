import type { Prisma } from '../../generated/prisma/client';

/**
 * Serialises, per hospital, the writes that can lock several of its rooms or
 * departments, or wait on the unique index of their names (#287).
 *
 * A relink of a department updates all its rooms; a rename holds one room
 * while it waits for a change under way to the room that has the wanted name.
 * No row order covers both, because an index wait depends on the name and not
 * on the row. So each of these writes takes this lock FIRST in its
 * transaction, before any row. Transaction-scoped, keyed by the hospital: no
 * other hospital waits.
 */
export async function lockHospitalRooms(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  hospitalId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT pg_advisory_xact_lock(hashtextextended('medora:hospital-rooms:' || ${hospitalId}::text, 0))::text AS locked`;
}
