import { describe, expect, it } from 'vitest';

import { translate } from '@/i18n';

import { CANCELLATION_REASONS, cancellationReasonLabel } from './prescription-service';
import { MEDICATION_CATEGORY_KEY, MEDICATION_FORM_KEY, MEDICATION_ROUTE_KEY } from './vocabulary';

/**
 * These lists are stored and sent in English and drawn through a key. The two
 * must not drift: an English reader has to see the value the record holds.
 */
describe('pharmacy vocabularies', () => {
  it.each(Object.entries({ MEDICATION_CATEGORY_KEY, MEDICATION_FORM_KEY, MEDICATION_ROUTE_KEY }))(
    '%s: every key renders the stored English value',
    (_, map) => {
      for (const [value, key] of Object.entries(map)) {
        expect(translate('en', key), value).toBe(value);
      }
    },
  );

  it('renders each stored cancellation reason in English unchanged', () => {
    for (const reason of CANCELLATION_REASONS) {
      expect(cancellationReasonLabel((key, params) => translate('en', key, params), reason)).toBe(
        reason,
      );
    }
  });
});
