import { Secret, TOTP } from 'otpauth';

import type { AuthHarness } from './auth-app';

/** The authenticator's code `steps` time steps from now (30 seconds each). */
export function totpCode(secret: string, steps = 0): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate({ timestamp: Date.now() + steps * 30_000 });
}

/**
 * The code to sign in with straight after enrolling. The current one was used
 * up by `enable`, and a code works once per account (#413); the server accepts
 * one step ahead, so a test need not wait 30 seconds.
 */
export function nextCode(secret: string): string {
  return totpCode(secret, 1);
}

/** Lets a test sign one account in again and again without waiting for new codes. */
export async function forgetUsedCode(harness: AuthHarness, email: string): Promise<void> {
  await harness.prisma.userCredential.updateMany({
    where: { user: { email } },
    data: { totpLastStep: null },
  });
}
