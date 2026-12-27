import { setTimeout as sleep } from 'node:timers/promises';

import { HttpStatus } from '@nestjs/common';

import { AppException } from '../../common/errors/app.exception';
import type { Prisma } from '../../generated/prisma/client';

import type { PrismaService } from './prisma.service';

/** How long a write waits for the patient's turn before it gives up. */
const WAIT_MS = 5_000;
const RETRY_AFTER_SECONDS = 2;

/**
 * Runs `work` in a transaction of its own, one at a time per patient (#476).
 *
 * A signature reads the patient's allergies and live prescriptions, then
 * writes. Under READ COMMITTED two of them could each read before the other
 * committed, and neither was warned about the other. So everything that can
 * add a finding to the safety screen runs in here: signing, and recording or
 * renaming an allergy. The lock is taken before `work` reads anything and is
 * released with the commit or rollback, so `work` sees what the last holder
 * committed.
 *
 * The lock is tried, not waited for: a waiter must not keep a pooled
 * connection, because the holder needs further ones for the reads it makes
 * outside its transaction. After `WAIT_MS` the answer is a retryable 503 and
 * nothing was written. Keyed by the patient alone, so it spans hospitals; it
 * reads no row and shows nothing about another hospital.
 */
export async function withPatientPrescribingLock<T>(
  prisma: Pick<PrismaService, '$transaction'>,
  patientId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const deadline = Date.now() + WAIT_MS;

  for (;;) {
    const done = await prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended('medora:patient-prescribing:' || ${patientId}::text, 0)) AS locked`;
      return lock?.locked === true ? { value: await work(tx) } : null;
    });
    if (done !== null) return done.value;

    if (Date.now() >= deadline) {
      throw new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
        message: 'Service unavailable',
        code: 'service_unavailable',
        detail: "The patient's prescriptions or allergies are being changed by another request. Try again.",
        retryAfterSeconds: RETRY_AFTER_SECONDS,
      });
    }
    // Uneven, so that waiters do not keep retrying in step.
    await sleep(20 + Math.random() * 40);
  }
}
