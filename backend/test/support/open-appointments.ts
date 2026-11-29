import type { PrismaService } from '../../src/shared/database';

/**
 * D1 caps a patient at five open future appointments. Suites that reuse a
 * handful of patient records across many cases (each case books its own
 * appointment) retire what the previous case left open, so the cap measures
 * the case under test and not the suite's history.
 *
 * Fixture-only: the rows are set to `cancelled` with triggers off
 * (`session_replication_role = replica`), which also frees their slots.
 */
export async function retireOpenAppointments(
  prisma: PrismaService,
  patientIds: readonly string[],
): Promise<void> {
  if (patientIds.length === 0) return;
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
    await tx.$executeRaw`
      UPDATE appointments SET status = 'cancelled', cancelled_reason = 'test fixture: cleared'
       WHERE patient_id = ANY(${[...patientIds]}::uuid[])
         AND deleted_at IS NULL
         AND status IN ('scheduled', 'confirmed', 'pending', 'rescheduled', 'awaiting-patient')
         AND starts_at > now()`;
  });
}
