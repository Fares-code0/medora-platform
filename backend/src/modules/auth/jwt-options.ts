import { createPublicKey, createSecretKey } from 'node:crypto';

import type { JwtModuleOptions } from '@nestjs/jwt';

type SigningKey = ReturnType<typeof createSecretKey> | string;

/**
 * The options every token this service signs or verifies goes through.
 *
 * Given a string, `jsonwebtoken` rebuilds the key object on every call, and
 * on every verification first tries to read the secret as a public key and
 * throws internally. The key is built once here instead, so an
 * authenticated request pays for the HMAC and not for the import (#175).
 *
 * This is not a cache. The key belongs to the options object made from
 * this `secret`, is never shared between two of them and never outlives
 * them, so a changed `JWT_SECRET` takes effect exactly when it did before:
 * at the next start.
 */
export function jwtOptions(secret: string): JwtModuleOptions {
  const key = signingKey(secret);
  return {
    secretOrKeyProvider: () => key,
    // HS256 is stated, not defaulted: `jsonwebtoken` will verify with
    // whatever algorithm the token's own header names unless it is
    // constrained, which is the `alg: none` family of attacks.
    signOptions: { algorithm: 'HS256' },
    verifyOptions: { algorithms: ['HS256'] },
  };
}

/**
 * A secret that parses as an asymmetric key is left as the string, so
 * `jsonwebtoken` keeps refusing to use it with HS256. Wrapping it in a
 * secret key would turn a public key into an HMAC key.
 */
function signingKey(secret: string): SigningKey {
  try {
    createPublicKey(secret);
    return secret;
  } catch {
    return createSecretKey(Buffer.from(secret));
  }
}
