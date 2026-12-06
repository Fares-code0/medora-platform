import { MEDORA_HOSPITAL } from '@/features/doctors/fixtures/doctor-fixtures';

import type { DiscoveryRow, DiscoveryService } from '../model';

/**
 * Development fixtures for Compare Hospitals. Invented for development;
 * `env.ts` refuses to build production with mocks enabled.
 *
 * The fixture never computes a distance: as on the server, a distance is
 * only present when `near` is sent, and here it is a fixed made-up value
 * per hospital rather than anything derived from the position.
 */
const inDays = (days: number, hour: number) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date.toISOString();
};

type FixtureRow = Omit<DiscoveryRow, 'distanceKm'> & { readonly fixtureDistanceKm: number };

const ROWS: readonly FixtureRow[] = [
  {
    id: 'DR-CMP-1',
    hospital: { id: MEDORA_HOSPITAL.id, name: MEDORA_HOSPITAL.name },
    location: { name: 'Main building', addressLine1: '1 Hospital Street', city: 'Amman' },
    doctorName: 'Dr Layla Haddad',
    specialty: 'Cardiology',
    fixtureDistanceKm: 4.2,
    nextSlot: { startsAt: inDays(2, 9), timezone: 'Asia/Amman' },
    covered: true,
  },
  {
    id: 'DR-CMP-2',
    hospital: { id: MEDORA_HOSPITAL.id, name: MEDORA_HOSPITAL.name },
    location: { name: 'Main building', addressLine1: '1 Hospital Street', city: 'Amman' },
    doctorName: 'Dr Omar Saleh',
    specialty: 'Dermatology',
    fixtureDistanceKm: 4.2,
    nextSlot: { startsAt: inDays(1, 11), timezone: 'Asia/Amman' },
    covered: true,
  },
  {
    id: 'DR-CMP-3',
    hospital: { id: 'HOS-2', name: 'Medora North Hospital' },
    location: { name: 'North campus', addressLine1: '20 North Road', city: 'Zarqa' },
    doctorName: 'Dr Rana Khoury',
    specialty: 'Family Medicine',
    fixtureDistanceKm: 18.5,
    nextSlot: null,
    covered: false,
  },
];

export const fixtureDiscoveryService: DiscoveryService = {
  async search(params) {
    const query = params.q?.trim().toLowerCase() ?? '';
    const items = ROWS.filter(
      (row) =>
        (params.hospitalId === undefined || row.hospital.id === params.hospitalId) &&
        (query === '' ||
          row.hospital.name.toLowerCase().includes(query) ||
          row.doctorName.toLowerCase().includes(query)),
    ).map(({ fixtureDistanceKm, ...row }) => ({
      ...row,
      distanceKm: params.near === undefined ? null : fixtureDistanceKm,
    }));
    return { items, totalItems: items.length, hasMore: false };
  },
};
