import { describe, expect, it } from 'vitest';

import { validateClinic, validateDepartment, validateLocation, emptyDraft } from './form';

/** The hospital-tier form checks (#120) mirror the server's limits (`hospital-admin.schema.ts`). */

describe('hospital administration form checks', () => {
  it('needs a clinic name of 2 to 120 characters', () => {
    expect(validateClinic({ name: '  ' })).toEqual({ name: 'hospitalAdmin.form.required' });
    expect(validateClinic({ name: 'A' })).toEqual({ name: 'hospitalAdmin.form.nameTooShort' });
    expect(validateClinic({ name: 'x'.repeat(121) })).toEqual({
      name: 'hospitalAdmin.form.tooLong',
    });
    expect(validateClinic({ name: 'Eye Clinic' })).toEqual({});
  });

  it('caps a department name at 80 and its description at 300', () => {
    expect(validateDepartment({ name: 'x'.repeat(81), description: '' })).toEqual({
      name: 'hospitalAdmin.form.tooLong',
    });
    expect(validateDepartment({ name: 'Cardiology', description: 'x'.repeat(301) })).toEqual({
      description: 'hospitalAdmin.form.tooLong',
    });
    expect(validateDepartment({ name: 'Cardiology', description: '' })).toEqual({});
  });

  it('checks a location’s address, country code, coordinates and time zone', () => {
    const valid = {
      ...emptyDraft('locations'),
      name: 'North Wing',
      addressLine1: '1 King St',
      city: 'Amman',
      countryCode: 'jo',
    };
    expect(validateLocation(valid)).toEqual({});
    expect(validateLocation({ ...valid, countryCode: 'JOR' })).toEqual({
      countryCode: 'hospitalAdmin.form.countryCode',
    });
    expect(validateLocation({ ...valid, latitude: '91', longitude: '0' })).toEqual({
      latitude: 'hospitalAdmin.form.latitudeRange',
    });
    expect(validateLocation({ ...valid, latitude: '0', longitude: '181' })).toEqual({
      longitude: 'hospitalAdmin.form.longitudeRange',
    });
    expect(validateLocation({ ...valid, longitude: '35' })).toEqual({
      latitude: 'hospitalAdmin.form.coordinatesTogether',
    });
    expect(validateLocation({ ...valid, timezone: 'Mars/Olympus' })).toEqual({
      timezone: 'hospitalAdmin.form.timezone',
    });
    expect(validateLocation({ ...valid, timezone: 'Asia/Amman' })).toEqual({});
  });
});
