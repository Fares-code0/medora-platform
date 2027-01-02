/**
 * Writing the encrypted insurance number (#410).
 *
 * No route writes `patient_insurance` today; the backfill is the only caller.
 * A future writer does the same three things in one transaction: `lock`,
 * refuse if `rowHolding` finds the number, then store `sealPolicyNumber`.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { EnvelopeService, policyNumberDigests, type SealedPolicyNumber } from '../../../shared/crypto';
import { PrismaService } from '../../../shared/database';

const STORED = {
  id: true,
  patientId: true,
  policyNumber: true,
  policyNumberEnc: true,
  policyNumberHash: true,
  deletedAt: true,
} as const satisfies Prisma.PatientInsuranceSelect;

export type StoredInsuranceNumber = Prisma.PatientInsuranceGetPayload<{ select: typeof STORED }>;

@Injectable()
export class InsuranceNumberRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly envelope: EnvelopeService,
  ) {}

  /**
   * Rows by id, removed policies included: they still hold a number.
   * Hence the plain client here and not `prisma.db`.
   */
  page(after: string | null, take: number): Promise<StoredInsuranceNumber[]> {
    return this.prisma.patientInsurance.findMany({
      where: after === null ? {} : { id: { gt: after } },
      orderBy: { id: 'asc' },
      take,
      select: STORED,
    });
  }

  /** What is left to do, counted by the database after the last write. */
  async remaining(): Promise<{ notEncrypted: number; plain: number }> {
    const [notEncrypted, plain] = await Promise.all([
      this.prisma.patientInsurance.count({ where: { policyNumberEnc: null } }),
      this.prisma.patientInsurance.count({ where: { policyNumber: { not: null } } }),
    ]);
    return { notEncrypted, plain };
  }

  /** One writer of a patient's insurance at a time, until the transaction ends. */
  async lock(tx: Prisma.TransactionClient, patientId: string): Promise<void> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended('medora:patient-insurance:' || ${patientId}::text, 0))`;
  }

  /** The row as it is now, locked, or `null` if it is gone. */
  async readForUpdate(
    tx: Prisma.TransactionClient,
    insuranceId: string,
  ): Promise<StoredInsuranceNumber | null> {
    await tx.$queryRaw`SELECT id FROM public.patient_insurance WHERE id = ${insuranceId}::uuid FOR UPDATE`;
    return tx.patientInsurance.findUnique({ where: { id: insuranceId }, select: STORED });
  }

  /**
   * The patient's live row that already holds `policyNumber`, plain or
   * encrypted under any configured key. The unique indexes cannot answer this
   * alone: one is on the plain column, the other on the digest under the
   * current key. Compared here, so the number is in no statement.
   */
  async rowHolding(
    tx: Prisma.TransactionClient,
    patientId: string,
    policyNumber: string,
    exceptId?: string,
  ): Promise<string | null> {
    const digests = policyNumberDigests(this.envelope, patientId, policyNumber);
    const rows = await tx.patientInsurance.findMany({
      where: { patientId, deletedAt: null },
      select: STORED,
    });
    const holder = rows.find(
      (row) =>
        row.id !== exceptId &&
        (row.policyNumber === policyNumber ||
          (row.policyNumberHash !== null && digests.includes(row.policyNumberHash))),
    );
    return holder?.id ?? null;
  }

  /**
   * Adds the encrypted number to a row that has only the plain one. Raw, so
   * that `updated_at` keeps the time of the last real change.
   */
  async seal(tx: Prisma.TransactionClient, id: string, sealed: SealedPolicyNumber): Promise<boolean> {
    const updated = await tx.$executeRaw`
      UPDATE public.patient_insurance
         SET policy_number_enc = ${sealed.policyNumberEnc}, policy_number_hash = ${sealed.policyNumberHash}
       WHERE id = ${id}::uuid AND policy_number_enc IS NULL`;
    return updated === 1;
  }

  /** Clears the plain number only if the row still holds exactly the ciphertext that was checked. */
  async clearPlain(
    tx: Prisma.TransactionClient,
    id: string,
    verified: Uint8Array<ArrayBuffer>,
  ): Promise<boolean> {
    const updated = await tx.$executeRaw`
      UPDATE public.patient_insurance SET policy_number = NULL
       WHERE id = ${id}::uuid AND policy_number_enc = ${verified}`;
    return updated === 1;
  }
}
