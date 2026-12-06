import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { hospitalAdminService } from './hospital-admin-service';

/** The hospital administration adapter (#120): paths, parameters and strict reading. */

afterEach(() => vi.unstubAllGlobals());

describe('hospitalAdminService', () => {
  it('lists under the given hospital, sending only the parameters set', async () => {
    const api = stubApi({
      'GET /hospitals/h1/departments': () =>
        envelope({ items: [], page: 2, pageSize: 20, totalItems: 21, totalPages: 2 }),
    });
    const result = await hospitalAdminService.departments.list('h1', {
      page: 2,
      pageSize: 20,
      q: '  ',
      status: 'ACTIVE',
    });

    expect(result).toEqual({ items: [], page: 2, pageSize: 20, totalItems: 21, totalPages: 2 });
    expect(Object.fromEntries(api.requests[0]?.query ?? [])).toEqual({
      page: '2',
      pageSize: '20',
      status: 'ACTIVE',
    });
  });

  it('refuses a body that is not the documented shape instead of rendering part of it', async () => {
    stubApi({
      'GET /hospitals/h1/clinics/c1': () => envelope({ id: 'c1', name: 'Eye Clinic' }),
    });
    await expect(hospitalAdminService.clinics.get('h1', 'c1')).rejects.toMatchObject({
      kind: 'server',
      code: 'malformed_response',
    });
  });

  it('changes a status with a PATCH of the status alone — nothing is deleted', async () => {
    const api = stubApi({
      'PATCH /hospitals/h1/locations/l1': () =>
        envelope({
          id: 'l1',
          hospitalId: 'h1',
          name: 'North Wing',
          addressLine1: '1 King St',
          addressLine2: null,
          city: 'Amman',
          region: null,
          postalCode: null,
          countryCode: 'JO',
          latitude: null,
          longitude: null,
          status: 'INACTIVE',
          timezone: null,
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
        }),
    });
    const location = await hospitalAdminService.locations.setStatus('h1', 'l1', 'INACTIVE');
    expect(location.status).toBe('INACTIVE');
    expect(api.requests.map((r) => [r.method, r.path, r.body])).toEqual([
      ['PATCH', '/hospitals/h1/locations/l1', { status: 'INACTIVE' }],
    ]);
  });
});
