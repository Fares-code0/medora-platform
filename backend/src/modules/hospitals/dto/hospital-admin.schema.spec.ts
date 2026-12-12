import { describe, expect, it } from 'vitest';
import { createHospitalSchema, isIanaTimezone, updateHospitalSchema } from './hospital-admin.schema';

// The API must refuse exactly what the database trigger
// `validate_facility_iana_timezone` refuses, so a bad zone is a 422 at
// validation and never a 22023 from the database (#275 follow-up).
describe('hospital timezone validation', () => {
  it.each(['UTC', 'Europe/Bucharest', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires', 'Etc/GMT+3'])(
    'accepts the IANA zone %s',
    (zone) => {
      expect(isIanaTimezone(zone)).toBe(true);
      expect(createHospitalSchema.safeParse({ name: 'Hospital', timezone: zone }).success).toBe(true);
    },
  );

  it.each(['+03:00', '-05:00', 'EST', 'GMT', 'utc', 'Europe/Nowhere', 'Europe/', '/Bucharest'])(
    'refuses %s, which Intl may accept but the database does not',
    (zone) => {
      expect(isIanaTimezone(zone)).toBe(false);
      const parsed = updateHospitalSchema.safeParse({ timezone: zone });
      expect(parsed.success).toBe(false);
      expect(parsed.error?.issues[0]?.message).toBe('Unknown IANA time zone');
    },
  );

  it('trims before checking, as it did before', () => {
    expect(createHospitalSchema.parse({ name: 'Hospital', timezone: ' Europe/Bucharest ' }).timezone).toBe(
      'Europe/Bucharest',
    );
  });
});
