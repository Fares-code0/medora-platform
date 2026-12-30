import { describe, expect, it } from 'vitest';

import { loadCatalogue, setFormatLocale } from '@/i18n';
import type { ApiError } from '@/types/api';

import { oversightFailure, reassignFailure } from './oversight-failure';
import { ReminderBatchError } from './oversight-service';

/** What a repeat says once the first attempt has already done the work. */

function conflict(code: string): ApiError & Error {
  return Object.assign(new Error('API error: conflict'), {
    kind: 'conflict' as const,
    code,
    detail: 'Server words in English',
  });
}

const CODES = ['nudge_cooldown', 'reassign_no_change', 'invalid_status_transition'] as const;

describe('an intervention that already happened', () => {
  it('says what is true now instead of that nothing happened', () => {
    expect(oversightFailure(conflict('nudge_cooldown'))).toEqual({
      title: 'A reminder already went out',
      message: expect.stringContaining('less than 60 minutes ago') as unknown,
      unknown: false,
    });
    expect(reassignFailure(conflict('reassign_no_change'))).toMatchObject({
      title: 'Already with this doctor',
      message: expect.stringContaining('earlier attempt went through') as unknown,
    });
    expect(oversightFailure(conflict('invalid_status_transition'))).toMatchObject({
      title: 'This appointment is already closed',
      message: expect.stringContaining('already cancelled, completed') as unknown,
    });
    // Any other conflict keeps the dialog's title and the server's words.
    expect(oversightFailure(conflict('stale_write'))).toEqual({
      message: 'Server words in English.',
      unknown: false,
    });
  });

  it('is worded in Arabic too, for one row and for a batch', async () => {
    await loadCatalogue('ar');
    setFormatLocale('ar');
    try {
      const batch = new ReminderBatchError('x', 3, ['a'], ['b'], [conflict('nudge_not_applicable')]);
      for (const failure of CODES.map((code) => oversightFailure(conflict(code)))) {
        expect(failure.title).toMatch(/\p{Script=Arabic}/u);
        expect(failure.message).toMatch(/\p{Script=Arabic}/u);
        expect(failure.message).not.toContain('Server words');
      }
      expect(oversightFailure(batch).message).toMatch(/التذكيرات المسجّلة: 1 من 3/);
    } finally {
      setFormatLocale('en');
    }
  });
});
