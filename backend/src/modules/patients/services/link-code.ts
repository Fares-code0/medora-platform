/**
 * The one-time account-linking code (ADR-048).
 *
 * Eight characters from a 31-symbol alphabet: `A–Z` and `2–9` without the
 * characters a person reading a phone screen aloud confuses — `0/O`,
 * `1/I/L`. 31^8 ≈ 8.5 × 10^11 values, live for fifteen minutes, single use,
 * one per account, and the routes that issue and consume them are rate
 * limited. The client shows it grouped `ABCD-EFGH`; the server accepts it
 * with or without the separator, in any case.
 *
 * Only a keyed digest is stored (`patient_account_link_codes.code_hash`):
 * lowercase-hex HMAC-SHA-256 of the canonical code under a server secret
 * (R-18). A leaked table therefore cannot be brute-forced offline — the
 * 8.5 × 10^11 code space is small enough to enumerate against a plain hash.
 * A lookup is by digest on a unique index, so the comparison the server makes
 * is digest equality inside PostgreSQL — no plaintext comparison happens in
 * the application at all, and nothing about a near-miss leaks through
 * timing of a string compare. Rotating the secret invalidates live codes
 * (fifteen-minute TTL); patients simply issue a new one.
 */

import { createHmac, hkdfSync, randomInt } from 'node:crypto';

export const LINK_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const LINK_CODE_LENGTH = 8;
/** Fifteen minutes (contract §1). */
export const LINK_CODE_TTL_MS = 15 * 60 * 1000;

const CODE_PATTERN = new RegExp(`^[${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH}}$`);

/** A fresh code from a CSPRNG, uniform over the alphabet. */
export function generateLinkCode(): string {
  let code = '';
  for (let index = 0; index < LINK_CODE_LENGTH; index += 1) {
    code += LINK_CODE_ALPHABET[randomInt(LINK_CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * The canonical form of what staff typed, or `null` when it cannot be a code.
 *
 * Spaces and hyphens are dropped and letters upper-cased, so `abcd-efgh`,
 * `ABCD EFGH` and `ABCDEFGH` are one code. Anything else — a wrong length,
 * an ambiguous character — is not a code, and the caller answers it exactly
 * as it answers an unknown one.
 */
export function normalizeLinkCode(input: string): string | null {
  const compact = input.replace(/[\s-]/g, '').toUpperCase();
  return CODE_PATTERN.test(compact) ? compact : null;
}

/** HKDF `info` that domain-separates the derived key from every other use of the secret. */
export const LINK_CODE_KEY_INFO = 'medora/patient-account-link-code/hmac-sha256/v1';

/**
 * The HMAC key: `LINK_CODE_HMAC_SECRET` when configured, else a key derived
 * (HKDF-SHA-256, domain-separated by `LINK_CODE_KEY_INFO`) from `JWT_SECRET`,
 * so a deployment that has not set the new variable still never stores a
 * bare hash and the derived key is never the signing key itself.
 */
export function deriveLinkCodeKey(explicitSecret: string | undefined, jwtSecret: string): Buffer {
  if (explicitSecret !== undefined && explicitSecret.length > 0) {
    return Buffer.from(hkdfSync('sha256', explicitSecret, '', LINK_CODE_KEY_INFO, 32));
  }
  return Buffer.from(hkdfSync('sha256', jwtSecret, '', LINK_CODE_KEY_INFO, 32));
}

/** The stored digest: lowercase hex HMAC-SHA-256 of the canonical code under `key`. */
export function hashLinkCode(code: string, key: Buffer): string {
  return createHmac('sha256', key).update(code, 'utf8').digest('hex');
}
