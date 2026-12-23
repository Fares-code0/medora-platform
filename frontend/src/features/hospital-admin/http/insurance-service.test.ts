import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import { hospitalInsuranceService, parseCoverage } from './insurance-service';

/** The insurance coverage adapter (#120, OD-14): paths, parameters, bodies, strict reading. */

afterEach(() => vi.unstubAllGlobals());

const ROW = {
  id: 'cov-1',
  hospitalId: 'h1',
  providerId: 'ins-1',
  planCode: 'GOLD',
  planName: 'Gold plan',
  active: true,
  startsOn: '2026-01-01',
  endsOn: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const page = (items: readonly unknown[], number = 1, totalPages = 1) =>
  envelope({ items, page: number, pageSize: 100, totalItems: items.length, totalPages });

describe('hospitalInsuranceService', () => {
  it('lists under the given hospital, sending only the filters set', async () => {
    const api = stubApi({ 'GET /hospitals/h1/insurance-coverage': () => page([ROW]) });
    const result = await hospitalInsuranceService.list('h1', { page: 1 });
    expect(result.items).toEqual([ROW]);
    await hospitalInsuranceService.list('h1', { page: 2, active: false, providerId: 'ins-1' });
    expect(api.requests.map((request) => Object.fromEntries(request.query))).toEqual([
      { page: '1', pageSize: '20' },
      { page: '2', pageSize: '20', active: 'false', providerId: 'ins-1' },
    ]);
  });

  it('adds, updates and removes under the hospital', async () => {
    const api = stubApi({
      'POST /hospitals/h1/insurance-coverage': () => envelope(ROW),
      'PATCH /hospitals/h1/insurance-coverage/cov-1': () => envelope({ ...ROW, active: false }),
      'DELETE /hospitals/h1/insurance-coverage/cov-1': () => new Response(null, { status: 204 }),
    });
    const input = {
      providerId: 'ins-1',
      planCode: 'GOLD',
      planName: 'Gold plan',
      active: true,
      startsOn: '2026-01-01',
      endsOn: null,
    };
    await hospitalInsuranceService.add('h1', input);
    const updated = await hospitalInsuranceService.update('h1', 'cov-1', { active: false });
    expect(updated.active).toBe(false);
    await expect(hospitalInsuranceService.remove('h1', 'cov-1')).resolves.toBeUndefined();
    expect(api.requests.map((request) => request.body)).toEqual([
      input,
      { active: false },
      undefined,
    ]);
  });

  it('reads every page of the insurer list', async () => {
    const insurer = (id: string) => ({ id, name: `Insurer ${id}`, active: true });
    const api = stubApi({
      'GET /insurance-providers': (request) =>
        request.query.get('page') === '1'
          ? page([insurer('a')], 1, 2)
          : page([insurer('b')], 2, 2),
    });
    const insurers = await hospitalInsuranceService.insurers();
    expect(insurers.map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(api.requests).toHaveLength(2);
  });

  it('refuses a row that is not the documented shape, and a date that is not a calendar date', () => {
    expect(() => parseCoverage({ ...ROW, active: 'yes' })).toThrow();
    expect(() => parseCoverage({ ...ROW, startsOn: '2026-01-01T00:00:00.000Z' })).toThrow();
  });
});
