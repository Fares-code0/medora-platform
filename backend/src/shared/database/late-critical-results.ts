/**
 * Orders with a critical value that was entered after their review. Nobody has
 * seen it, so the order waits again, as it does for the alerts
 * (`critical-lab-recipient.repository.ts`). Two columns of two tables are
 * compared, which a Prisma filter cannot do.
 *
 * Whether such a value also opens the review again is the Clinical Lead's
 * decision, and is PENDING CLINICAL APPROVAL.
 */

import type { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from './prisma.service';

/** The filter for "critical, and not seen since": at the hospitals where the doctor practises now. */
export async function criticalNotSeen(prisma: PrismaService, doctorId: string): Promise<Prisma.LabOrderWhereInput> {
  const late = await prisma.db.$queryRaw<{ id: string }[]>`
    SELECT o.id FROM lab_orders o
     WHERE o.hospital_id IN (SELECT e.hospital_id FROM doctor_employments e
                              WHERE e.doctor_id = ${doctorId}::uuid AND e.ended_at IS NULL)
       AND o.has_critical_result AND o.deleted_at IS NULL AND o.reviewed_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM lab_results r
                    WHERE r.lab_order_id = o.id AND r.deleted_at IS NULL
                      AND r.flag IN ('critical-low', 'critical-high') AND r.resulted_at > o.reviewed_at)`;

  return {
    hasCriticalResult: true,
    ...(late.length === 0 ? { reviewedAt: null } : { OR: [{ reviewedAt: null }, { id: { in: late.map(({ id }) => id) } }] }),
  };
}
