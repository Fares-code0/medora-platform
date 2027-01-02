/**
 * The critical results that wait for a doctor, as both of the doctor's
 * dashboards have it: of the orders the doctor placed and of the patients in
 * their live care, at the hospital where the doctor practises now. One entered
 * after the review waits too (`criticalNotSeen`).
 */

import type { Prisma } from '../../../generated/prisma/client';
import { criticalNotSeen, type PrismaService } from '../../../shared/database';

export async function unreviewedCritical(
  prisma: PrismaService,
  doctorId: string,
): Promise<Prisma.LabOrderWhereInput> {
  return {
    deletedAt: null,
    hospitalMedicalRecord: {
      is: { hospital: { is: { doctorEmployments: { some: { doctorId, endedAt: null } } } } },
    },
    AND: [
      await criticalNotSeen(prisma, doctorId),
      {
        OR: [
          { orderedBy: doctorId },
          { hospitalMedicalRecord: { is: { assignments: { some: { doctorId, revokedAt: null } } } } },
        ],
      },
    ],
  };
}
