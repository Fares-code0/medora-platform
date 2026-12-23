import { describe, expect, it } from 'vitest';

import {
  coverageChanges,
  coverageInput,
  draftFromCoverage,
  EMPTY_COVERAGE_DRAFT,
  validateCoverage,
  type Coverage,
} from './insurance';

const ROW: Coverage = {
  id: 'cov-1',
  hospitalId: 'h1',
  providerId: 'ins-1',
  planCode: 'GOLD',
  planName: 'Gold plan',
  active: true,
  startsOn: '2026-01-01',
  endsOn: '2026-12-31',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('coverage form model', () => {
  it('requires the insurer, plan code and plan name, and refuses an end before the start', () => {
    expect(validateCoverage(EMPTY_COVERAGE_DRAFT)).toEqual({
      providerId: 'hospitalAdmin.insurance.form.insurerRequired',
      planCode: 'hospitalAdmin.form.required',
      planName: 'hospitalAdmin.form.required',
    });
    const draft = draftFromCoverage(ROW);
    expect(validateCoverage({ ...draft, endsOn: '2025-12-31' })).toEqual({
      endsOn: 'hospitalAdmin.insurance.form.endBeforeStart',
    });
    // The window is inclusive: one day is valid.
    expect(validateCoverage({ ...draft, endsOn: '2026-01-01' })).toEqual({});
  });

  it('sends dates exactly as entered, blanks as null, and text trimmed', () => {
    expect(
      coverageInput({ ...draftFromCoverage(ROW), planName: ' Gold ', endsOn: '' }),
    ).toMatchObject({ planName: 'Gold', startsOn: '2026-01-01', endsOn: null });
  });

  it('edits send only what changed, never the insurer or the plan code', () => {
    const draft = draftFromCoverage(ROW);
    expect(coverageChanges(ROW, draft)).toEqual({});
    expect(
      coverageChanges(ROW, { ...draft, providerId: 'x', planCode: 'y', active: false, endsOn: '' }),
    ).toEqual({ active: false, endsOn: null });
  });
});
