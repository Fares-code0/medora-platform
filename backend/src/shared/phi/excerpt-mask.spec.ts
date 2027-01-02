import { describe, expect, it } from 'vitest';

import { maskExcerpt } from './excerpt-mask';

describe('maskExcerpt', () => {
  it.each([
    ['a patient number', 'see PT-2020 today', 'see PT-•••• today'],
    ['a patient number in small letters', 'see pt-1004, please', 'see PT-••••, please'],
    ['an MRN with its label', 'referring her (MRN 4485-33) to you', 'referring her (MRN ••••-••) to you'],
    ['an MRN with another separator', 'mrn: 448533.', 'mrn: ••••-••.'],
    ['an MRN with letters in it', 'MRN-T12', 'MRN-••••-••'],
    ['an MRN on its own', 'chart 4485-33 is hers', 'chart ••••-•• is hers'],
    ['a patient number without the hyphen', 'see PT 2020 or pt2021', 'see PT-•••• or PT-••••'],
    ['an MRN after "no."', 'MRN no. 448533', 'MRN no. ••••-••'],
    ['an MRN after "number"', 'MRN number 448533', 'MRN number ••••-••'],
    ['an MRN after "is"', 'her MRN is 4485-33.', 'her MRN is ••••-••.'],
    ['numbers with a typographic dash', 'PT\u20132020, MRN 4485\u201333, 555\u2013123\u20134567', 'PT-••••, MRN ••••-••, ••• ••• 4567'],
    ['an MRN with a space or a slash', 'MRN 4485 33 and MRN 4485/33', 'MRN ••••-•• and MRN ••••-••'],
    ['an e-mail address', 'write to a.b@patients.test', 'write to a•••@patients.test'],
    ['an address that holds a patient number', 'pt-1004@patients.test', 'p•••@patients.test'],
    ['a telephone number with a country code', 'call +20 1304148617 now', 'call ••• ••• 8617 now'],
    ['one in brackets and hyphens', '+1 (555) 018-4402', '••• ••• 4402'],
    ['a national one', 'call 010 1234 5678', 'call ••• ••• 5678'],
    ['one without a separator', 'call 01012345678', 'call ••• ••• 5678'],
    ['a local one', '555-018-4402', '••• ••• 4402'],
    ['one with 00 and the country code', 'call 0020 130 414 8617', 'call ••• ••• 8617'],
    ['one with 00 and short groups', 'call 00966 5 1234 5678', 'call ••• ••• 5678'],
    ['one with slashes', 'call 010/1234/5678', 'call ••• ••• 5678'],
    ['two values and a time, which look like one', 'glucose 110 120 1400', 'glucose ••• ••• 1400'],
    ['one right after its label', 'tel:01012345678', 'tel:••• ••• 5678'],
    ['one in Arabic digits', 'اتصل على ٠١٠١٢٣٤٥٦٧٨', 'اتصل على ••• ••• 5678'],
    ['a long number', 'id 29001011234567', 'id ••• ••• 4567'],
  ])('masks %s', (_label, text, masked) => {
    expect(maskExcerpt(text)).toBe(masked);
  });

  it.each([
    'chest pain right now',
    'give 500 mg every 8 hours for 10 days',
    'BP 120/80, pulse 72, SpO2 98%',
    'platelets 250000, INR 2.5-3.5',
    'seen on 2026-12-31 at 14:30',
    'due 2026-12-31 1430',
    'since 31.12.2026 or 31/12/2026',
    'room 1204, bed 2',
    'sodium 140 138 142',
    'insulin at 0800 1200 1800',
    'better — since 2026-12-31',
    'insulin at 0000-0600-1200',
    'MRN is missing, room 12',
    'appointment APT-310042 and order LAB-20114',
    'the MRN is missing',
    'PT-INR 2.5, PT 12 s',
    'ward 3-4, 2-3 tablets',
    '',
  ])('leaves "%s" as it was', (text) => {
    expect(maskExcerpt(text)).toBe(text);
  });

  it('masks every identifier in a text, and only those', () => {
    expect(maskExcerpt('see PT-2020, MRN 4485-33, call +20 1304148617 or a.b@patients.test; PT-2021 too')).toBe(
      'see PT-••••, MRN ••••-••, call ••• ••• 8617 or a•••@patients.test; PT-•••• too',
    );
  });
});
