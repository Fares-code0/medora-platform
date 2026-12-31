/**
 * The only read of lab orders under a patient's own scope (#236).
 *
 * The view `patient_lab_order_status` holds the columns a patient may see, on
 * the patient's own rows, without deleted rows and rows of no hospital (#17).
 * Scope `patient` cannot read the `lab_orders` table at all (migration
 * 20261231030200), so a column missing here cannot be reached by adding it to a
 * `select`. The view is not in the Prisma schema: it is read with SQL.
 *
 * The view returns nothing without a verified patient context, whatever the
 * database role (migration 20261231090000). Every read here also names the
 * patient, so the application and the database each hold the rule.
 *
 * Shared because three modules read it and none may import another (ADR-019).
 */

import type { LabSpecimenType, LabStatus, LabTestCategory } from '../../generated/prisma/enums';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from './prisma.service';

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

type Database = Pick<PrismaService, 'withContextOr'>;
type Raw = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** `Whole blood` → `WHOLE_BLOOD`: a stored enum value as Prisma names it. */
const enumKey = <T extends string>(stored: string): T => stored.toUpperCase().replace(/[ -]/g, '_') as T;

/** The one patient a read is about, by a handle the server resolved from the session. */
const byPublicId = (publicId: string): Prisma.Sql => Prisma.sql`public_id = ${publicId}`;
const byAccount = (userId: string): Prisma.Sql => Prisma.sql`user_id = ${userId}::uuid`;

/** `read` with the condition that keeps it to that patient's rows, under that patient's context. */
function asPatient<T>(
  prisma: Database,
  patient: Prisma.Sql,
  read: (db: Raw, own: Prisma.Sql) => Promise<T>,
): Promise<T> {
  const id = Prisma.sql`SELECT id FROM patients WHERE ${patient} AND deleted_at IS NULL`;
  return prisma.withContextOr(
    async (db) => {
      const [row] = await db.$queryRaw<{ id: string }[]>`SELECT id::text AS id FROM (${id}) p`;
      return row === undefined ? undefined : { scope: 'patient', patientId: row.id };
    },
    (db) => read(db, Prisma.sql`patient_id = (${id})`),
  );
}

/** Newest first. `patientPublicId` is the handle resolved from the session. */
export async function patientLabOrders(
  prisma: Database,
  patientPublicId: string,
  page: { readonly skip: number; readonly take: number },
): Promise<PatientLabOrderStatus[]> {
  const rows = await asPatient(
    prisma,
    byPublicId(patientPublicId),
    (db, own) => db.$queryRaw<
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
     WHERE ${own}
     ORDER BY requested_at DESC, public_id DESC
     LIMIT ${page.take} OFFSET ${page.skip}`,
  );
  return rows.map(({ testName, category, specimenType, status, ...row }) => ({
    ...row,
    status: enumKey<LabStatus>(status),
    test: { name: testName, category: enumKey<LabTestCategory>(category), specimenType: enumKey<LabSpecimenType>(specimenType) },
  }));
}

export async function countPatientLabOrders(prisma: Database, patientPublicId: string): Promise<number> {
  const [row] = await asPatient(
    prisma,
    byPublicId(patientPublicId),
    (db, own) => db.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM patient_lab_order_status WHERE ${own}`,
  );
  return row?.n ?? 0;
}

/** Public ids by row id, for the orders of the patient that `userId` is the account of. */
export async function patientLabOrderPublicIds(
  prisma: Database,
  userId: string,
  ids: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const rows = await asPatient(
    prisma,
    byAccount(userId),
    (db, own) => db.$queryRaw<{ id: string; publicId: string }[]>`
    SELECT id::text AS id, public_id AS "publicId" FROM patient_lab_order_status
     WHERE ${own} AND id = ANY(${[...ids]}::uuid[])`,
  );
  return new Map(rows.map((row) => [row.id, row.publicId]));
}
