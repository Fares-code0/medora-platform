/**
 * The only read of lab orders under a patient's own scope (#236).
 *
 * The view `patient_lab_order_status` holds the columns a patient may see, on
 * the patient's own rows, without deleted rows and rows of no hospital (#17).
 * Scope `patient` cannot read the `lab_orders` table at all (migration
 * 20261231030200), so a column missing here cannot be reached by adding it to a
 * `select`. The view is not in the Prisma schema: it is read with SQL.
 *
 * Shared because three modules read it and none may import another (ADR-019).
 */

import type { LabSpecimenType, LabStatus, LabTestCategory } from '../../generated/prisma/enums';
import { Prisma } from '../../generated/prisma/client';

export interface PatientLabOrderStatus {
  readonly publicId: string;
  readonly hospitalId: string;
  readonly status: LabStatus;
  readonly requestedAt: Date;
  readonly collectedAt: Date | null;
  readonly completedAt: Date | null;
  readonly test: {
    readonly name: string;
    readonly category: LabTestCategory;
    readonly specimenType: LabSpecimenType;
  };
}

type Raw = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** `Whole blood` → `WHOLE_BLOOD`: a stored enum value as Prisma names it. */
const enumKey = <T extends string>(stored: string): T => stored.toUpperCase().replace(/[ -]/g, '_') as T;

/** The view under RLS is the caller's own; as the table owner only this condition narrows it. */
const ofPatient = (patientPublicId: string): Prisma.Sql =>
  Prisma.sql`patient_id = (SELECT id FROM patients WHERE public_id = ${patientPublicId} AND deleted_at IS NULL)`;

/** Newest first. `patientPublicId` is the handle resolved from the session. */
export async function patientLabOrders(
  prisma: Raw,
  patientPublicId: string,
  page: { readonly skip: number; readonly take: number },
): Promise<PatientLabOrderStatus[]> {
  const rows = await prisma.$queryRaw<
    (Omit<PatientLabOrderStatus, 'status' | 'test'> & {
      status: string;
      testName: string;
      category: string;
      specimenType: string;
    })[]
  >`
    SELECT public_id AS "publicId", hospital_id::text AS "hospitalId", status::text AS status,
           requested_at AS "requestedAt", collected_at AS "collectedAt", completed_at AS "completedAt",
           test_name AS "testName", test_category::text AS category, specimen_type::text AS "specimenType"
      FROM patient_lab_order_status
     WHERE ${ofPatient(patientPublicId)}
     ORDER BY requested_at DESC, public_id DESC
     LIMIT ${page.take} OFFSET ${page.skip}`;
  return rows.map(({ testName, category, specimenType, status, ...row }) => ({
    ...row,
    status: enumKey<LabStatus>(status),
    test: { name: testName, category: enumKey<LabTestCategory>(category), specimenType: enumKey<LabSpecimenType>(specimenType) },
  }));
}

export async function countPatientLabOrders(prisma: Raw, patientPublicId: string): Promise<number> {
  const [row] = await prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM patient_lab_order_status WHERE ${ofPatient(patientPublicId)}`;
  return row?.n ?? 0;
}

/** Public ids by row id, for the orders the caller may see. */
export async function patientLabOrderPublicIds(
  prisma: Raw,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const rows = await prisma.$queryRaw<{ id: string; publicId: string }[]>`
    SELECT id::text AS id, public_id AS "publicId" FROM patient_lab_order_status
     WHERE id = ANY(${[...ids]}::uuid[])`;
  return new Map(rows.map((row) => [row.id, row.publicId]));
}
