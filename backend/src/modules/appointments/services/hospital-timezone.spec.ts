import { describe, expect, it } from 'vitest';

import { servedHospitalTimezone } from './hospital-timezone';

describe('servedHospitalTimezone', () => {
  it('serves a valid IANA zone unchanged', () => {
    expect(servedHospitalTimezone('Asia/Tokyo')).toBe('Asia/Tokyo');
  });

  it('serves UTC for a missing or unusable value', () => {
    expect(servedHospitalTimezone(null)).toBe('UTC');
    expect(servedHospitalTimezone('')).toBe('UTC');
    expect(servedHospitalTimezone('Not/AZone')).toBe('UTC');
  });
});
