import type { Prisma } from '../../../generated/prisma/client';

/**
 * Uses up the time step of an authenticator code for one account (#413).
 * `true` for exactly one caller per code.
 *
 * RFC 6238 §5.2: a code is accepted once. The stored step only moves forward,
 * so the code just used and every older one are refused, while a phone clock
 * that is a step slow or fast still works. One conditional `UPDATE`: of two
 * requests that arrive together, PostgreSQL makes the second wait on the row and
 * then test the step the first one wrote.
 *
 * `secretEnc` is the stored secret the code was checked against. It is part of
 * the condition: a secret replaced or removed since the check has no claim left
 * for the old one's codes.
 *
 * Whoever stores a new secret sets `totpLastStep` to `null` in the same write:
 * the steps of the old secret say nothing about the new one.
 */
export async function claimTotpStep(
  client: Prisma.TransactionClient,
  userId: string,
  secretEnc: Uint8Array,
  step: number,
): Promise<boolean> {
  const { count } = await client.userCredential.updateMany({
    where: {
      userId,
      totpSecretEnc: Uint8Array.from(secretEnc),
      OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
    },
    data: { totpLastStep: step },
  });
  return count === 1;
}
