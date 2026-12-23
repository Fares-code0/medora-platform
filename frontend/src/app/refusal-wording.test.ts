import { afterEach, beforeAll, describe, expect, it } from 'vitest';

import { NETWORK_WRITE_OUTCOME_UNKNOWN } from '@/api/errors';
import { contextRefusalOf, failureTitle, writeFailure, writeRefusal } from '@/api/write-refusal';
import { adminRefusal, loadFailureDescription } from '@/features/admin/refusal';
import { bookingFailureFrom } from '@/features/doctor/appointments/model/booking';
import { publishRefusal, withdrawRefusal } from '@/features/doctor/appointments/model/published-slots';
import { timeOffErrorMessage } from '@/features/doctor/appointments/model/time-off-copy';
import { refusalOf as labRefusal } from '@/features/doctor/labs/model/refusal';
import { runSafetyCheck, type SafetyCheckSubject } from '@/features/doctor/pharmacy/model/safety-check';
import { loadCatalogue, setFormatLocale, translate, type TranslateFn } from '@/i18n';
import type { ApiError } from '@/types/api';

/**
 * One wording for the refusals every write can meet (#37, #33). Here rather
 * than beside one mapper: the point is that the features agree, and only the
 * app layer may read them together.
 */

function apiError(error: ApiError): ApiError & Error {
  return Object.assign(new Error(`API error: ${error.kind}`), error);
}
const forbidden = (code?: string) =>
  apiError({ kind: 'forbidden', ...(code === undefined ? {} : { code }) });

const t: TranslateFn = (key, params) => translate('en', key, params);

const MAPPERS: readonly [string, (error: ApiError & Error) => string][] = [
  ['shared', (error) => writeRefusal(error) ?? 'own words'],
  ['laboratory', labRefusal],
  ['booking', (error) => bookingFailureFrom(error, null).message],
  ['published slots', (error) => t(publishRefusal(error).key)],
  ['withdrawing a slot', (error) => t(withdrawRefusal(error))],
  ['time off', (error) => timeOffErrorMessage(t, error)],
  ['administration', adminRefusal],
];

afterEach(() => setFormatLocale('en'));

describe('a write whose answer the API did not give itself', () => {
  const gateway = apiError({ kind: 'server', ref: 'HTTP-502' });
  const refused = apiError({ kind: 'server', ref: 'a1b2', code: 'server_error' });

  it.each(MAPPERS)('%s does not claim it was refused, or that nothing changed', (_feature, words) => {
    expect(words(gateway)).toMatch(/not known|did not confirm|could not confirm/);
    expect(words(gateway)).not.toMatch(/nothing was/i);
  });

  it('is titled as unknown, and a definite failure as itself', () => {
    expect(failureTitle(gateway, 'The note was not saved')).toBe('The outcome is not known');
    expect(failureTitle(refused, 'The note was not saved')).toBe('The note was not saved');
    // An adapter's own refusal is definite, though it is no API error.
    expect(failureTitle(new Error('Already signed.'), 'The note was not saved')).toBe(
      'The note was not saved',
    );
  });
});

describe('a write refused for the account’s context', () => {
  it.each(MAPPERS)('%s says clinical access is what is missing', (_feature, words) => {
    expect(words(forbidden('clinical_standing_required'))).toContain(
      'does not currently have clinical access',
    );
  });

  it.each(MAPPERS)('%s says a hospital is what is missing', (_feature, words) => {
    expect(words(forbidden('hospital_scope_required'))).toMatch(/hospital/);
  });

  it.each(MAPPERS)('%s keeps its own words for an unknown code and a bare 403', (_feature, words) => {
    const own = words(forbidden());
    expect(own).not.toMatch(/clinical access|single hospital|API error/);
    for (const code of ['forbidden', 'some_future_code', 'toString', '__proto__']) {
      expect(words(forbidden(code))).toBe(own);
    }
  });

  it('is recognised only on a 403', () => {
    expect(contextRefusalOf(forbidden('hospital_scope_required'))).toBe('hospital_scope_required');
    const conflict = apiError({ kind: 'conflict', code: 'hospital_scope_required', detail: 'x' });
    expect(contextRefusalOf(conflict)).toBeUndefined();
    expect(contextRefusalOf(new Error('hospital_scope_required'))).toBeUndefined();
    expect(contextRefusalOf(undefined)).toBeUndefined();
  });
});

describe('the other refusals no feature owns', () => {
  it('gives the wait the server named, and never one it did not', () => {
    expect(writeRefusal(apiError({ kind: 'rate_limited', retryAfterSeconds: 42 }))).toContain('42');
    expect(writeRefusal(apiError({ kind: 'rate_limited', retryAfterSeconds: 0 }))).not.toMatch(/\d/);
  });

  it('does not claim nothing was saved when the connection was lost', () => {
    expect(writeRefusal(apiError({ kind: 'network' }))).toBe(NETWORK_WRITE_OUTCOME_UNKNOWN);
  });

  it('says a session has ended', () => {
    expect(writeRefusal(apiError({ kind: 'auth' }))).toMatch(/session has ended/);
  });

  it('leaves the rest to the caller', () => {
    expect(writeRefusal(apiError({ kind: 'not_found' }))).toBeUndefined();
    expect(writeRefusal(apiError({ kind: 'server', ref: 'E-1' }))).toBeUndefined();
    expect(writeRefusal(new Error('the adapter’s own words'))).toBeUndefined();
  });
});

describe('writeFailure', () => {
  it('prefers the server’s words, then an adapter’s, and never “API error”', () => {
    expect(writeFailure(apiError({ kind: 'conflict', detail: 'Already recorded' }), 'F')).toBe(
      'Already recorded',
    );
    expect(
      writeFailure(apiError({ kind: 'validation', fieldErrors: { pulse: ['Too high'] } }), 'F'),
    ).toBe('Too high');
    expect(writeFailure(new Error('Not found here'), 'F')).toBe('Not found here');
    expect(writeFailure(forbidden(), 'F')).toBe('F');
    expect(writeFailure(apiError({ kind: 'server', ref: 'E-1' }), 'F')).toBe('F');
    expect(writeFailure(null, 'F')).toBe('F');
  });
});

describe('in Arabic', () => {
  beforeAll(() => loadCatalogue('ar'));

  it('words every shared refusal in Arabic', () => {
    setFormatLocale('ar');
    for (const error of [
      forbidden('hospital_scope_required'),
      forbidden('clinical_standing_required'),
      apiError({ kind: 'auth' }),
      apiError({ kind: 'network' }),
      apiError({ kind: 'rate_limited', retryAfterSeconds: 5 }),
    ]) {
      expect(writeRefusal(error)).toMatch(/[\u0600-\u06FF]/);
      expect(writeRefusal(error)).not.toMatch(/[A-Za-z]/);
    }
    expect(loadFailureDescription(forbidden('clinical_standing_required'))).toMatch(
      /[\u0600-\u06FF]/,
    );
  });
});

describe('a prescription safety check that is refused', () => {
  const SUBJECT: SafetyCheckSubject = {
    patientId: 'P-1',
    medicationId: 'M-1',
    patientName: 'Synthetic Patient',
    allergies: [],
    hasSevereAllergy: false,
    genericName: 'synthetic',
    brandName: 'Synthetic',
    category: 'Antibiotics',
    strength: '5 mg',
    frequency: 'Once daily',
    durationDays: 5,
    quantity: 5,
    isHighRisk: false,
    interactionNote: null,
    allergyClass: null,
    currentMedications: [],
  };
  const messageOf = async (error: Error) => {
    const verdict = await runSafetyCheck(SUBJECT, { run: () => Promise.reject(error) });
    return verdict.status === 'failed' ? verdict.message : null;
  };

  it('says why, without the transport’s own text', async () => {
    expect(await messageOf(forbidden('clinical_standing_required'))).toContain('clinical access');
    const generic = await messageOf(apiError({ kind: 'server', ref: 'E-1' }));
    expect(generic).toBeTruthy();
    expect(generic).not.toMatch(/API error/);
  });
});
