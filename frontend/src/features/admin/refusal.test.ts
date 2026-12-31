import { describe, expect, it } from 'vitest';

import { NETWORK_WRITE_OUTCOME_UNKNOWN } from '@/api/errors';
import { notConnected } from '@/api/http';
import { loadCatalogue, setFormatLocale } from '@/i18n';
import type { ApiError } from '@/types/api';

import { adminRefusal, loadFailureDescription } from './refusal';

/** The words an administrator reads when the platform says no (FE-10.10). */

function apiError(error: ApiError): ApiError & Error {
  return Object.assign(new Error(`API error: ${error.kind}`), error);
}

describe('adminRefusal', () => {
  it('prints the server’s own explanation of a conflict, as a sentence', () => {
    expect(
      adminRefusal(apiError({ kind: 'conflict', detail: 'This is the last active admin' })),
    ).toBe('This is the last active admin.');
    expect(adminRefusal(apiError({ kind: 'conflict', detail: 'Already decided.' }))).toBe(
      'Already decided.',
    );
  });

  it('says in its own words that a row changed since it was opened (#534)', () => {
    for (const code of ['precondition_failed', 'stale_write']) {
      expect(adminRefusal({ kind: 'conflict', code, detail: 'Server English' })).toBe(
        'This was changed after you opened it, so your change was not saved. Check the latest version, then try again.',
      );
    }
  });

  it('names the first field a validation refusal complains about', () => {
    expect(
      adminRefusal(apiError({ kind: 'validation', fieldErrors: { reason: ['Say why'] } })),
    ).toBe('Say why.');
    expect(adminRefusal(apiError({ kind: 'validation', fieldErrors: {} }))).toMatch(/not accept/);
  });

  it('does not invent a wait when the server gave none', () => {
    expect(adminRefusal(apiError({ kind: 'rate_limited', retryAfterSeconds: 0 }))).toBe(
      'Too many attempts. Try again shortly.',
    );
  });

  it('words every other kind plainly, never as "API error"', () => {
    const cases: ApiError[] = [
      { kind: 'forbidden' },
      { kind: 'not_found' },
      { kind: 'auth' },
      { kind: 'rate_limited', retryAfterSeconds: 30 },
      { kind: 'network' },
      { kind: 'server', ref: 'ERR-9' },
    ];
    for (const error of cases) {
      const text = adminRefusal(apiError(error));
      expect(text).not.toMatch(/API error/);
      expect(text.length).toBeGreaterThan(10);
    }
    expect(adminRefusal(apiError({ kind: 'server', ref: 'ERR-9' }))).toContain('ERR-9');
    expect(adminRefusal(notConnected('Doctor invitations'))).toMatch(/not connected/);
  });

  it('does not claim nothing changed when the connection was lost', () => {
    // A write can apply before the connection drops or the client times out.
    const message = adminRefusal(apiError({ kind: 'network' }));
    expect(message).toBe(NETWORK_WRITE_OUTCOME_UNKNOWN);
    expect(message).not.toMatch(/nothing was changed/i);
  });

  it('passes a demo store’s own refusal through', () => {
    expect(adminRefusal(new Error('That doctor is no longer on the platform.'))).toBe(
      'That doctor is no longer on the platform.',
    );
    expect(adminRefusal('???')).toMatch(/did not accept/);
  });
});

describe('the active locale', () => {
  it('words every refusal of its own in Arabic, keeping the numbers it carries', async () => {
    await loadCatalogue('ar');
    setFormatLocale('ar');
    try {
      const cases: ApiError[] = [
        { kind: 'forbidden' },
        { kind: 'not_found' },
        { kind: 'auth' },
        { kind: 'validation', fieldErrors: {} },
        { kind: 'server', ref: 'ERR-9' },
      ];
      for (const error of cases) {
        expect(adminRefusal(apiError(error))).toMatch(/\p{Script=Arabic}/u);
      }
      const limited = adminRefusal(apiError({ kind: 'rate_limited', retryAfterSeconds: 30 }));
      expect(limited).toMatch(/\p{Script=Arabic}/u);
      expect(limited).toContain('30');
      expect(adminRefusal(apiError({ kind: 'server', ref: 'ERR-9' }))).toContain('ERR-9');
      expect(adminRefusal('???')).toMatch(/\p{Script=Arabic}/u);
      expect(loadFailureDescription(apiError({ kind: 'forbidden' }))).toMatch(/\p{Script=Arabic}/u);
    } finally {
      setFormatLocale('en');
    }
  });

  it('keeps the English wording in English', () => {
    expect(adminRefusal(apiError({ kind: 'rate_limited', retryAfterSeconds: 30 }))).toBe(
      'Too many attempts. Try again in 30 seconds.',
    );
  });
});

describe('loadFailureDescription', () => {
  it('explains the failures Retry cannot fix', () => {
    expect(loadFailureDescription(apiError({ kind: 'forbidden' }))).toMatch(/permission/);
    expect(loadFailureDescription(apiError({ kind: 'auth' }))).toMatch(/Sign in/);
    expect(loadFailureDescription(apiError({ kind: 'network' }))).toBeUndefined();
    expect(loadFailureDescription(new Error('x'))).toBeUndefined();
  });
});

describe('hospital_scope_required (403)', () => {
  const scoped = () => apiError({ kind: 'forbidden', code: 'hospital_scope_required' });

  it('says the route is a hospital function, not that a permission is missing', () => {
    for (const text of [adminRefusal(scoped()), loadFailureDescription(scoped())]) {
      expect(text).toMatch(/hospital function/);
      expect(text).toMatch(/not scoped to a single hospital/);
      expect(text).not.toMatch(/permission/);
    }
  });

  it('keeps the permission wording for every other 403', () => {
    expect(adminRefusal(apiError({ kind: 'forbidden', code: 'forbidden' }))).toMatch(/permission/);
    expect(loadFailureDescription(apiError({ kind: 'forbidden' }))).toMatch(/permission/);
  });

  it('is worded in the active locale', async () => {
    await loadCatalogue('ar');
    setFormatLocale('ar');
    try {
      expect(adminRefusal(scoped())).toMatch(/وظيفة خاصة بالمستشفى/);
      expect(loadFailureDescription(scoped())).toMatch(/وظيفة خاصة بالمستشفى/);
    } finally {
      setFormatLocale('en');
    }
  });
});
