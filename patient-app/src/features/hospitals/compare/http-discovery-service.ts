import { discoveryEndpoints, type WireDiscoveryRow } from '@/api/endpoints/discovery';

import type { DiscoveryRow, DiscoveryService } from './model';

/**
 * Doctors per page. The comparison groups doctors into hospitals, so a
 * larger page shows more hospitals per request; the server's ceiling is
 * 100, and its default of 20 would often fill a page with one hospital.
 */
export const DISCOVERY_PAGE_SIZE = 50;

function toRow(wire: WireDiscoveryRow): DiscoveryRow {
  const doctorName =
    wire.doctor.title === null
      ? wire.doctor.fullName
      : `${wire.doctor.title} ${wire.doctor.fullName}`;
  return {
    id: wire.doctor.id,
    hospital: wire.hospital,
    location:
      wire.location === null
        ? null
        : {
            name: wire.location.name,
            addressLine1: wire.location.addressLine1,
            city: wire.location.city,
          },
    doctorName,
    specialty: wire.specialty.name,
    distanceKm: wire.distanceKm,
    nextSlot:
      wire.nextAvailableSlot === null
        ? null
        : {
            startsAt: wire.nextAvailableSlot.startsAt,
            timezone: wire.nextAvailableSlot.timezone,
          },
    covered: wire.insurance === null ? null : wire.insurance.covered,
  };
}

export const httpDiscoveryService: DiscoveryService = {
  async search(params) {
    const response = await discoveryEndpoints.search({
      q: params.q,
      hospitalId: params.hospitalId,
      near: params.near,
      // The server refuses `distance` without `near`; the screen only
      // offers it with a position, and this keeps the request valid if a
      // stale sort outlives the position for one render.
      sort: params.sort === 'distance' && params.near === undefined ? 'nextAvailable' : params.sort,
      page: params.page ?? 1,
      pageSize: DISCOVERY_PAGE_SIZE,
    });
    const { items, totalItems, totalPages, page } = response.data;
    return { items: items.map(toRow), totalItems, hasMore: page < totalPages };
  },
};
