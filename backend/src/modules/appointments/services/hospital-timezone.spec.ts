import { describe, expect, it } from 'vitest';

import { FallbackWarnThrottle, HospitalTimezoneResolver, servedHospitalTimezone } from './hospital-timezone';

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

describe('FallbackWarnThrottle', () => {
  it('logs once per reason per interval and reports how many were folded in', () => {
    let now = 0;
    const throttle = new FallbackWarnThrottle(1_000, () => now);
    expect(throttle.take('a')).toBe(0);
    expect(throttle.take('a')).toBeNull();
    expect(throttle.take('a')).toBeNull();
    expect(throttle.take('b')).toBe(0); // another reason is independent
    now = 1_000;
    expect(throttle.take('a')).toBe(2);
    expect(throttle.take('a')).toBeNull();
  });
});

describe('HospitalTimezoneResolver', () => {
  const hospitals = [
    { id: 'h-tokyo', name: 'Tokyo', timezone: 'Asia/Tokyo' },
    { id: 'h-london', name: 'London', timezone: 'Europe/London' },
    { id: 'h-bad', name: 'Bad', timezone: 'Not/AZone' },
  ];
  const prisma = {
    hospital: {
      findMany: ({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(hospitals.filter((h) => where.id.in.includes(h.id))),
    },
    doctorEmployment: { findFirst: () => Promise.resolve({ hospitalId: 'h-london' }) },
  };
  const resolver = new HospitalTimezoneResolver(
    prisma as never,
    { current: () => Promise.resolve('Africa/Cairo') },
  );

  it('serves each hospital its own zone, flagged hospital', async () => {
    const zones = await resolver.forHospitals(['h-tokyo', 'h-london', 'h-tokyo']);
    expect(zones.get('h-tokyo')).toEqual({
      timeZone: 'Asia/Tokyo',
      source: 'hospital',
      hospital: { id: 'h-tokyo', name: 'Tokyo', timezone: 'Asia/Tokyo' },
    });
    expect(zones.get('h-london')?.timeZone).toBe('Europe/London');
  });

  it('a legacy row with no hospital uses the platform zone, flagged', async () => {
    expect(await resolver.forHospital(null)).toEqual({
      timeZone: 'Africa/Cairo',
      source: 'platform_fallback',
      hospital: null,
    });
  });

  it('an unusable stored zone or a missing hospital uses the platform zone, never the server', async () => {
    expect((await resolver.forHospital('h-bad')).source).toBe('platform_fallback');
    expect((await resolver.forHospital('h-bad')).timeZone).toBe('Africa/Cairo');
    expect((await resolver.forHospital('h-missing')).timeZone).toBe('Africa/Cairo');
    expect((await resolver.forHospital('h-missing')).hospital).toBeNull();
  });

  it('an unusable zone on a readable hospital keeps {id, name} with the fallback zone', async () => {
    expect(await resolver.forHospital('h-bad')).toEqual({
      timeZone: 'Africa/Cairo',
      source: 'platform_fallback',
      hospital: { id: 'h-bad', name: 'Bad', timezone: 'Africa/Cairo' },
    });
  });

  it("a doctor's zone is that of the current employment's hospital", async () => {
    expect((await resolver.forDoctor('d-1')).timeZone).toBe('Europe/London');
  });
});
