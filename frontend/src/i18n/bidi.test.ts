import { describe, expect, it } from 'vitest';

import { isolate, isolateLtr, withoutIsolates } from './bidi';
import { ar } from './messages/ar';

describe('isolateLtr', () => {
  it('wraps the text in a left-to-right isolate (LRI … PDI)', () => {
    expect(isolateLtr('30 min')).toBe('⁦30 min⁩');
  });

  it('round-trips through withoutIsolates, so matching still sees the text', () => {
    expect(withoutIsolates(isolateLtr('65+'))).toBe('65+');
    expect(withoutIsolates('plain')).toBe('plain');
  });
});

describe('isolate (first-strong)', () => {
  const FSI = '⁨';
  const PDI = '⁩';

  it.each([
    ['Arabic', 'فاطمة الزهراء'],
    ['English', 'Amira Saleh'],
    ['mixed script', 'Amira سالم 2nd'],
  ])('wraps a %s name in FSI … PDI, never a forced direction', (_label, name) => {
    const wrapped = isolate(name);
    expect(wrapped).toBe(`${FSI}${name}${PDI}`);
    // Not the left-to-right isolate, which would reverse an Arabic name's words.
    expect(wrapped).not.toContain('⁦');
    expect(withoutIsolates(wrapped)).toBe(name);
  });
});

describe('Arabic sentences with a record number', () => {
  it('isolate the number: 4472-90 after Arabic words otherwise reads 90-4472', () => {
    const unprotected = Object.entries(ar)
      .flatMap(([key, value]) =>
        (typeof value === 'string' ? [value] : Object.values(value)).map((text) => [key, text]),
      )
      .filter(([, text]) => /(?<![\u2066\u2068])\{mrn\}/.test(String(text)))
      .map(([key]) => key);
    expect(unprotected).toEqual([]);
  });
});
