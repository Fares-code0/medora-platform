import { describe, expect, it } from 'vitest';

import { readablePayload } from './audit-payload';

const NOTE = 'Repeat sample drawn; potassium replaced.';

describe('readablePayload', () => {
  it.each(['prescription.cancel', 'prescription.discontinue'])('says that %s had a reason, not which', (eventType) => {
    expect(readablePayload(eventType, { act: 'cancel', reason: NOTE, previousStatus: 'active' })).toEqual({
      act: 'cancel',
      previousStatus: 'active',
      reasonGiven: true,
    });
  });

  it('says whether a lab review had a note, not what it says', () => {
    const payload = { bulk: false, hadCritical: true, acknowledgedResultIds: 'r-1, r-2' };
    expect(readablePayload('lab_order.review', { ...payload, acknowledgmentNote: NOTE })).toEqual({
      ...payload,
      acknowledgmentGiven: true,
    });
    // A result with nothing critical needs no note and carries an empty one.
    expect(readablePayload('lab_order.review', { ...payload, acknowledgmentNote: '' })).toEqual({
      ...payload,
      acknowledgmentGiven: false,
    });
  });

  it('hands out what was written when there is no such text', () => {
    const bulk = { bulk: true, count: 2, hadCritical: false };
    expect(readablePayload('lab_order.review', bulk)).toEqual(bulk);
    const now = { act: 'discontinue', reasonGiven: true };
    expect(readablePayload('prescription.discontinue', now)).toEqual(now);
    // A reason that is a fixed word of the code, on another event.
    const refused = { reason: 'invalid_credentials' };
    expect(readablePayload('auth.reauthenticate', refused)).toEqual(refused);
    expect(readablePayload('prescription.cancel', null)).toEqual({});
  });
});
