import { describe, expect, it } from 'vitest';

import { HospitalTimezoneResolver } from '../services/hospital-timezone';

import { PatientBookingRepository } from './patient-booking.repository';

// D8 / pre-existing 500: a hospital whose stored zone this runtime cannot
// format (the DB rejects such names on write, so the rows are stubbed) is
// served — in payloads AND in the occupancy rules — as the resolver's
// platform fallback, never as a raw name that makes Intl throw.
const UUID = '11111111-1111-4111-8111-111111111111';
const HOSPITAL = { id: 'h-bad', name: 'Bad Zone Hospital', timezone: 'Not/AZone' };

function build() {
  const prisma = {
    publishedSlot: {
      findMany: () =>
        Promise.resolve([
          {
            id: 's-1',
            startsAt: new Date('2030-01-07T09:00:00Z'),
            durationMinutes: 30,
            hospital: HOSPITAL,
            employment: { doctor: { bufferMin: 0 } },
          },
        ]),
    },
    doctorTimeOff: { findMany: () => Promise.resolve([]) },
    appointment: { findMany: () => Promise.resolve([]) },
    hospital: { findMany: () => Promise.resolve([HOSPITAL]) },
  };
  const platform = { current: () => Promise.resolve('Africa/Cairo') };
  const resolver = new HospitalTimezoneResolver(prisma as never, platform);
  const repo = new PatientBookingRepository({ ...prisma, db: prisma } as never, resolver, {} as never);
  return { repo, resolver };
}

describe('patient payload zone agrees with the rules zone', () => {
  it('slot listing: an unusable stored zone yields the platform fallback, not a 500', async () => {
    const { repo, resolver } = build();
    const slots = await repo.bookableSlots(UUID, new Date('2030-01-01T00:00:00Z'), new Date('2030-02-01T00:00:00Z'));
    const rules = await resolver.forHospital(HOSPITAL.id);

    expect(slots).toHaveLength(1);
    expect(slots[0]?.hospital).toEqual({ id: 'h-bad', name: 'Bad Zone Hospital', timezone: 'Africa/Cairo' });
    expect(slots[0]?.hospital.timezone).toBe(rules.timeZone);
  });

  it('hospitalViews serves the same zone the resolver gives rules and notifications', async () => {
    const { repo, resolver } = build();
    const views = await repo.hospitalViews([HOSPITAL.id, null]);

    expect(views.get(HOSPITAL.id)).toEqual({ name: 'Bad Zone Hospital', timezone: 'Africa/Cairo' });
    expect(views.get(HOSPITAL.id)?.timezone).toBe((await resolver.forHospital(HOSPITAL.id)).timeZone);
  });
});
