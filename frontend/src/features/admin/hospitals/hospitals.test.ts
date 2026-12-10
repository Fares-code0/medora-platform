import { describe, expect, it } from 'vitest';

import { isNotConnected } from '@/api/http';

import { demoHospitalsService, hospitalListParams, toHospital } from './hospitals';

const ROW = {
  id: 'h-1',
  publicId: 'hsp_1',
  name: 'Nile General',
  legalName: null,
  status: 'ACTIVE',
  timezone: 'Africa/Cairo',
  phone: null,
  email: null,
  createdAt: '2026-11-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:00:00.000Z',
};

describe('toHospital (#121)', () => {
  it('reads the API row', () => {
    expect(toHospital(ROW)).toEqual(ROW);
  });

  it('keeps an unknown status as null rather than failing', () => {
    expect(toHospital({ ...ROW, status: 'ARCHIVED' }).status).toBeNull();
  });

  it('rejects a row missing a required field', () => {
    expect(() => toHospital({ ...ROW, name: undefined })).toThrow();
    expect(() => toHospital({ ...ROW, status: 3 })).toThrow();
  });
});

describe('hospitalListParams (#121)', () => {
  it('sends page and the default page size, and leaves out blank search and "all"', () => {
    expect(hospitalListParams({ page: 2, q: '   ' })).toEqual({ page: 2, pageSize: 20 });
  });

  it('trims the search, caps it at the API limit, and passes the status', () => {
    expect(hospitalListParams({ page: 1, q: '  nile ', status: 'SUSPENDED' })).toEqual({
      page: 1,
      pageSize: 20,
      q: 'nile',
      status: 'SUSPENDED',
    });
    const long = hospitalListParams({ page: 1, q: 'x'.repeat(200) });
    expect(String(long['q'])).toHaveLength(120);
  });
});

describe('demo build (#121)', () => {
  it('says "not connected" instead of inventing hospitals', async () => {
    await expect(demoHospitalsService.list({ page: 1 })).rejects.toSatisfy(isNotConnected);
    await expect(demoHospitalsService.get('h-1')).rejects.toSatisfy(isNotConnected);
  });
});
