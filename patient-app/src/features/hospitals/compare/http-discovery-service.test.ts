import { discoveryEndpoints } from '@/api/endpoints/discovery';
import { ResponseContractError } from '@/schemas/envelope';

import { DISCOVERY_PAGE_SIZE, httpDiscoveryService } from './http-discovery-service';

/**
 * The live Compare Hospitals adapter (`GET /patient/discovery/search`).
 *
 * Pins the request (path and query parameters), the mapping from the wire
 * row to the model, `hasMore` from the page counts, the guard that never
 * sends `sort=distance` without `near`, and that a malformed payload is
 * rejected as a contract error rather than shown.
 */

function stubFetch(body: unknown, status = 200): { urls: URL[] } {
  const urls: URL[] = [];
  global.fetch = jest.fn((input: RequestInfo | URL) => {
    urls.push(new URL(String(input)));
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  });
  return { urls };
}

const LOCATION = {
  id: 'LOC-1',
  name: 'Main building',
  addressLine1: '1 Hospital Street',
  addressLine2: null,
  city: 'Amman',
  region: null,
  countryCode: 'JO',
};

function wireRow(overrides: Record<string, unknown> = {}) {
  return {
    hospital: { id: 'HOS-1', name: 'Medora Clinic' },
    location: LOCATION,
    doctor: { id: 'DR-1', fullName: 'Layla Haddad', title: 'Dr' },
    specialty: { name: 'Cardiology' },
    distanceKm: 4.2,
    nextAvailableSlot: {
      slotId: 'S-1',
      startsAt: '2030-01-01T09:00:00.000Z',
      durationMinutes: 30,
      timezone: 'Asia/Amman',
    },
    insurance: { covered: true },
    ...overrides,
  };
}

function page(items: unknown[], pageNumber = 1, totalPages = 1) {
  return {
    data: { items, page: pageNumber, pageSize: DISCOVERY_PAGE_SIZE, totalItems: 7, totalPages },
  };
}

describe('the request', () => {
  it('GETs patient/discovery/search with q, near, sort, page and pageSize', async () => {
    const { urls } = stubFetch(page([]));

    await httpDiscoveryService.search({
      q: 'heart',
      near: '31.96,35.91',
      sort: 'distance',
      page: 2,
    });

    const url = urls[0];
    expect(url?.pathname).toMatch(/\/patient\/discovery\/search$/);
    expect(url?.searchParams.get('q')).toBe('heart');
    expect(url?.searchParams.get('near')).toBe('31.96,35.91');
    expect(url?.searchParams.get('sort')).toBe('distance');
    expect(url?.searchParams.get('page')).toBe('2');
    expect(url?.searchParams.get('pageSize')).toBe(String(DISCOVERY_PAGE_SIZE));
  });

  it('omits q and near when they are not given, and defaults to page 1', async () => {
    const { urls } = stubFetch(page([]));

    await httpDiscoveryService.search({ sort: 'name' });

    const url = urls[0];
    expect(url?.searchParams.has('q')).toBe(false);
    expect(url?.searchParams.has('near')).toBe(false);
    expect(url?.searchParams.get('sort')).toBe('name');
    expect(url?.searchParams.get('page')).toBe('1');
  });

  it('sends nextAvailable instead of distance when there is no near', async () => {
    const { urls } = stubFetch(page([]));

    await httpDiscoveryService.search({ sort: 'distance' });

    expect(urls[0]?.searchParams.get('sort')).toBe('nextAvailable');
  });
});

describe('the mapping', () => {
  it('joins title and full name, and maps slot, place, distance and coverage', async () => {
    stubFetch(page([wireRow()]));

    const result = await httpDiscoveryService.search({ sort: 'nextAvailable' });

    expect(result.items).toEqual([
      {
        id: 'DR-1',
        hospital: { id: 'HOS-1', name: 'Medora Clinic' },
        location: { name: 'Main building', addressLine1: '1 Hospital Street', city: 'Amman' },
        doctorName: 'Dr Layla Haddad',
        specialty: 'Cardiology',
        distanceKm: 4.2,
        nextSlot: { startsAt: '2030-01-01T09:00:00.000Z', timezone: 'Asia/Amman' },
        covered: true,
      },
    ]);
    expect(result.totalItems).toBe(7);
  });

  it('uses the bare full name without a title, and maps nulls through', async () => {
    stubFetch(
      page([
        wireRow({
          doctor: { id: 'DR-2', fullName: 'Omar Saleh', title: null },
          location: null,
          distanceKm: null,
          nextAvailableSlot: null,
          insurance: null,
        }),
      ]),
    );

    const [row] = (await httpDiscoveryService.search({ sort: 'name' })).items;

    expect(row?.doctorName).toBe('Omar Saleh');
    expect(row?.location).toBeNull();
    expect(row?.distanceKm).toBeNull();
    expect(row?.nextSlot).toBeNull();
    // No policy: the server says nothing, the model says null (not false).
    expect(row?.covered).toBeNull();
  });

  it('reports hasMore while the page is before the last', async () => {
    stubFetch(page([wireRow()], 1, 3));
    expect((await httpDiscoveryService.search({ sort: 'name' })).hasMore).toBe(true);

    stubFetch(page([wireRow()], 3, 3));
    expect((await httpDiscoveryService.search({ sort: 'name', page: 3 })).hasMore).toBe(false);
  });
});

describe('a malformed payload', () => {
  it('is rejected as a contract error', async () => {
    stubFetch(page([wireRow({ doctor: { id: 'DR-1' } })]));

    await expect(httpDiscoveryService.search({ sort: 'name' })).rejects.toBeInstanceOf(
      ResponseContractError,
    );
  });

  it('rejects a negative distance and a missing envelope at the endpoint', async () => {
    stubFetch(page([wireRow({ distanceKm: -1 })]));
    await expect(discoveryEndpoints.search({})).rejects.toBeInstanceOf(ResponseContractError);

    stubFetch({ items: [] });
    await expect(discoveryEndpoints.search({})).rejects.toBeInstanceOf(ResponseContractError);
  });
});
