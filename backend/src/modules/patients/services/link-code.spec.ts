import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  deriveLinkCodeKey,
  generateLinkCode,
  hashLinkCode,
  LINK_CODE_ALPHABET,
  LINK_CODE_LENGTH,
  normalizeLinkCode,
} from './link-code';

describe('account-linking code (ADR-048)', () => {
  it('uses an alphabet without the characters read aloud ambiguously', () => {
    for (const ambiguous of ['0', 'O', '1', 'I', 'L']) {
      expect(LINK_CODE_ALPHABET).not.toContain(ambiguous);
    }
    expect(new Set(LINK_CODE_ALPHABET).size).toBe(LINK_CODE_ALPHABET.length);
  });

  it('generates eight characters from the alphabet only', () => {
    for (let run = 0; run < 200; run += 1) {
      const code = generateLinkCode();
      expect(code).toHaveLength(LINK_CODE_LENGTH);
      for (const char of code) expect(LINK_CODE_ALPHABET).toContain(char);
    }
  });

  it('does not repeat itself across a batch', () => {
    const codes = new Set(Array.from({ length: 500 }, () => generateLinkCode()));
    expect(codes.size).toBe(500);
  });

  it('normalizes separators and case, and refuses anything that cannot be a code', () => {
    expect(normalizeLinkCode('abcd-efgh')).toBe('ABCDEFGH');
    expect(normalizeLinkCode(' ABCD EFGH ')).toBe('ABCDEFGH');
    expect(normalizeLinkCode('ABCDEFG')).toBeNull();
    expect(normalizeLinkCode('ABCDEFGHJ')).toBeNull();
    expect(normalizeLinkCode('ABCDEFG0')).toBeNull();
    expect(normalizeLinkCode('ABCDEFGI')).toBeNull();
    expect(normalizeLinkCode('')).toBeNull();
  });

  const key = deriveLinkCodeKey('x'.repeat(40), 'j'.repeat(40));

  it('stores a 64-hex HMAC-SHA-256 digest that never contains the code', () => {
    const digest = hashLinkCode('ABCDEFGH', key);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain('ABCDEFGH');
    expect(hashLinkCode('ABCDEFGH', key)).toBe(digest);
    expect(hashLinkCode('ABCDEFGJ', key)).not.toBe(digest);
  });

  it('is keyed: not the plain SHA-256, and a different key gives a different digest (R-18)', () => {
    const digest = hashLinkCode('ABCDEFGH', key);
    expect(digest).not.toBe(createHash('sha256').update('ABCDEFGH', 'utf8').digest('hex'));
    expect(hashLinkCode('ABCDEFGH', deriveLinkCodeKey('y'.repeat(40), 'j'.repeat(40)))).not.toBe(digest);
  });

  it('hashes the normalised form, so separators and case do not change the digest', () => {
    const typed = normalizeLinkCode('abcd-efgh');
    expect(typed).not.toBeNull();
    expect(hashLinkCode(typed!, key)).toBe(hashLinkCode('ABCDEFGH', key));
  });

  it('derives the key from JWT_SECRET when no explicit secret is set, domain-separated from it', () => {
    const derived = deriveLinkCodeKey(undefined, 'j'.repeat(40));
    expect(derived).toHaveLength(32);
    expect(derived.equals(Buffer.from('j'.repeat(40)))).toBe(false);
    expect(deriveLinkCodeKey(undefined, 'j'.repeat(40)).equals(derived)).toBe(true);
    expect(deriveLinkCodeKey('', 'j'.repeat(40)).equals(derived)).toBe(true);
    expect(deriveLinkCodeKey('x'.repeat(40), 'j'.repeat(40)).equals(derived)).toBe(false);
  });
});
